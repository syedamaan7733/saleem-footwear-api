const matchRows = require("../../utils/closingStock/matchRows");

const HEADING = "PARAGON POLYMERS";
const product = (article = "1225", id = "p1") => ({ _id: id, article, brand: "PARAGON",
  itemSet: [{ size: "6x10" }], colors: { BLK: [], BRN: [] } });
let line = 0;
const row = (name, number = "1225", o = {}) => ({ lineNo: ++line, description: `${name} ${number}`, name, number,
  article: number, colorCode: "BLK", size: "6X10", qty: 5, brandGroup: HEADING, ...o });
const run = (rows, products, names, articleMode = "number") =>
  matchRows(rows, products, { headings: { [HEADING]: { brands: ["PARAGON"], articleMode } }, choices: { names } });

it("holds a number used under two names until each is answered", () => {
  const out = run([row("BLK EVA"), row("PARALITE")], [product()]);
  expect(out.sharedNumbers).toEqual([
    expect.objectContaining({
      brand: "PARAGON",
      number: "1225",
      names: [
        expect.objectContaining({ names: ["BLK EVA"], productIds: null }),
        expect.objectContaining({ names: ["PARALITE"], productIds: null }),
      ],
      candidates: [{ productId: "p1", article: "1225", sizes: ["6x10"] }],
    }),
  ]);
  expect(out.matched).toEqual([]);
  expect([...out.sweepable]).toEqual([]);
});

it("uses the answers, and keeps the entry so it can be changed", () => {
  const out = run([row("BLK EVA", "1225", { qty: 65 }), row("PARALITE", "1225", { qty: 19 })], [product()], {
    "PARAGON|PARALITE|1225": ["p1"],
    "PARAGON|BLK EVA|1225": [],
  });
  expect(out.matched.map((m) => [m.productId, m.qty])).toEqual([["p1", 19]]);
  expect(out.unmatchedArticles.map((u) => u.article)).toEqual(["BLK EVA 1225"]);
  expect(out.unmatchedArticles[0].shopArticle).toBe("1225");
  expect([...out.sweepable]).toEqual(["p1"]);
  expect(out.sharedNumbers[0].names.map((n) => n.productIds)).toEqual([[], ["p1"]]);
});

it("holds only the unanswered name but still blocks clearing", () => {
  const out = run([row("BLK EVA"), row("PARALITE")], [product()], { "PARAGON|PARALITE|1225": ["p1"] });
  expect(out.matched).toHaveLength(1);
  expect([...out.sweepable]).toEqual([]);
});

it.each([["PARAGON SANDAL", "PARAGON SANDEL"], ["VERETX", "VERTEX"], ["Max", "MAX"]])(
  "treats %s and %s as one name", (a, b) => {
    const out = run([row(a), row(b)], [product()]);
    expect(out.sharedNumbers).toEqual([]);
    expect(out.matched[0].qty).toBe(10);
  });

it("keeps short names apart even though they differ by two letters", () =>
  expect(run([row("BX", "100"), row("WS", "100")], [product("100")]).sharedNumbers).toHaveLength(1));

it("asks nothing when the shop does not have the number", () =>
  expect(run([row("BLK EVA"), row("PARALITE")], [product("999")]).sharedNumbers).toEqual([]));

it("asks nothing when articles are matched by name and number", () => {
  const rows = ["BX", "WS"].map((name) => row(name, "100", { article: `${name}100` }));
  expect(run(rows, [product("BX100")], {}, "name-number").sharedNumbers).toEqual([]);
});

describe("a remembered answer when the file has only one of the names", () => {
  const answers = { "PARAGON|PARALITE|1225": [], "PARAGON|BLK EVA|1225": ["p1"] };
  it("still keeps a name that is not in the shop off the product", () => {
    const out = run([row("PARALITE")], [product()], answers);
    expect(out.matched).toEqual([]);
    expect([...out.sweepable]).toEqual([]);
    expect(out.sharedNumbers).toHaveLength(1);
  });
  it("still sends a name to its own product", () => {
    const second = { ...product("1225", "p2") };
    const out = run([row("PARALITE")], [product(), second], { ...answers, "PARAGON|PARALITE|1225": ["p2"] });
    expect(out.matched.map((m) => m.productId)).toEqual(["p2"]);
  });
});
