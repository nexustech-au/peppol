/**
 * Generates src/published-rules.ts: for each PINT A-NZ rule as published on
 * docs.peppol.eu, where it applies (its context) and the paths its test reads,
 * so a kept fragment can be matched to the rules that can fail on it.
 *
 * Reads the rule pages of the PINT A-NZ Billing specification,
 * https://docs.peppol.eu/poac/aunz/pint-aunz/trn-invoice/rule/ (both rule
 * sets). Only the location paths in each context and test are kept: element
 * and attribute names, the steps between them, and positional predicates.
 *
 *   bun packages/peppol/scripts/gen-published-rules.ts
 */
const BASE = "https://docs.peppol.eu/poac/aunz/pint-aunz/trn-invoice/rule/";
const SETS = ["PINT-UBL-validation-preprocessed", "PINT-jurisdiction-aligned-rules"];

async function page(url: string): Promise<string> {
  const response = await fetch(url, { headers: { "User-Agent": "au-einvoice-rules-generator" } });
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return response.text();
}

function decode(html: string): string[] {
  const text = html
    .replace(/<[^>]+>/g, "\n")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(Number.parseInt(n, 16)))
    .replace(/&amp;/g, "&");
  return text
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .filter((l) => l !== "");
}

// ---------------------------------------------------------------------------
// Location paths in an XPath expression.

type Token = { t: string; v: string };

const OPERATOR_NAMES = new Set([
  "and",
  "or",
  "div",
  "mod",
  "idiv",
  "eq",
  "ne",
  "lt",
  "le",
  "gt",
  "ge",
  "is",
  "to",
  "union",
  "intersect",
  "except",
  "instance",
  "of",
  "treat",
  "as",
  "castable",
  "cast",
  "then",
  "else",
  "return",
  "satisfies",
  "in",
]);

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  const operand = () => {
    const last = out.at(-1);
    return (
      last !== undefined &&
      (["name", "str", "num", ")", "]", ".", "..", "*", "var"].includes(last.t) ||
        (last.t === "name" && !OPERATOR_NAMES.has(last.v)))
    );
  };
  while (i < src.length) {
    const c = src[i] as string;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === "'" || c === '"') {
      const end = src.indexOf(c, i + 1);
      out.push({ t: "str", v: src.slice(i + 1, end) });
      i = end + 1;
      continue;
    }
    if (src.startsWith("//", i)) {
      out.push({ t: "//", v: "//" });
      i += 2;
      continue;
    }
    if (src.startsWith("..", i)) {
      out.push({ t: "..", v: ".." });
      i += 2;
      continue;
    }
    if (src.startsWith("::", i)) {
      out.push({ t: "::", v: "::" });
      i += 2;
      continue;
    }
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      const m = /^[0-9]*\.?[0-9]+(?:[eE][+-]?[0-9]+)?/.exec(src.slice(i)) as RegExpExecArray;
      out.push({ t: "num", v: m[0] });
      i += m[0].length;
      continue;
    }
    if (c === "$") {
      const m = /^\$[\w.-]+(?::[\w.-]+)?/.exec(src.slice(i)) as RegExpExecArray;
      out.push({ t: "var", v: m[0] });
      i += m[0].length;
      continue;
    }
    const word = /^[A-Za-z_][\w.-]*/.exec(src.slice(i));
    if (word !== null) {
      let v = word[0];
      if (src.startsWith("::", i + v.length)) {
        out.push({ t: "axis", v });
        i += v.length + 2;
        continue;
      }
      const local = /^:([A-Za-z_][\w.-]*|\*)/.exec(src.slice(i + v.length));
      if (local !== null) v += local[0];
      out.push({ t: operand() && OPERATOR_NAMES.has(v) ? "op" : "name", v });
      i += v.length;
      continue;
    }
    if (c === "*") {
      out.push({ t: operand() ? "op" : "*", v: "*" });
      i++;
      continue;
    }
    if ("()[],@/|.".includes(c)) {
      out.push({ t: c, v: c });
      i++;
      continue;
    }
    const op = /^(?:!=|<=|>=|[=<>+\-?])/.exec(src.slice(i));
    if (op !== null) {
      out.push({ t: "op", v: op[0] });
      i += op[0].length;
      continue;
    }
    throw new Error(`can't read ${JSON.stringify(src.slice(i, i + 20))} in ${src}`);
  }
  // A type named after "cast as", "castable as", "treat as" or "instance of" isn't a path.
  return out.filter((tok, k) => {
    const before = out[k - 1];
    const twoBefore = out[k - 2];
    const typeWord = (t: Token | undefined) => t !== undefined && ["as", "of"].includes(t.v);
    const cast = (t: Token | undefined) =>
      t !== undefined && ["cast", "castable", "treat", "instance"].includes(t.v);
    if (typeWord(tok) && cast(before)) return false;
    if (tok.t === "name" && typeWord(before) && cast(twoBefore)) return false;
    return true;
  });
}

