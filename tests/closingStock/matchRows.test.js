const matchRows = require("../../utils/closingStock/matchRows");

const prod = (o) => ({ _id: o.id, article: o.article, brand: o.brand || "WalkaroO",
  itemSet: (o.sizes || ["6x10"]).map((size) => ({ size, lengths: 6 })), colors: o.colors });
const row = (o) => ({ lineNo: o.lineNo || 1, description: o.description || "", article: o.article,
  colorCode: o.colorCode, size: o.size, qty: o.qty, brandGroup: o.brandGroup || "WALKAROO" });

it("picks the document whose size range overlaps most", () => {
  const products = [prod({ id: "kids", article: "W5687", sizes: ["1x5"], colors: { SBRN: [] } }),
                    prod({ id: "mens", article: "W5687", sizes: ["6x10"], colors: { SBRN: [] } })];
  const out = matchRows([row({ article: "W5687", colorCode: "SBRN", size: "7X10", qty: 75 })], products);
  expect(out.matched[0]).toMatchObject({ productId: "mens", colorKey: "SBRN", qty: 75 });
});

it("falls back to colour when no size overlaps and exactly one candidate owns it", () => {
  const products = [prod({ id: "a", article: "X1", sizes: ["PORI 23-24"], colors: { BLK: [] } })];
  const out = matchRows([row({ article: "X1", colorCode: "BLK", size: "6X10", qty: 5 })], products);
  expect(out.matched[0]).toMatchObject({ productId: "a", colorKey: "BLK" });
});

it("reports the row as unmatched when no size overlaps and TWO candidates own the colour", () => {
  const products = [
    prod({ id: "kids", article: "W5687", sizes: ["1x5"], colors: { SBRN: [] } }),
    prod({ id: "mens", article: "W5687", sizes: ["6x10"], colors: { SBRN: [] } }),
  ];
  const out = matchRows([row({ article: "W5687", colorCode: "SBRN", size: "11X12", qty: 24 })], products);
  expect(out.matched).toHaveLength(0);
  expect(out.warnings.some((w) => w.type === "no-size-overlap")).toBe(true);
});

it("SUMS two rows that land on the same product and colour", () => {
  const products = [prod({ id: "a", article: "WGR53248", colors: { BURG: [] } })];
  const out = matchRows([
    row({ lineNo: 1, article: "WGR53248", colorCode: "BURG", size: "6X10", qty: 24 }),
    row({ lineNo: 2, article: "WGR53248", colorCode: "BURG", size: "6X9", qty: 1 }),
  ], products);
  expect(out.matched).toHaveLength(1);
  expect(out.matched[0].qty).toBe(25);
  expect(out.matched[0].sizes).toEqual([{ size: "6X10", qty: 24 }, { size: "6X9", qty: 1 }]);
});

it("reports an unmatched article with near-miss suggestions", () => {
  const products = [prod({ id: "a", article: "WC4843", colors: { LGRY: [] } })];
  const out = matchRows([row({ article: "WC4823", colorCode: "LGRY", size: "6X10", qty: 48 })], products);
  expect(out.matched).toHaveLength(0);
  expect(out.unmatchedArticles[0]).toMatchObject({ article: "WC4823", suggestions: ["WC4843"] });
});

it("marks an article sweepable only when every one of its rows resolved", () => {
  const products = [prod({ id: "a", article: "A1", colors: { BLK: [], NAVY: [] } })];
  const ok = matchRows([row({ article: "A1", colorCode: "BLK", size: "6X10", qty: 5 })], products);
  expect([...ok.sweepable]).toEqual(["a"]);
  const bad = matchRows([
    row({ lineNo: 1, article: "A1", colorCode: "BLK", size: "6X10", qty: 5 }),
    row({ lineNo: 2, article: "A1", colorCode: "ZZZZ", size: "6X10", qty: 5 }),
  ], products);
  expect([...bad.sweepable]).toEqual([]);
  expect(bad.unresolvedColors).toHaveLength(1);
});

it("returns an empty sweep set for an empty file", () => {
  const out = matchRows([], [prod({ id: "a", article: "A1", colors: { BLK: [] } })]);
  expect([...out.sweepable]).toEqual([]);
  expect(out.matched).toEqual([]);
});

