const fs = require("fs");
const path = require("path");
const parseClosingStock = require("../../utils/closingStock/parseClosingStock");

const buf = () => fs.readFileSync(path.join(__dirname, "../fixtures/closing-stock.xls"));

describe("parseClosingStock", () => {
  it("returns exactly the 193 data rows, skipping headers, page breaks and the TOTAL row", () => {
    expect(parseClosingStock(buf()).rows).toHaveLength(193);
  });

  it("splits article, colour and size, dropping the marker", () => {
    const row = parseClosingStock(buf()).rows.find((r) => r.description.startsWith("W 5687 SBRN (R)") && r.description.includes("6X10"));
    expect(row).toMatchObject({ article: "W5687", colorCode: "SBRN", size: "6X10", qty: 175 });
  });

  it("handles a row with no prefix", () => {
    const row = parseClosingStock(buf()).rows.find((r) => r.article === "4610");
    expect(row).toMatchObject({ colorCode: "BLK", qty: 15 });
  });

  it("parses whitespace-padded negative quantities as numbers and warns", () => {
    const { rows, warnings } = parseClosingStock(buf());
    const row = rows.find((r) => r.article === "WY3348");
    expect(row.qty).toBe(-12);
    expect(warnings.filter((w) => w.type === "negative-quantity")).toHaveLength(4);
  });

  it("reads the report date and the brand groups", () => {
    const out = parseClosingStock(buf());
    expect(out.reportDate.toISOString().slice(0, 10)).toBe("2026-11-26");
    expect(out.brandGroups).toEqual(["WALKAROO"]);
  });

  it("tags each row with the brand group it sits under", () => {
    expect(parseClosingStock(buf()).rows.every((r) => r.brandGroup === "WALKAROO")).toBe(true);
  });

  it("rejects a workbook that is not a closing-stock report", () => {
    const xlsx = require("xlsx");
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet([["name", "qty"], ["widget", 3]]), "Sheet1");
    const bad = xlsx.write(wb, { type: "buffer", bookType: "xlsx" });
    expect(() => parseClosingStock(bad)).toThrow(/closing stock/i);
  });

  it("does not let a differently-named branch's repeated page chrome leak into brandGroups", () => {
    const xlsx = require("xlsx");
    const aoa = [
      ["ACME TRADERS", "", "", ""],
      ["", "", "", ""],
      ["CLOSING STOCK AS ON 01/01/2026", "", "", ""],
      ["S.No.", "Description", "Total Stock", "Unit"],
      ["", "", "", ""],
      ["WALKAROO", "", "", ""],
      [1, "4610 BLK                     (6X10)", 15, "PAIR"],
      ["", "", "", ""],
      ["", "", "", ""],
      ["ACME TRADERS", "", "", ""],
      ["CLOSING STOCK AS ON 01/01/2026", "", "", ""],
      ["S.No.", "Description", "Total Stock", "Unit"],
      [2, "BX 1669 BKYL                 (6X10)", 55, "PAIR"],
    ];
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet(aoa), "Sheet1");
    const buffer = xlsx.write(wb, { type: "buffer", bookType: "xlsx" });

    const out = parseClosingStock(buffer);

    expect(out.brandGroups).toEqual(["WALKAROO"]);
    expect(out.rows).toHaveLength(2);
    expect(out.rows.every((r) => r.brandGroup === "WALKAROO")).toBe(true);
  });
  it("reads a dash in Total Stock as zero instead of skipping the row", () => {
    const xlsx = require("xlsx");
    const aoa = [
      ["S.No.", "Description", "Total Stock", "Unit"],
      ["WALKAROO", "", "", ""],
      [1, "4610 BLK                     (6X10)", "       -", "PAIR"],
      [2, "4610 BRN                     (6X10)", "--", "PAIR"],
      [3, "4610 TAN                     (6X10)", 12, "PAIR"],
    ];
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet(aoa), "Sheet1");
    const buffer = xlsx.write(wb, { type: "buffer", bookType: "xlsx" });

    const out = parseClosingStock(buffer);

    expect(out.rows.map((r) => [r.colorCode, r.qty])).toEqual([
      ["BLK", 0],
      ["BRN", 0],
      ["TAN", 12],
    ]);
    expect(out.warnings.filter((w) => w.type === "unparseable-row")).toHaveLength(0);
  });
});