const NS_PREFIX: Readonly<Record<string, string>> = {
  "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2": "cbc",
  "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2": "cac",
};

/**
 * A predicate's tests of the node's own name, as filters ("ends=Amount",
 * "!ends=PriceAmount", "starts=Tax", "ns=cbc"), and the rest of it. Only a
 * predicate that is a conjunction is split; another is all rest.
 */
function nameFilters(pred: string): { filters: string[]; rest: string[] } {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let k = 0; k < pred.length; k++) {
    const c = pred[k];
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (depth === 0 && pred.startsWith(" or ", k)) return { filters: [], rest: [pred] };
    else if (depth === 0 && pred.startsWith(" and ", k)) {
      parts.push(pred.slice(start, k));
      start = k + 5;
    }
  }
  parts.push(pred.slice(start));
  const filters: string[] = [];
  const rest: string[] = [];
  for (const part of parts.map((p) => p.trim())) {
    const name =
      /^(not\()?\s*(ends-with|starts-with)\(\s*(local-)?name\(\)\s*,\s*'([^']*)'\s*\)\s*(\))?$/.exec(
        part,
      );
    const ns = /^namespace-uri\(\)\s*=\s*'([^']*)'$/.exec(part);
    const inside = /^not\(\s*ancestor::([\w-]+:[\w-]+)\/([\w-]+:[\w-]+)\s*\)$/.exec(part);
    if (name !== null && (name[1] === undefined) === (name[5] === undefined)) {
      const fn = name[2] === "ends-with" ? "ends" : "starts";
      if (fn === "starts" && name[3] === undefined)
        rest.push(part); // name() has the prefix
      else filters.push(`${name[1] === undefined ? "" : "!"}${fn}=${name[4]}`);
    } else if (inside !== null) {
      filters.push(`!inside=${inside[1]}/${inside[2]}`);
    } else if (ns !== null && NS_PREFIX[ns[1] as string] !== undefined) {
      filters.push(`ns=${NS_PREFIX[ns[1] as string]}`);
    } else {
      rest.push(part);
    }
  }
  return { filters, rest };
}

/**
 * The location paths an expression reads, each as steps joined by "/":
 * "//" for any descendants, ".." for the parent, "@name" for an attribute,
 * "*" for any element, a name with "[n]" when a step picks by position. A
 * path starting with "/" is from the document; others are from the node the
 * expression is evaluated at. A path through a variable is read from anywhere
 * ("//" first), since its start isn't known here.
 */
