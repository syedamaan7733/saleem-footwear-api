const { parseSizes, sizeFit, sizeLabel } = require("../../utils/closingStock/sizeRange");

describe("sizeFit", () => {
  it.each([
    ["6X10", ["6x10 "], "exact"],
    ["6X10", ["6-10"], "exact"],
    ["5X9", ["5x09"], "exact"],
    ["6X9", ["6x10"], "close"],
    ["6X10", ["6x9"], "close"],
    ["6X110", ["6x10"], "close"],
    ["8X11", ["6x10"], "none"],
    ["2X5", ["6x10"], "none"],
    ["12X1", ["6x10"], "none"],
    ["12X1", ["12x1"], "exact"],
    ["6X9", ["12x1"], "none"],
    ["5X9", ["4x9-5x9"], "exact"],
    ["1X3", ["6x9", "1x3"], "exact"],
    ["6X10", ["PORI 23-24-26-28"], "none"],
    ["6X10", [], "none"],
  ])("%s against %j is %s", (row, sizes, fit) => expect(sizeFit(row, sizes)).toBe(fit));
});

describe("parseSizes", () => {
  it("reads several ranges from one value", () =>
    expect(parseSizes("8x10/11x13").map((s) => s.label)).toEqual(["8X10", "11X13"]));
  it("returns nothing for sizes it cannot read", () => {
    expect(parseSizes("PORI 23-24-26-28")).toEqual([]);
    expect(parseSizes("")).toEqual([]);
    expect(parseSizes(undefined)).toEqual([]);
  });
});

it("sizeLabel normalises the many ways a size is written", () => {
  expect(["6/10", "(6x10)", "6 - 10", "(11/12"].map(sizeLabel)).toEqual(["6X10", "6X10", "6X10", "11X12"]);
  expect(sizeLabel("BLK")).toBeNull();
});
