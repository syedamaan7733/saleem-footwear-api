const Product = require("../../models/Product");
const StockImportRun = require("../../models/StockImportRun");

describe("closing stock schema changes", () => {
  it("defaults qty to 0 and keeps colorsStock aligned with colors", async () => {
    const p = await Product.create({ brand: "B", article: "A1", price: 1,
      itemSet: [{ size: "6x10", lengths: 6 }], colors: { SBRN: ["a.jpg"], DBRN: ["b.jpg"] } });
    expect(p.colorsStock.map((c) => c.color)).toEqual(["SBRN", "DBRN"]);
    expect(p.colorsStock[0].qty).toBe(0);
  });

  it("preserves qty and sizes when the colours Map is edited", async () => {
    const p = await Product.create({ brand: "B", article: "A2", price: 1,
      itemSet: [{ size: "6x10", lengths: 6 }], colors: { SBRN: ["a.jpg"] } });
    p.colorsStock[0].qty = 42;
    p.colorsStock[0].sizes = [{ size: "6X10", qty: 42, inStock: true }];
    await p.save();
    p.colors.set("DBRN", ["b.jpg"]);
    await p.save();
    const saved = await Product.findById(p._id);
    expect(saved.colorsStock.find((c) => c.color === "SBRN").qty).toBe(42);
    expect(saved.colorsStock.map((c) => c.color)).toEqual(["SBRN", "DBRN"]);
  });

  it("stores a run record", async () => {
    const run = await StockImportRun.create({ fileName: "CLOSING STOCK.XLS",
      reportDate: new Date("2026-11-26"), counts: { rows: 193, matched: 81 } });
    expect(run.appliedAt).toBeInstanceOf(Date);
  });
});
