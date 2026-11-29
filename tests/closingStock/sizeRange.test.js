const { parseSizeRange, overlapScore } = require("../../utils/closingStock/sizeRange");

describe("parseSizeRange", () => {
  it.each([["6X10", 6, 10], ["6x10 ", 6, 10], ["6-10 ", 6, 10], ["5x09", 5, 9], ["9x1", 1, 9]])(
    "parses %s", (input, lo, hi) => expect(parseSizeRange(input)).toEqual({ lo, hi })
  );
  it.each(["PORI 23-24-26-28", "8x10/11x13", "4x9-5x9", ""])("returns null for %s", (v) =>
    expect(parseSizeRange(v)).toBeNull()
  );
});

describe("overlapScore", () => {
  it("scores ERP 7X10 against catalog 6x10 as a 4-point overlap", () =>
    expect(overlapScore({ lo: 7, hi: 10 }, { lo: 6, hi: 10 })).toBe(4));
  it("scores 6X9 against 6x10 as 4", () =>
    expect(overlapScore({ lo: 6, hi: 9 }, { lo: 6, hi: 10 })).toBe(4));
  it("returns a non-positive score when ranges do not meet", () =>
    expect(overlapScore({ lo: 11, hi: 12 }, { lo: 6, hi: 10 })).toBeLessThanOrEqual(0));
  it("returns a non-positive score when either side is null", () =>
    expect(overlapScore(null, { lo: 6, hi: 10 })).toBeLessThanOrEqual(0));
});