it("warns when a matched article's brand differs from its group", () => {
  const products = [prod({ id: "a", article: "A1", brand: "AJANTA", colors: { BLK: [] } })];
  const out = matchRows([row({ article: "A1", colorCode: "BLK", size: "6X10", qty: 5 })], products);
  expect(out.warnings.some((w) => w.type === "brand-mismatch")).toBe(true);
});

it("warns of a marker collision when the same product+colour is hit by rows whose raw description differs only by a condition marker", () => {
  const products = [prod({ id: "a", article: "WGR53248", colors: { BURG: [] } })];
  const out = matchRows([
    row({ lineNo: 1, article: "WGR53248", colorCode: "BURG", size: "6X10", qty: 24, description: "WGR 53248 BURG (6X10)" }),
    row({ lineNo: 2, article: "WGR53248", colorCode: "BURG", size: "6X10", qty: 1, description: "WGR 53248 BURG(R) (6X10)" }),
  ], products);
  const warning = out.warnings.find((w) => w.type === "marker-collision");
  expect(warning).toMatchObject({ productId: "a", colorKey: "BURG", lineNos: [1, 2] });
  expect(warning.descriptions).toEqual(["WGR 53248 BURG (6X10)", "WGR 53248 BURG(R) (6X10)"]);
});

// NOTE: every one of these needs TWO candidate documents. With a single
// candidate the row never reaches the branch being split: one candidate whose
// size overlaps is chosen outright, and one that owns the colour is chosen by
// the existing colour fallback. Only a multi-document article reaches it —
// which is also why all 36 real rows sit on duplicated articles.

it("reports a genuine size gap as no-size-overlap", () => {
  const products = [
    prod({ id: "x", article: "W1", sizes: ["1x5"], colors: { SBRN: [] } }),
    prod({ id: "y", article: "W1", sizes: ["6x10"], colors: { SBRN: [] } }),
  ];
  const out = matchRows([row({ article: "W1", colorCode: "SBRN", size: "11X12", qty: 24 })], products);
  expect(out.warnings.filter((w) => w.type === "no-size-overlap")).toHaveLength(1);
  expect(out.blockedRows).toHaveLength(0);
  expect(out.unresolvedColors).toHaveLength(0);
});

it("reports a colour no candidate owns as an unresolved colour, not a size problem", () => {
  const products = [
    prod({ id: "x", article: "W1", sizes: ["6x10"], colors: { SBRN: [] } }),
    prod({ id: "y", article: "W1", sizes: ["6x10"], colors: { DBRN: [] } }),
  ];
  const out = matchRows([row({ article: "W1", colorCode: "BKGY", size: "6X10", qty: 5 })], products);
  expect(out.unresolvedColors).toHaveLength(1);
  expect(out.unresolvedColors[0]).toMatchObject({ article: "W1", colorCode: "BKGY" });
  expect(out.warnings.filter((w) => w.type === "no-size-overlap")).toHaveLength(0);
  expect(out.blockedRows).toHaveLength(0);
});

it("reports a row ambiguous between duplicate documents as blocked", () => {
  const products = [
    prod({ id: "x", article: "W1", sizes: ["6x10"], colors: { SBRN: [] } }),
    prod({ id: "y", article: "W1", sizes: ["6x10"], colors: { SBRN: [] } }),
  ];
  const out = matchRows([row({ article: "W1", colorCode: "SBRN", size: "6X10", qty: 5 })], products);
  expect(out.blockedRows).toHaveLength(1);
  expect(out.blockedRows[0].candidateProductIds).toEqual(["x", "y"]);
  expect(out.matched).toHaveLength(0);
});

it("REVIEW FOCUS 1: a reclassified row still blocks its article from the sweep", () => {
  const products = [
    prod({ id: "x", article: "W1", sizes: ["6x10"], colors: { SBRN: [] } }),
    prod({ id: "y", article: "W1", sizes: ["6x10"], colors: { DBRN: [] } }),
  ];
  const out = matchRows([
    row({ lineNo: 1, article: "W1", colorCode: "SBRN", size: "6X10", qty: 5 }),
    row({ lineNo: 2, article: "W1", colorCode: "BKGY", size: "6X10", qty: 5 }),
  ], products);
  expect(out.unresolvedColors).toHaveLength(1);   // line 2 reclassified
  expect([...out.sweepable]).toEqual([]);         // line 2 still counts as unresolved
});

