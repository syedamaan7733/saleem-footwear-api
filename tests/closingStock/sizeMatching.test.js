const matchRows = require("../../utils/closingStock/matchRows");
const resolveColor = require("../../utils/closingStock/resolveColor");

const prod = (o) => ({ _id: o.id, article: o.article || "100", brand: o.brand || "WalkaroO",
  itemSet: o.sizes.map((size) => ({ size, lengths: 6 })), colors: o.colors || { BRN: [] } });
const row = (o) => ({ lineNo: 1, description: "", article: "100", colorCode: "BRN", size: "6X9", qty: 1, brandGroup: "WALKAROO", ...o });

const big = prod({ id: "big", sizes: ["6x9"] });
const small = prod({ id: "small", sizes: ["1x3"] });

it("puts 6X9 stock only on the 6x9 product", () => {
  const out = matchRows([row({ qty: 300 })], [big, small]);
  expect(out.matched.map((m) => [m.productId, m.qty])).toEqual([["big", 300]]);
});

it("never uses colour to override size", () => {
  const out = matchRows([row({ qty: 300 })], [small]);
  expect(out.matched).toEqual([]);
  expect(out.sizeNotInShop).toEqual([
    expect.objectContaining({ article: "100", colorCode: "BRN", size: "6X9", qty: 300, shopSizes: ["1x3"] }),
  ]);
});

it("keeps a kids' 12X1 off a 6x10 product", () => {
  const out = matchRows([row({ size: "12X1" })], [prod({ id: "men", sizes: ["6x10"] })]);
  expect(out.matched).toEqual([]);
  expect(out.sizeNotInShop).toHaveLength(1);
});

describe("close sizes", () => {
  const men = prod({ id: "men", sizes: ["6x10"] });
  it("are held, and block clearing, until confirmed", () => {
    const out = matchRows([row({ qty: 9 })], [men]);
    expect(out.matched).toEqual([]);
    expect(out.closeSizes).toEqual([
      expect.objectContaining({ productId: "men", colorCode: "BRN", fileSize: "6X9", productSizes: ["6x10"], qty: 9 }),
    ]);
    expect([...out.sweepable]).toEqual([]);
  });
  it("match once confirmed", () => {
    const out = matchRows([row({ qty: 9 })], [men], { choices: { closeSizes: { "men|6X9": true } } });
    expect(out.matched[0]).toMatchObject({ productId: "men", qty: 9 });
    expect(out.closeSizes).toEqual([]);
  });
  it("lose to an exact size", () => {
    const out = matchRows([row({ qty: 9 })], [men, big]);
    expect(out.matched[0].productId).toBe("big");
  });
  it("go to the colour owner when two products share the size", () => {
    const other = prod({ id: "other", sizes: ["6x10"], colors: { OLV: [] } });
    const out = matchRows([row({})], [other, men]);
    expect(out.closeSizes.map((c) => c.productId)).toEqual(["men"]);
  });
  it("still report a colour the product lacks", () => {
    const out = matchRows([row({ colorCode: "ZZZZ" })], [men]);
    expect(out.unresolvedColors).toHaveLength(1);
    expect(out.closeSizes).toEqual([]);
  });
});

it("a size the shop lacks does not block clearing the article's other product", () => {
  const out = matchRows([row({ lineNo: 1 }), row({ lineNo: 2, size: "11X12" })], [big]);
  expect([...out.sweepable]).toEqual(["big"]);
});

describe("brand limit", () => {
  const headings = { "PARAGON POLYMERS": { brands: ["PARAGON "] } };
  const paragonRow = row({ brandGroup: "PARAGON POLYMERS" });
  it("ignores another brand's product with the same article", () => {
    const out = matchRows([paragonRow], [prod({ id: "o", brand: "AJANTA", sizes: ["6x9"] })], { headings });
    expect(out.matched).toEqual([]);
    expect(out.unmatchedArticles).toHaveLength(1);
  });
  it("compares brands trimmed and case-insensitively", () => {
    const out = matchRows([paragonRow], [prod({ id: "p", brand: "Paragon", sizes: ["6x9"] })], { headings });
    expect(out.matched[0].productId).toBe("p");
  });
  it("matches nothing for a heading with no brand chosen", () => {
    const out = matchRows([paragonRow], [prod({ id: "p", brand: "PARAGON", sizes: ["6x9"] })], { headings: {} });
    expect(out.matched).toEqual([]);
  });
});

describe("remembered colours", () => {
  it("are used after a direct match and only when the product has them", () => {
    expect(resolveColor("BLU", ["BLUE"], "BLUE")).toMatchObject({ key: "BLUE", via: "remembered" });
    expect(resolveColor("BLU", ["BLU", "BLUE"], "BLUE")).toMatchObject({ key: "BLU", via: "direct" });
    expect(resolveColor("BLU", ["RED"], "BLUE").key).toBeNull();
  });
  it("apply per brand", () => {
    const products = [prod({ id: "p", brand: "PARAGON ", sizes: ["6x9"], colors: { BLUE: [] } })];
    const rows = [row({ colorCode: "Blu" })];
    expect(matchRows(rows, products, { choices: { colors: { "PARAGON|BLU": "BLUE" } } }).matched).toHaveLength(1);
    expect(matchRows(rows, products, { choices: { colors: { "AJANTA|BLU": "BLUE" } } }).matched).toHaveLength(0);
  });
});
