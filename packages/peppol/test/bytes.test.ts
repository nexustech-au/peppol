import { describe, expect, test } from "bun:test";
import { decodeBase64, sha256Hex } from "../src/bytes";

const ascii = (s: string) => new TextEncoder().encode(s);

describe("bytes", () => {
  test("sha256Hex matches the FIPS 180-4 examples", () => {
    expect(sha256Hex(ascii(""))).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(sha256Hex(ascii("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(sha256Hex(ascii("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"))).toBe(
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
    );
    expect(sha256Hex(new Uint8Array(1000).fill(0x61))).toBe(
      "41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3",
    );
  });

  test("decodeBase64 decodes padded and wrapped text", () => {
    expect(new TextDecoder().decode(decodeBase64("aGVsbG8=") as Uint8Array)).toBe("hello");
    expect(new TextDecoder().decode(decodeBase64("aGk=") as Uint8Array)).toBe("hi");
    expect(new TextDecoder().decode(decodeBase64("aGVs\n bG8h") as Uint8Array)).toBe("hello!");
    expect(decodeBase64("")?.length).toBe(0);
  });

  test("decodeBase64 refuses what isn't base64", () => {
    expect(decodeBase64("a")).toBeNull();
    expect(decodeBase64("aGVsbG8")).toBeNull();
    expect(decodeBase64("ab$d")).toBeNull();
    expect(decodeBase64("ab=d")).toBeNull();
    expect(decodeBase64("abc==")).toBeNull();
  });
});
