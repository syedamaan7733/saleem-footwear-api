const buildPlan = require("../../utils/closingStock/buildPlan");

const product = (o = {}) => ({ _id: "p1", article: "100", brand: "AJANTA", itemSet: [{ size: "6x9" }],
  colors: { GRY: [], BLK: [] },
  colorsStock: [
    { color: "GRY", qty: 154, inStock: true, sizes: [{ size: "6X9", qty: 10, inStock: true }, { size: "2X5", qty: 144, inStock: true }] },
    { color: "BLK", qty: 20, inStock: true, sizes: [] },
  ], ...o });
const row = (o = {}) => ({ lineNo: 1, description: "", name: "", number: "100", article: "100", colorCode: "GRY",
  size: "2X5", qty: 144, brandGroup: "AJANTA", ...o });
const parsed = (rows, warnings = []) => ({ rows, warnings, fileCheck: {} });
const unreadable = { type: "unparseable-row", cause: "no-size", lineNo: 9, description: "x" };
const headings = (articleMode = "name-number") => ({ AJANTA: { brands: ["AJANTA"], articleMode } });
const plan = (rows, products, { warnings, articleMode } = {}) =>
  buildPlan({ parsed: parsed(rows, warnings), products, settings: { headings: headings(articleMode) }, choices: {} });

describe("wrong-size stock already stored", () => {
  it("is removed, keeping the right size, even when no row matched the product", () => {
    const out = plan([row()], [product()]);
    expect(out.changes).toEqual([
      expect.objectContaining({
        productId: "p1", color: "GRY", reason: "wrong-size",
        before: expect.objectContaining({ qty: 154 }),
        after: { qty: 10, inStock: true, sizes: [{ size: "6X9", qty: 10, inStock: true }] },
      }),
    ]);
    expect(out.bulkOps).toHaveLength(1);
    expect(out.bulkOps[0].updateOne.update.$set.colorsStock.map((c) => [c.color, c.qty])).toEqual([["GRY", 10], ["BLK", 20]]);
    expect(out.counts.wrongSize).toBe(1);
  });

  it("stays when any row in the file is unreadable", () => {
    const out = plan([row()], [product()], { warnings: [unreadable] });
    expect(out.changes).toEqual([]);
    expect(out.sweepSkipped).toBe(true);
  });

  it("stays when the article is not in the file", () =>
    expect(plan([row({ article: "200" })], [product()]).changes).toEqual([]));

  it("stays when the product's own size cannot be read", () =>
    expect(plan([row()], [product({ itemSet: [{ size: "PORI 23-24-26-28" }] })]).changes).toEqual([]));

  it("stays when the number is an unanswered shared number", () => {
    const rows = [row({ name: "BLK EVA" }), row({ name: "PARALITE" })];
    expect(plan(rows, [product()], { articleMode: "number" }).changes).toEqual([]);
  });

  it("does not count a contained size as wrong", () => {
    const p = product({ itemSet: [{ size: "6x10" }], colorsStock: [
      { color: "GRY", qty: 10, inStock: true, sizes: [{ size: "6X9", qty: 10, inStock: true }] }] });
    expect(plan([row({ size: "11X12" })], [p]).changes).toEqual([]);
  });
});

it("marks matched and swept colours with their reasons", () => {
  const out = plan([row({ size: "6X9", qty: 7 })], [product()]);
  expect(out.changes.map((c) => [c.color, c.reason, c.after.qty])).toEqual([["GRY", "row", 7], ["BLK", "sweep", 0]]);
  expect(out.sweep).toHaveLength(1);
});

it("lists sweep candidates but does not apply them when a row is unreadable", () => {
  const out = plan([row({ size: "6X9", qty: 7 })], [product()], { warnings: [unreadable] });
  expect(out.sweep).toHaveLength(1);
  expect(out.changes.map((c) => c.reason)).toEqual(["row"]);
});

describe("other sizes of a matched colour", () => {
  const both = () => product({ itemSet: [{ size: "6x10" }, { size: "1x3" }], colors: { GRY: [] }, colorsStock: [
    { color: "GRY", qty: 80, inStock: true, sizes: [{ size: "6X10", qty: 50, inStock: true }, { size: "1X3", qty: 30, inStock: true }] }] });
  const small = row({ size: "1X3", qty: 19 });
  const sizesAfter = (out) => out.changes[0].after.sizes.map((s) => [s.size, s.qty]);

  it("stay while a close size is waiting for confirmation", () => {
    const out = plan([small, row({ lineNo: 2, size: "6X9", qty: 33 })], [both()]);
    expect(sizesAfter(out)).toEqual([["1X3", 19], ["6X10", 50]]);
    expect(out.changes[0].after.qty).toBe(69);
  });
  it("stay when a row is unreadable", () =>
    expect(sizesAfter(plan([small], [both()], { warnings: [unreadable] }))).toEqual([["1X3", 19], ["6X10", 50]]));
  it("are cleared when every row of the article was matched", () =>
    expect(sizesAfter(plan([small], [both()]))).toEqual([["1X3", 19]]));
  it("do not bring back a wrong size", () => {
    const out = plan([row({ size: "6X9", qty: 7 }), row({ lineNo: 2, colorCode: "ZZZZ", size: "6X9" })], [product()]);
    expect(sizesAfter(out)).toEqual([["6X9", 7]]);
  });
});
