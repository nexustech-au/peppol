/**
 * Lookups over refusals and bad values that answer in time independent of
 * how many there are, so a document with a fault on every line is refused in
 * time linear in its lines. Each gives exactly the answer of the linear scan
 * it stands for, which its JSDoc gives.
 */

/** The proper prefixes of `pointer` at its slashes: `/a/b` gives `/a` and ``. */
function prefixes(pointer: string): string[] {
  const out: string[] = [];
  for (let i = pointer.lastIndexOf("/"); i >= 0; i = i === 0 ? -1 : pointer.lastIndexOf("/", i - 1))
    out.push(pointer.slice(0, i));
  return out;
}

/** Pointers, and the proper prefixes of each, as sets. */
export interface PointerSet {
  /** Whether `pointer` is one of them, or holds one: `at.some((b) => pointer === b || pointer.startsWith(`${b}/`))`. */
  atOrUnder(pointer: string): boolean;
  /** Whether one of them is under `pointer`: `at.some((b) => b.startsWith(`${pointer}/`))`. */
  over(pointer: string): boolean;
}

export function pointerSet(at: Iterable<string>): PointerSet {
  const own = new Set<string>();
  const held = new Set<string>();
  for (const b of at) {
    own.add(b);
    for (const p of prefixes(b)) held.add(p);
  }
  return {
    atOrUnder: (pointer) => own.has(pointer) || prefixes(pointer).some((p) => own.has(p)),
    over: (pointer) => held.has(pointer),
  };
}

/** A set of parts, and whether any was added at all. */
class Parts {
  any = false;
  readonly of = new Set<string | undefined>();
  add(part: string | undefined): void {
    this.any = true;
    this.of.add(part);
  }
  /** Any part when `part` is undefined, otherwise that one. */
  has(part: string | undefined): boolean {
    return part === undefined ? this.any : this.of.has(part);
  }
}

/** The value at `key`, made and set first if there is none. */
function entry<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  const value = map.get(key);
  if (value !== undefined) return value;
  const made = make();
  map.set(key, made);
  return made;
}
const parts = () => new Parts();

/** The figures one kind of item has unknown, by rate group. */
class Groups {
  /** Parts by group. */
  readonly byGroup = new Map<string | undefined, Parts>();
  /** Parts of every group of a category. */
  readonly byCategory = new Map<string | undefined, Parts>();
  /** Groups of a category whose rate is `*`. */
  readonly starred = new Map<string | undefined, Set<string>>();
  readonly all = new Parts();
  add(group: string, part: string | undefined): void {
    const [category, rate] = group.split("/");
    entry(this.byGroup, group, parts).add(part);
    entry(this.byCategory, category, parts).add(part);
    this.all.add(part);
    if (rate === "*") entry(this.starred, category, () => new Set<string>()).add(group);
  }
  /**
   * Whether a group that `group` is, or may be, has `part` (any part when
   * it is undefined). Two groups may be one when either is `*`, they are
   * equal, or their categories (before the `/`) are, and either rate (after
   * it) is `*`.
   */
  has(group: string, part: string | undefined): boolean {
    if (group === "*") return this.all.has(part);
    const [category, rate] = group.split("/");
    const hit = (g: string) => this.byGroup.get(g)?.has(part) ?? false;
    if (hit("*")) return true;
    if (rate === "*") return this.byCategory.get(category)?.has(part) ?? false;
    return hit(group) || [...(this.starred.get(category) ?? [])].some(hit);
  }
}

/** Any kind: no part of a token split at its colons holds one. */
const ANY = ":any";

/**
 * Whether a figure a check reads, `want`, is among `tokens`, the unknown
 * ones (see `unknownAt` in to-ubl.ts). Both are split at their colons, and
 * their first parts must be equal. A total (`total:net`) is that total. A row
 * (`row:0:base`) is that part of that row, or of any row when either row
 * is `*`. An item's category (`cat:line`) is that kind's, and `item` is
 * any kind's. An item's figure (`fig:line:S/10:net`) is that kind's (or any
 * kind's, as `item`), in a group that may be the token's, and that part
 * (or either, with none).
 */
export function figureMatcher(tokens: readonly string[]): (want: string) => boolean {
  const totals = new Set<string | undefined>();
  const rows = new Map<string | undefined, Set<string | undefined>>();
  const cats = new Set<string | undefined>();
  /** Items' figures, by the token's first part, then its kind or {@link ANY}. */
  const figures = new Map<string | undefined, Map<string | undefined, Groups>>();
  const groupsOf = (head: string | undefined, kind: string | undefined) =>
    entry(
      entry(figures, head, () => new Map<string | undefined, Groups>()),
      kind,
      () => new Groups(),
    );
  for (const token of tokens) {
    const [head, kind, group, part] = token.split(":");
    if (head === "total") totals.add(kind);
    else if (head === "row") entry(rows, group, () => new Set<string | undefined>()).add(kind);
    else if (head === "cat") cats.add(kind);
    else {
      groupsOf(head, kind).add(group as string, part);
      groupsOf(head, ANY).add(group as string, part);
    }
  }
  return (want) => {
    const [head, kind, group, part] = want.split(":");
    if (head === "total") return totals.has(kind);
    if (head === "row") {
      const ids = rows.get(group);
      return ids !== undefined && (kind === "*" || ids.has("*") || ids.has(kind));
    }
    if (head === "cat") return kind === "item" ? cats.size > 0 : cats.has(kind);
    return (
      figures
        .get(head)
        ?.get(kind === "item" ? ANY : kind)
        ?.has(group as string, part) ?? false
    );
  };
}

/** What has been refused, by pointer, read as the list grows. */
export interface RefusalLookup {
  /** Whether a refusal's first pointer is `pointer`: `refusals.some((r) => r.pointers[0] === pointer)`. */
  at(pointer: string): boolean;
  /** Whether a refusal points at `pointer` or what holds it: `refusals.some((r) => r.pointers.some((p) => pointer === p || pointer.startsWith(`${p}/`)))`. */
  under(pointer: string): boolean;
}

/**
 * Lookups over `refusals`, a list that is only ever added to while they are
 * used: each one reads the entries added since the last.
 */
export function refusalLookup(refusals: readonly { pointers: readonly string[] }[]): RefusalLookup {
  const first = new Set<string | undefined>();
  const any = new Set<string>();
  let read = 0;
  const update = () => {
    for (; read < refusals.length; read++) {
      const pointers = (refusals[read] as { pointers: readonly string[] }).pointers;
      first.add(pointers[0]);
      for (const p of pointers) any.add(p);
    }
  };
  return {
    at(pointer) {
      update();
      return first.has(pointer);
    },
    under(pointer) {
      update();
      return any.has(pointer) || prefixes(pointer).some((p) => any.has(p));
    },
  };
}