it("REVIEW FOCUS 2: a blocked row still blocks its article from the sweep", () => {
  const products = [
    prod({ id: "x", article: "W2", sizes: ["1x5"], colors: { SBRN: [] } }),
    prod({ id: "y", article: "W2", sizes: ["6x10"], colors: { SBRN: [] } }),
  ];
  const out = matchRows([
    row({ lineNo: 1, article: "W2", colorCode: "SBRN", size: "1X5", qty: 5 }),
    row({ lineNo: 2, article: "W2", colorCode: "ZZZZ", size: "11X12", qty: 5 }),
  ], products);
  expect(out.blockedRows).toHaveLength(1);        // line 2: no overlap, no owner, two candidates
  expect([...out.sweepable]).toEqual([]);         // line 2 still counts as unresolved
});

it("REVIEW FOCUS 3: a genuine size-gap row still blocks its article from the sweep", () => {
  const products = [
    prod({ id: "x", article: "W3", sizes: ["1x5"], colors: { SBRN: [] } }),
    prod({ id: "y", article: "W3", sizes: ["6x10"], colors: { SBRN: [] } }),
  ];
  const out = matchRows([
    row({ lineNo: 1, article: "W3", colorCode: "SBRN", size: "1X5", qty: 5 }),
    row({ lineNo: 2, article: "W3", colorCode: "SBRN", size: "11X12", qty: 5 }),
  ], products);
  expect(out.warnings.filter((w) => w.type === "no-size-overlap")).toHaveLength(1); // line 2
  expect([...out.sweepable]).toEqual([]);         // line 2 still counts as unresolved
});

it("reports a single-candidate row with no size overlap and no colour match as unresolved, not blocked", () => {
  const products = [prod({ id: "x", article: "W4", sizes: ["6x10"], colors: { SBRN: [] } })];
  const out = matchRows([row({ article: "W4", colorCode: "ZZZZ", size: "11X12", qty: 5 })], products);
  expect(out.unresolvedColors).toHaveLength(1);
  expect(out.unresolvedColors[0]).toMatchObject({ article: "W4", colorCode: "ZZZZ" });
  expect(out.blockedRows).toHaveLength(0);
});

it("does not accuse the placeholder candidate of a brand mismatch when colour is unresolved", () => {
  const products = [
    prod({ id: "x", article: "W5", sizes: ["6x10"], colors: { SBRN: [] }, brand: "WalkaroO" }),
    prod({ id: "y", article: "W5", sizes: ["6x10"], colors: { DBRN: [] }, brand: "VEEKESY" }),
  ];
  const out = matchRows([row({ article: "W5", colorCode: "BKGY", size: "6X10", qty: 5, brandGroup: "VEEKESY" })], products);
  expect(out.unresolvedColors).toHaveLength(1);
  expect(out.warnings.filter((w) => w.type === "brand-mismatch")).toHaveLength(0);
});

it("keeps sweepable, matched productId and unresolvedColors productId as plain strings even when given object ids", () => {
  class FakeObjectId {
    constructor(value) { this.value = value; }
    toString() { return this.value; }
  }
  const products = [
    prod({ id: new FakeObjectId("64ab"), article: "A1", colors: { BLK: [] } }),
    prod({ id: new FakeObjectId("64ac"), article: "A2", colors: { BLK: [] } }),
  ];
  const out = matchRows([
    row({ lineNo: 1, article: "A1", colorCode: "BLK", size: "6X10", qty: 5 }),
    row({ lineNo: 2, article: "A2", colorCode: "ZZZZ", size: "6X10", qty: 5 }),
  ], products);
  expect(out.matched[0].productId).toBe("64ab");
  expect(typeof out.matched[0].productId).toBe("string");
  expect([...out.sweepable]).toEqual(["64ab"]);
  expect(out.sweepable.has("64ab")).toBe(true);
  expect(out.unresolvedColors[0].productId).toBe("64ac");
  expect(typeof out.unresolvedColors[0].productId).toBe("string");
});