function readPaths(src: string): string[][] {
  const tokens = tokenize(src);
  const paths = new Set<string>();
  let i = 0;
  const peek = (k = 0) => tokens[i + k];

  // Parses an expression, recording paths relative to `base` (steps).
  function expr(base: string[], stop: string[]): void {
    while (i < tokens.length && !stop.includes(peek()?.t as string)) {
      const tok = peek() as Token;
      if (tok.t === "(") {
        i++;
        expr(base, [")"]);
        i++;
        continue;
      }
      if (tok.t === "[") {
        i++;
        expr(base, ["]"]);
        i++;
        continue;
      }
      if (tok.t === "name" && peek(1)?.t === "(") {
        // A function call: its arguments read from the same node.
        i += 2;
        expr(base, [")"]);
        i++;
        continue;
      }
      if (["name", "@", "*", ".", "..", "/", "//", "axis", "var"].includes(tok.t)) {
        path(base);
        continue;
      }
      i++;
    }
  }

  // Parses one location path from the current token.
  function path(base: string[]): void {
    const outer = pending;
    pending = [];
    try {
      pathSteps(base);
    } finally {
      pending = outer;
    }
  }

  function pathSteps(base: string[]): void {
    let steps: string[] = [...base];
    const first = peek() as Token;
    if (first.t === "var") {
      i++;
      steps = ["/", "//"]; // From anywhere.
      if (peek()?.t !== "/" && peek()?.t !== "//") {
        predicates(steps);
        settle(pending, steps, false);
        return;
      }
    } else if (first.t === "/" || first.t === "//") {
      steps = ["/"];
    }
    for (;;) {
      const sep = peek();
      if (sep?.t === "/" || sep?.t === "//") {
        i++;
        if (sep.t === "//") steps.push("//");
        // "/" alone (the document) ends here.
        const next = peek();
        if (next === undefined || !["name", "@", "*", ".", "..", "axis", "("].includes(next.t))
          break;
      } else if (steps.length > base.length || first.t === "var") {
        break;
      }
      const tok = peek() as Token;
      if (tok.t === "(") {
        // A parenthesised step: its paths read from here.
        i++;
        expr(steps, [")"]);
        i++;
        settle(pending, steps, false);
        return;
      }
      if (tok.t === "name" && peek(1)?.t === "(") {
        // A function used as a step reads its arguments from here.
        i += 2;
        expr(steps, [")"]);
        i++;
        record(steps);
        settle(pending, steps, true);
        return;
      }
      if (tok.t === ".") {
        i++;
        predicates(steps);
        continue;
      }
      if (tok.t === "..") {
        i++;
        steps.push("..");
        predicates(steps);
        continue;
      }
      if (tok.t === "@") {
        i++;
        const n = peek() as Token;
        i++;
        steps.push(`@${n.v}`);
        predicates(steps);
        continue;
      }
      if (tok.t === "axis") {
        i++;
        const n = peek() as Token;
        i++;
        const name = n.t === "*" ? "*" : n.v;
        if (tok.v === "self") {
          steps.push(`self::${name}`);
        } else if (tok.v === "child") {
          steps.push(name);
        } else if (tok.v === "descendant" || tok.v === "descendant-or-self") {
          steps.push("//", name);
        } else if (tok.v === "attribute") {
          steps.push(`@${name}`);
        } else if (tok.v === "parent") {
          steps.push("..");
        } else if (tok.v === "following-sibling" || tok.v === "preceding-sibling") {
          steps.push("..", name);
        } else {
          steps.push(`${tok.v}::${name}`); // ancestor: read outside the subtree.
        }
        predicates(steps);
        continue;
      }
      if (tok.t === "name" || tok.t === "*") {
        i++;
        steps.push(tok.t === "*" ? "*" : tok.v);
        predicates(steps);
        continue;
      }
      break;
    }
    record(steps);
    settle(pending, steps, true);
  }

  // Predicates after a step: a number picks a position, anything else reads from the
  // step, once the path is read (see settle).
  let pending: { at: number; start: number }[] = [];
  function predicates(steps: string[]): void {
    while (peek()?.t === "[") {
      if (peek(1)?.t === "num" && peek(2)?.t === "]") {
        steps[steps.length - 1] += `[${peek(1)?.v}]`;
        i += 3;
        continue;
      }
      pending.push({ at: steps.length, start: i });
      let depth = 0;
      do {
        if (peek()?.t === "[") depth++;
        if (peek()?.t === "]") depth--;
        i++;
      } while (depth > 0 && i < tokens.length);
    }
  }

  // A predicate on a step of a path matters only where the rest of the path goes on
  // from that node: its reads start with a guard step, "?" and the rest as JSON.
  function settle(own: { at: number; start: number }[], steps: string[], known: boolean): void {
    const resume = i;
    for (const p of own) {
      const rest = known ? steps.slice(p.at) : [];
      const base = [
        ...steps.slice(0, p.at),
        ...(rest.length > 0 ? [`?${JSON.stringify(rest)}`] : []),
      ];
      i = p.start + 1;
      expr(base, ["]"]);
    }
    i = resume;
  }

  function record(steps: string[]): void {
    // "//" twice in a row is once; "/" then "//" is from the document, down.
    const out = steps.filter((step, k) => !(step === "//" && steps[k - 1] === "//"));
    if (out.length > 0) paths.add(JSON.stringify(out));
  }

  expr([], []);
  return [...paths].map((p) => JSON.parse(p) as string[]);
}

/**
 * A context's alternatives, each as a pattern (steps joined by "/", "//" for
 * any descendants, a leading "/" for the document), with what its
 * predicates read, from the node it matches.
 */
