/**
 * Every TypeScript example in the README runs, and every `expression; // value`
 * comment in it holds.
 */
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const README = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const SRC = new URL("../src/index.ts", import.meta.url).pathname;
const blocks = [...README.matchAll(/```ts\n([\s\S]*?)```/g)].map((m) => m[1] as string);

/** `expr; // value` → a check. A value that isn't a literal is left as a comment. */
function withChecks(code: string): { code: string; checks: number } {
  let checks = 0;
  const out = code.split("\n").map((line) => {
    const match = /^(\s*)(.+?);\s*\/\/ (.+)$/.exec(line);
    if (match === null) return line;
    const [, indent, expr, comment] = match as unknown as [string, string, string, string];
    const value = /^("|\[|\{|-?\d|true\b|false\b|null\b)/.test(comment) ? comment : undefined;
    if (value === undefined || /^(const|let|import|if)\b/.test(expr)) return line;
    checks++;
    return `${indent}__check(${expr}, ${value});`;
  });
  return { code: out.join("\n"), checks };
}

test("the README has examples", () => {
  expect(blocks.length).toBeGreaterThanOrEqual(8);
});

test("the README examples run, and their comments are right", async () => {
  // Blocks build on each other (the invoice and result from the first), as a reader would.
  let program =
    'import { expect as __expect } from "bun:test";\nconst __check = (a: unknown, b: unknown) => __expect(a).toEqual(b);\n';
  const imports = new Set<string>();
  let total = 0;
  for (const block of blocks) {
    const { code, checks } = withChecks(block);
    total += checks;
    const body = code.replace(
      /import \{([^}]*)\} from "@nexustech\/au-einvoice";\n/g,
      (_all, names: string) => {
        for (const name of names.split(",")) imports.add(name.trim());
        return "";
      },
    );
    program += `{\n${body}\n}\n`.replace(/^\{\n([\s\S]*const invoice[\s\S]*?)\n\}\n$/, "$1\n");
  }
  program = `import { ${[...imports].join(", ")} } from ${JSON.stringify(SRC)};\n${program}`;
  expect(total).toBeGreaterThanOrEqual(25);
  const dir = mkdtempSync(join(tmpdir(), "peppol-readme-"));
  try {
    const file = join(dir, "readme.ts");
    writeFileSync(file, program);
    await import(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the README shipped to npm doesn't name the network, which npm refuses", () => {
  const shipped = readFileSync(new URL("../README.npm.md", import.meta.url), "utf8");
  expect(shipped).not.toMatch(/peppol/i);
  expect(shipped).toContain("# @nexustech/au-einvoice");
});
