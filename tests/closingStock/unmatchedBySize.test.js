const matchRows = require("../../utils/closingStock/matchRows");

let line = 0;
const row = (o) => ({ lineNo: ++line, description: "", article: "3310", colorCode: "BLK", size: "6X10",
  qty: 5, brandGroup: "PARAGON", ...o });
const missing = (rows, products = []) => matchRows(rows, products).unmatchedArticles;

it("lists a missing article once per size", () => {
  const out = missing([
    row({ size: "6X10", qty: 10 }),
    row({ size: "4X5", qty: 20 }),
    row({ size: "1X3", qty: 30 }),
  ]);
  expect(out.map((u) => [u.article, u.size, u.fileRows.map((r) => r.qty)])).toEqual([
    ["3310", "6X10", [10]],
    ["3310", "4X5", [20]],
    ["3310", "1X3", [30]],
  ]);
});

it("keeps the colours of one size together", () => {
  const out = missing([row({ colorCode: "BLK" }), row({ colorCode: "BRN" }), row({ size: "1X3", colorCode: "TAN" })]);
  expect(out.map((u) => [u.size, u.fileRows.map((r) => r.colorCode)])).toEqual([
    ["6X10", ["BLK", "BRN"]],
    ["1X3", ["TAN"]],
  ]);
});

it("lists an article's sizes next to each other", () => {
  const out = missing([row({}), row({ article: "777" }), row({ size: "1X3" })]);
  expect(out.map((u) => `${u.article} ${u.size}`)).toEqual(["3310 6X10", "3310 1X3", "777 6X10"]);
});

it("does not merge the same number under two brand headings", () => {
  const out = missing([row({}), row({ brandGroup: "AJANTA" })]);
  expect(out.map((u) => u.brandGroup)).toEqual(["PARAGON", "AJANTA"]);
});

it("still suggests near-miss articles on every size", () => {
  const shop = [{ _id: "a", article: "3311", brand: "PARAGON", itemSet: [{ size: "6x10" }], colors: { BLK: [] } }];
  expect(missing([row({}), row({ size: "1X3" })], shop).map((u) => u.suggestions)).toEqual([["3311"], ["3311"]]);
});
