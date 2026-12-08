import { describe, expect, it } from "vitest";
import { encodeQr, qrPath, rsDivisor, rsRemainder } from "../src/lib/qr";

/** Reads the format information next to the top-left finder pattern: level and mask. */
function formatOf(modules: boolean[][]): { level: number; mask: number } {
  const bit = (x: number, y: number) => (modules[y]![x] ? 1 : 0);
  const cells: [number, number][] = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  const bits = cells.reduce((value, [x, y], i) => value | (bit(x, y) << i), 0) ^ 0x5412;
  return { level: bits >>> 13, mask: (bits >>> 10) & 7 };
}

describe("QR codes", () => {
  it("computes the error correction of the standard's example (HELLO WORLD, 1-M)", () => {
    const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
    expect(rsRemainder(data, rsDivisor(10))).toEqual([196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
  });

  it("draws the fixed patterns and says level and mask where readers look for them", () => {
    const code = encodeQr("otpauth://totp/Udon:alice%40example.com?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Udon&digits=6&period=30");
    expect(code.size).toBe(code.version * 4 + 17);
    expect(code.modules).toHaveLength(code.size);
    // Three finder patterns: a dark ring, a light ring, a dark centre.
    for (const [x, y] of [[0, 0], [code.size - 7, 0], [0, code.size - 7]] as const) {
      expect(code.modules[y]![x]).toBe(true);
      expect(code.modules[y + 1]![x + 1]).toBe(false);
      expect(code.modules[y + 3]![x + 3]).toBe(true);
      expect(code.modules[y + 6]![x + 6]).toBe(true);
    }
    // The timing patterns alternate.
    for (let i = 8; i < code.size - 8; i++) expect(code.modules[6]![i]).toBe(i % 2 === 0);
    expect(formatOf(code.modules)).toEqual({ level: 0, mask: code.mask });
    // The dark module next to the bottom-left finder.
    expect(code.modules[code.size - 8]![8]).toBe(true);
  });

  it("takes the smallest version that holds the text, as bytes", () => {
    expect(encodeQr("A").version).toBe(1);
    // 14 bytes fill a version 1 at the medium level; one more needs a version 2.
    expect(encodeQr("x".repeat(14)).version).toBe(1);
    expect(encodeQr("x".repeat(15)).version).toBe(2);
    // Accents take two bytes each.
    expect(encodeQr("é".repeat(7)).version).toBe(1);
    expect(encodeQr("é".repeat(8)).version).toBe(2);
    expect(encodeQr("x".repeat(2331)).version).toBe(40);
    expect(() => encodeQr("x".repeat(2332))).toThrow(RangeError);
  });

  it("draws the dark modules as one path inside a quiet zone", () => {
    const code = encodeQr("A");
    const path = qrPath(code);
    const dark = code.modules.flat().filter(Boolean).length;
    expect(path.match(/M/g)).toHaveLength(dark);
    // The top-left module sits after the 4-unit margin.
    expect(path.startsWith("M4,4h1v1h-1z")).toBe(true);
  });
});
