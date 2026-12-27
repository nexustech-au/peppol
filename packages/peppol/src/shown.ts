/**
 * A caller's value for a message, without calling any method of its own: a
 * string as it is, another primitive as JSON prints it, else its JSON type.
 */
export function shown(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || typeof value === "number" || typeof value === "boolean") return `${value}`;
  if (Array.isArray(value)) return "a list";
  return typeof value === "object" ? "an object" : typeof value;
}