function contextOf(src: string): { patterns: string[][]; reads: string[][] } {
  const patterns: string[][] = [];
  const reads: string[][] = [];
  let depth = 0;
  let start = 0;
  const alternatives: string[] = [];
  for (let k = 0; k < src.length; k++) {
    const c = src[k];
    if (c === "[" || c === "(") depth++;
    else if (c === "]" || c === ")") depth--;
    else if (c === "|" && depth === 0) {
      alternatives.push(src.slice(start, k).trim());
      start = k + 1;
    }
  }
  alternatives.push(src.slice(start).trim());
  for (const alt of alternatives) {
    // Split into steps at "/" outside predicates.
    const steps: { name: string; preds: string[] }[] = [];
    let k = 0;
    let lead = "";
    if (alt.startsWith("//")) {
      lead = "//";
      k = 2;
    } else if (alt.startsWith("/")) {
      lead = "/";
      k = 1;
    }
    let cur = "";
    let d = 0;
    const preds: string[] = [];
    let pred = "";
    const flush = () => {
      steps.push({ name: cur.trim(), preds: [...preds] });
      cur = "";
      preds.length = 0;
    };
    for (; k < alt.length; k++) {
      const c = alt[k] as string;
      if (d > 0) {
        if (c === "[") d++;
        if (c === "]") d--;
        if (d === 0) {
          preds.push(pred);
          pred = "";
        } else pred += c;
        continue;
      }
      if (c === "[") {
        d = 1;
        continue;
      }
      if (c === "/") {
        flush();
        if (alt[k + 1] === "/") {
          steps.push({ name: "//", preds: [] });
          k++;
        }
        continue;
      }
      cur += c;
    }
    flush();
    const names: string[] = [];
    steps.forEach((s, at) => {
      let name = s.name;
      const positional = s.preds.filter((p) => /^\s*\d+\s*$/.test(p));
      const others = s.preds.filter((p) => !/^\s*\d+\s*$/.test(p)).map(nameFilters);
      const filters = others.flatMap((o) => o.filters);
      if (filters.length > 0) name += `{${filters.join(",")}}`;
      if (positional.length > 0) name += `[${(positional[0] as string).trim()}]`;
      names.push(name);
      // Each other predicate reads from its step: from the context node, up to it.
      const up = steps.slice(at + 1).filter((x) => x.name !== "//").length;
      for (const p of others.flatMap((o) => o.rest)) {
        for (const r of readPaths(p)) {
          reads.push(r[0] === "/" ? r : [...Array(up).fill(".."), ...r]);
        }
      }
    });
    patterns.push([
      ...(lead === "" ? [] : [lead]),
      ...names.filter((n, k) => !(n === "//" && names[k - 1] === "//")),
    ]);
  }
  return { patterns, reads };
}

// ---------------------------------------------------------------------------

const index = await Promise.all(SETS.map((s) => page(`${BASE}${s}/`)));
const ids = [
  ...new Set(
    index.flatMap((html) =>
      [...html.matchAll(/rule\/([a-z0-9-]+)\/"/g)].map((m) => m[1] as string),
    ),
  ),
]
  .filter((id) => !SETS.includes(id))
  .sort();

const rules: { id: string; context: string[][]; reads: string[][] }[] = [];
for (const id of ids) {
  const lines = decode(await page(`${BASE}${id}/`));
  const after = (label: string) => {
    const at = lines.indexOf(label);
    return at === -1 ? undefined : lines[at + 1];
  };
  const flag = after("Flag");
  const context = after("Context");
  const test = after("Test");
  if (context === undefined || test === undefined) throw new Error(`${id}: no context or test`);
  if (flag !== "fatal") continue;
  const { patterns, reads } = contextOf(context);
  const all = [...reads, ...readPaths(test)].map((r) => JSON.stringify(r));
  rules.push({
    id,
    context: patterns,
    reads: [...new Set(all)].map((r) => JSON.parse(r) as string[]),
  });
}
const release = decode(await page("https://docs.peppol.eu/poac/aunz/pint-aunz/")).find((l) =>
  l.startsWith("Release Date"),
);

const q = JSON.stringify;
const lines = [
  "// Generated by scripts/gen-published-rules.ts from the PINT A-NZ rules as published",
  `// on docs.peppol.eu (PINT A-NZ Billing v1.1.3, ${release ?? "release date not shown"}). Do not edit.`,
  "// Location paths only: names, steps and positions.",
  "",
  "/**",
  " * A fatal PINT A-NZ rule: the patterns of the nodes it is tested at, and the",
  " * paths its test reads from such a node, each as its steps: a name (with",
  ' * "{...}" for tests of the name itself, such as "*{ends=Amount,ns=cbc}", or',
  ' * of where it is, "!inside=cac:Price/cac:AllowanceCharge"; and',
  ' * "[n]" when it picks by position), "*", "@name", "..", "self::name" or',
  ' * "ancestor::name"; "//" for any descendants; "/" first for the document. A',
  " * context with neither first is matched anywhere. A read whose step was",
  ' * filtered by a predicate starts, after that step, with "?" and the rest of',
  " * the path as JSON: it reads only where the rest goes on. See kept-fragments.ts.",
  " */",
  "export interface PublishedRule {",
  "  id: string;",
  "  context: readonly (readonly string[])[];",
  "  reads: readonly (readonly string[])[];",
  "}",
  "",
  "/** The rules as published for PINT A-NZ Billing v1.1.3, by id. */",
  "export const PUBLISHED_RULES: readonly PublishedRule[] = [",
  ...rules.map((r) => `  { id: ${q(r.id)}, context: ${q(r.context)}, reads: ${q(r.reads)} },`),
  "];",
  "",
];
await Bun.write(new URL("../src/published-rules.ts", import.meta.url), lines.join("\n"));
console.log(`${rules.length} fatal rules of ${ids.length}`);
