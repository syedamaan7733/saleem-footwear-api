const fs = require("fs");
const path = require("path");
const xlsx = require("xlsx");
const parseClosingStock = require("../../utils/closingStock/parseClosingStock");
const { detectLayout } = require("../../utils/closingStock/detectLayout");

const fixture = (name) => fs.readFileSync(path.join(__dirname, "../fixtures", name));
const paragon = () => fixture("closing-stock-paragon.xls");
const book = (aoa) => {
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet(aoa), "Stock");
  return xlsx.write(wb, { type: "buffer", bookType: "xlsx" });
};
const paragonSettings = {
  sheet: "MARG ERP 9+ Excel Report",
  headerRow: 7,
  columns: { article: 1, color: 1, size: 1, qty: 2 },
  headings: { "PARAGON POLYMERS": { brands: ["PARAGON"], articleMode: "number" } },
};

describe("Paragon file", () => {
  it("reads every row", () => {
    const out = parseClosingStock(paragon(), paragonSettings);
    expect(out.rows).toHaveLength(447);
    expect(out.warnings.filter((w) => w.type === "unparseable-row")).toEqual([]);
    expect(out.brandGroups).toEqual(["PARAGON POLYMERS"]);
    expect(out.rows[1]).toMatchObject({ article: "3330", colorCode: "BLU", size: "6X10", qty: 26, brandGroup: "PARAGON POLYMERS" });
  });
  it("compares the printed total and the serial numbers", () => {
    const { fileCheck } = parseClosingStock(paragon(), paragonSettings);
    expect(fileCheck).toMatchObject({ printedTotal: 15950, sum: 16024 });
    expect(fileCheck.missingSerials).toHaveLength(11);
  });
});

describe("custom layout", () => {
  const settings = {
    sheet: "Stock",
    headerRow: 1,
    columns: { article: 0, color: 1, size: 2, qty: 3 },
    headings: { "": { brands: ["PARAGON"], articleMode: "number" } },
  };
  const aoa = [
    ["My shop"],
    ["Item", "Shade", "Size Run", "Pairs"],
    ["BLOT 3330", "BLU", "6/10", 26],
    ["BLOT 3330", "RED", "6/10", ""],
    ["BLOT 3331", "RED", "6/10", "  -"],
    ["Item", "Shade", "Size Run", "Pairs"],
    ["BLOT 3332", "RED", "6/10", 4],
    ["TOTAL", "", "", 30],
  ];
  it("reads separate columns and ignores totals and repeated headers", () => {
    const out = parseClosingStock(book(aoa), settings);
    expect(out.rows.map((r) => [r.article, r.colorCode, r.size, r.qty])).toEqual([
      ["3330", "BLU", "6X10", 26],
      ["3331", "RED", "6X10", 0],
      ["3332", "RED", "6X10", 4],
    ]);
    expect(out.rows[0].lineNo).toBe(3);
    expect(out.fileCheck.printedTotal).toBe(30);
  });
  it("reports a blank quantity instead of treating it as zero", () => {
    const out = parseClosingStock(book(aoa), settings);
    expect(out.warnings).toEqual([
      expect.objectContaining({ type: "unparseable-row", cause: "bad-quantity", lineNo: 4 }),
    ]);
  });
});

it("reports a blank quantity on a standard file too", () => {
  const out = parseClosingStock(book([
    ["S.No.", "Description", "Total Stock", "Unit"],
    [1, "4610 BLK (6X10)", "", "PAIR"],
  ]));
  expect(out.rows).toEqual([]);
  expect(out.warnings[0]).toMatchObject({ cause: "bad-quantity", lineNo: 1 });
});

describe("detectLayout", () => {
  it.each(["closing-stock.xls", "closing-stock-paragon.xls"])("recognises %s", (name) =>
    expect(detectLayout(fixture(name))).toMatchObject({
      headerRow: 7,
      isStandard: true,
      columns: { article: 1, color: 1, size: 1, qty: 2 },
    }));
  it("guesses separate columns from header words", () =>
    expect(detectLayout(book([["My shop"], ["Item", "Shade", "Size Run", "Pairs"], ["A 1", "B", "6x9", 1]]))).toMatchObject({
      sheet: "Stock", headerRow: 1, isStandard: false,
      headers: ["Item", "Shade", "Size Run", "Pairs"],
      columns: { article: 0, color: 1, size: 2, qty: 3 },
    }));
  it("leaves columns empty when nothing is recognised", () =>
    expect(detectLayout(book([["foo", "bar"], ["x", 1]]))).toMatchObject({
      headerRow: 0, columns: { article: null, color: null, size: null, qty: null },
    }));
});

describe("rows that would otherwise vanish", () => {
  const standard = ["S.No.", "Description", "Total Stock", "Unit"];
  it("reads a row whose serial number is blank", () => {
    const out = parseClosingStock(book([standard, [1, "1225 BLK (6X10)", 5, "PAIR"], ["", "1225 BRN (6X10)", 33, "PAIR"]]));
    expect(out.rows.map((r) => [r.colorCode, r.qty])).toEqual([["BLK", 5], ["BRN", 33]]);
  });
  it("reads serial numbers written as text", () => {
    const out = parseClosingStock(book([standard, ["1.", "1225 BLK (6X10)", 5, "PAIR"], ["A2", "1225 BRN (6X10)", 6, "PAIR"]]));
    expect(out.rows).toHaveLength(2);
  });
  it("reports a quantity with no article", () => {
    const settings = { sheet: "Stock", headerRow: 0, columns: { article: 0, color: 1, size: 2, qty: 3 }, headings: {} };
    const out = parseClosingStock(book([["Item", "Shade", "Size", "Pairs"], ["1225", "BLK", "6X10", 5], ["", "BRN", "6X10", 33]]), settings);
    expect(out.rows).toHaveLength(1);
    expect(out.warnings).toEqual([expect.objectContaining({ type: "unparseable-row", cause: "no-article" })]);
  });
  it("still ignores totals", () => {
    const out = parseClosingStock(book([standard, [1, "1225 BLK (6X10)", 5, "PAIR"], ["", "Sub Total", 5, ""], ["", "TOTAL", 5, ""]]));
    expect(out.warnings).toEqual([]);
  });
});

it("starts a new brand at a heading further down the page", () => {
  const out = parseClosingStock(book([
    ["S.No.", "Description", "Total Stock", "Unit"],
    ["PARAGON POLYMERS", "", "", ""],
    [1, "1225 BLK (6X10)", 19, "PAIR"],
    ["EEKEN", "", "", ""],
    [2, "1225 BLK (6X10)", 7, "PAIR"],
  ]));
  expect(out.brandGroups).toEqual(["PARAGON POLYMERS", "EEKEN"]);
  expect(out.rows.map((r) => r.brandGroup)).toEqual(["PARAGON POLYMERS", "EEKEN"]);
});
