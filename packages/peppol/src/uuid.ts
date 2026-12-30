/**
 * Whether `value` is a UUIDv7, as Bookkee's document ids are: 8-4-4-4-12
 * hex digits, either case, its version nibble 7 and its variant 10xx (the
 * first digit of its fourth group 8, 9, a or b).
 */
export function isUuidv7(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
