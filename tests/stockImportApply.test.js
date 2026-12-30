const request = require("supertest");
const path = require("path");
const xlsx = require("xlsx");
const app = require("../app");
const Product = require("../models/Product");
const StockImportRun = require("../models/StockImportRun");

const base = "/api/v1/auth";
const FIXTURE = path.join(__dirname, "fixtures/closing-stock.xls");

// The first registered user becomes admin (see tests/adminGuards.test.js).
async function makeAdmin() {
  await request(app)
    .post(`${base}/register`)
    .send({ name: "Admin User", phone: "9000000001", pin: "111111" });
  const res = await request(app)
    .post(`${base}/login`)
    .send({ identifier: "9000000001", pin: "111111" });
  return res.body.token;
}

let adminToken;

beforeEach(async () => {
  adminToken = await makeAdmin();
});

function adminAgent() {
  return {
    post: (url) =>
      request(app).post(url).set("Authorization", `Bearer ${adminToken}`),
  };
}

describe("POST /api/v1/stock-import/apply", () => {
  it("rejects a non-admin", async () => {
    // No token and no attachment: authenticateUser rejects before any body
    // is read, so attaching a file here would only race the server's
    // early-close against supertest still streaming it.
    const res = await request(app).post("/api/v1/stock-import/apply");
    expect([401, 403]).toContain(res.status);
  });

  it("writes quantities, sizes and inStock for matched rows", async () => {
    const p = await Product.create({
      brand: "WalkaroO",
      article: "W5687",
      price: 279,
      itemSet: [{ size: "6x10", lengths: 6 }],
      colors: { SBRN: ["a.jpg"], DBRN: ["b.jpg"] },
    });
    await adminAgent()
      .post("/api/v1/stock-import/apply")
      .attach("file", FIXTURE)
      .expect(201);
    const after = await Product.findById(p._id);
    const sbrn = after.colorsStock.find((c) => c.color === "SBRN");
    // The file also holds SBRN in 1X5 and other sizes; this product is 6x10.
    expect(sbrn.qty).toBe(175);
    expect(sbrn.inStock).toBe(true);
    expect(sbrn.sizes.map((s) => s.size)).toEqual(["6X10"]);
  });

  it("keeps colorsStock in the same order as the colours Map", async () => {
    const p = await Product.create({
      brand: "WalkaroO",
      article: "W5687",
      price: 279,
      itemSet: [{ size: "6x10", lengths: 6 }],
      colors: { SBRN: ["a.jpg"], DBRN: ["b.jpg"] },
    });
    await adminAgent().post("/api/v1/stock-import/apply").attach("file", FIXTURE);
    const after = await Product.findById(p._id);
    expect(after.colorsStock.map((c) => c.color)).toEqual([
      ...after.colors.keys(),
    ]);
  });

  it("sweeps a colour absent from the file when every row for that article resolved", async () => {
    const p = await Product.create({
      brand: "WalkaroO",
      article: "WGP53443",
      price: 1,
      itemSet: [{ size: "6x10", lengths: 6 }],
      colors: { BLK: ["a.jpg"], BRN: ["b.jpg"], OLV: ["c.jpg"] },
    });
    await adminAgent().post("/api/v1/stock-import/apply").attach("file", FIXTURE);
    const after = await Product.findById(p._id);
    expect(after.colorsStock.find((c) => c.color === "OLV")).toMatchObject({
      inStock: false,
      qty: 0,
    });
  });

  it("does NOT sweep an article that has an unresolved row", async () => {
    // W5687's file rows include BKGY, GREEN, LXBK, LXBR and BRN, none of which resolve
    // against these colour keys. One unresolved row must disable the sweep for the whole
    // article, leaving LNXBRN — absent from the file — still in stock.
    const p = await Product.create({
      brand: "WalkaroO",
      article: "W5687",
      price: 279,
      itemSet: [{ size: "6x10", lengths: 6 }],
      colors: { SBRN: ["a.jpg"], DBRN: ["b.jpg"], LNXBRN: ["c.jpg"] },
    });
    await adminAgent().post("/api/v1/stock-import/apply").attach("file", FIXTURE);
    const after = await Product.findById(p._id);
    expect(after.colorsStock.find((c) => c.color === "LNXBRN").inStock).toBe(
      true
    );
  });

  it("refuses the sweep for the whole upload when a row is unparseable", async () => {
    // matchRows sees only the one parseable row below; by its own accounting
    // article "9999" is 100% resolved (1 of 1), which would normally make it
    // sweepable. The second row never reaches matchRows at all -
    // parseClosingStock drops it as "unparseable-row" first, because it has
    // no trailing "(NxM)" size - so there is no article to blame it on, and
    // the controller must refuse the sweep for the entire upload rather than
    // trust matchRows' per-article count. Without that extra gate, RED
    // (never mentioned) would be swept to zero; with it, RED must survive.
    const p = await Product.create({
      brand: "WalkaroO",
      article: "9999",
      price: 1,
      itemSet: [{ size: "6x10", lengths: 6 }],
      colors: { BLK: ["a.jpg"], RED: ["b.jpg"] },
    });

    const workbook = xlsx.utils.book_new();
    const sheet = xlsx.utils.aoa_to_sheet([
      ["S.No.", "Description", "Total Stock", "Unit"],
      ["WALKAROO", "", "", ""],
      [1, "9999 BLK                (6X10)", 7, "PR"],
      [2, "9999 BLK NO TRAILING SIZE", 3, "PR"],
    ]);
    xlsx.utils.book_append_sheet(workbook, sheet, "Sheet1");
    const buffer = xlsx.write(workbook, { type: "buffer", bookType: "xlsx" });

    const res = await adminAgent()
      .post("/api/v1/stock-import/apply")
      .attach("file", buffer, "closing-stock-bad-row.xlsx");

    expect(res.status).toBe(201);
    expect(res.body.sweepSkipped).toBe(true);
    expect(res.body.counts.swept).toBe(0);
    expect(
      res.body.warnings.some((w) => /sweep skipped/i.test(w))
    ).toBe(true);

    const after = await Product.findById(p._id);
    expect(after.colorsStock.find((c) => c.color === "BLK").qty).toBe(7);
    expect(after.colorsStock.find((c) => c.color === "RED").inStock).toBe(
      true
    );
  });

  it("writes a colour at or below one set's worth of pairs as out of stock", async () => {
    // One set is 6 pairs, so a colour left holding 6 or fewer has no set to
    // ship: apply must write inStock:false for it even though the file
    // reported a non-zero quantity. 7 pairs - one over a full set - stays in
    // stock, pinning the boundary at "more than 6", not "6 or more".
    const p = await Product.create({
      brand: "WalkaroO",
      article: "7777",
      price: 1,
      itemSet: [{ size: "6x10", lengths: 6 }],
      colors: { BLK: ["a.jpg"], RED: ["b.jpg"], TAN: ["c.jpg"] },
    });

    const workbook = xlsx.utils.book_new();
    const sheet = xlsx.utils.aoa_to_sheet([
      ["S.No.", "Description", "Total Stock", "Unit"],
      [1, "7777 BLK                (6X10)", 1, "PR"],
      [2, "7777 RED                (6X10)", 6, "PR"],
      [3, "7777 TAN                (6X10)", 7, "PR"],
    ]);
    xlsx.utils.book_append_sheet(workbook, sheet, "Sheet1");
    const buffer = xlsx.write(workbook, { type: "buffer", bookType: "xlsx" });

    await adminAgent()
      .post("/api/v1/stock-import/apply")
      .attach("file", buffer, "closing-stock-low-qty.xlsx");

    const after = await Product.findById(p._id);
    const byColor = Object.fromEntries(
      after.colorsStock.map((c) => [c.color, c])
    );
    expect(byColor.BLK).toMatchObject({ qty: 1, inStock: false });
    expect(byColor.RED).toMatchObject({ qty: 6, inStock: false });
    expect(byColor.TAN).toMatchObject({ qty: 7, inStock: true });
    // TAN alone keeps the product itself sellable.
    expect(after.inStock).toBe(true);
  });

  it("drops product-level inStock when every colour is at or below a set", async () => {
    // The whole point of the rule: a product whose colours are all down to
    // scraps must leave the shop, not sit there advertising sets nobody can
    // be sent.
    const p = await Product.create({
      brand: "WalkaroO",
      article: "7778",
      price: 1,
      itemSet: [{ size: "6x10", lengths: 6 }],
      colors: { BLK: ["a.jpg"], RED: ["b.jpg"] },
    });

    const workbook = xlsx.utils.book_new();
    const sheet = xlsx.utils.aoa_to_sheet([
      ["S.No.", "Description", "Total Stock", "Unit"],
      [1, "7778 BLK                (6X10)", 2, "PR"],
      [2, "7778 RED                (6X10)", 5, "PR"],
    ]);
    xlsx.utils.book_append_sheet(workbook, sheet, "Sheet1");
    const buffer = xlsx.write(workbook, { type: "buffer", bookType: "xlsx" });

    await adminAgent()
      .post("/api/v1/stock-import/apply")
      .attach("file", buffer, "closing-stock-all-low.xlsx");

    const after = await Product.findById(p._id);
    expect(after.colorsStock.every((c) => c.inStock === false)).toBe(true);
    expect(after.inStock).toBe(false);
  });

  it("derives product-level inStock as the OR of its colours", async () => {
    // A product with a single colour whose only matched row reports a zero
    // quantity ends that colour at inStock:false - and since it owns no
    // other colour, product-level inStock (the OR of all its colours) must
    // land on false too. Deliberately self-contained (one product, one row,
    // no sibling document, no sweep involved at all) so this proves the OR
    // purely from a product's own matched-row colours.
    const p = await Product.create({
      brand: "WalkaroO",
      article: "8888",
      price: 1,
      itemSet: [{ size: "6x10", lengths: 6 }],
      colors: { BLK: ["a.jpg"] },
    });

    const workbook = xlsx.utils.book_new();
    const sheet = xlsx.utils.aoa_to_sheet([
      ["S.No.", "Description", "Total Stock", "Unit"],
      ["WALKAROO", "", "", ""],
      [1, "8888 BLK                (6X10)", 0, "PR"],
    ]);
    xlsx.utils.book_append_sheet(workbook, sheet, "Sheet1");
    const buffer = xlsx.write(workbook, { type: "buffer", bookType: "xlsx" });

    await adminAgent()
      .post("/api/v1/stock-import/apply")
      .attach("file", buffer, "closing-stock-zero-qty.xlsx");

    const after = await Product.findById(p._id);
    expect(after.colorsStock.every((c) => c.inStock === false)).toBe(true);
    expect(after.colorsStock.every((c) => c.qty === 0)).toBe(true);
    expect(after.inStock).toBe(false);
  });

  it("marks a dash-stock colour and a colour at or below 6 pairs out of stock, keeping the real qty", async () => {
    const p = await Product.create({
      brand: "WalkaroO",
      article: "8889",
      price: 1,
      itemSet: [{ size: "6x10", lengths: 6 }],
      colors: { BLK: ["a.jpg"], BRN: ["b.jpg"], TAN: ["c.jpg"] },
    });

    const workbook = xlsx.utils.book_new();
    const sheet = xlsx.utils.aoa_to_sheet([
      ["S.No.", "Description", "Total Stock", "Unit"],
      ["WALKAROO", "", "", ""],
      [1, "8889 BLK                (6X10)", "      -", "PR"],
      [2, "8889 BRN                (6X10)", 6, "PR"],
      [3, "8889 TAN                (6X10)", 7, "PR"],
    ]);
    xlsx.utils.book_append_sheet(workbook, sheet, "Sheet1");
    const buffer = xlsx.write(workbook, { type: "buffer", bookType: "xlsx" });

    await adminAgent()
      .post("/api/v1/stock-import/apply")
      .attach("file", buffer, "closing-stock-threshold.xlsx")
      .expect(201);

    const after = await Product.findById(p._id);
    const byColor = Object.fromEntries(after.colorsStock.map((c) => [c.color, c]));
    expect(byColor.BLK).toMatchObject({ qty: 0, inStock: false });
    expect(byColor.BRN).toMatchObject({ qty: 6, inStock: false });
    expect(byColor.TAN).toMatchObject({ qty: 7, inStock: true });
    expect(after.inStock).toBe(true);
  });

  it("does NOT sweep a sibling document whose rows never resolved to it", async () => {
    // Two products share article WGP53443. The file's only two rows for that
    // article (BLK qty 42, BRN qty 50) resolve against the first product's
    // colours - the second product, sharing only the article number, owns
    // neither colour and no row ever chose it. Sweepable must be seeded from
    // the products rows actually resolved to, not from every document that
    // merely shares the article bucket - the women's/kids' WLR73014 hazard
    // from the design doc, reproduced with two sibling documents here.
    await Product.create({
      brand: "WalkaroO",
      article: "WGP53443",
      price: 1,
      itemSet: [{ size: "6x10", lengths: 6 }],
      colors: { BLK: ["a.jpg"], BRN: ["b.jpg"] },
    });
    const sibling = await Product.create({
      brand: "WalkaroO",
      article: "WGP53443",
      price: 269,
      gender: "female",
      itemSet: [{ size: "6x10", lengths: 6 }],
      colors: { ZZX1: ["c.jpg"], ZZX2: ["d.jpg"] },
    });
    await adminAgent().post("/api/v1/stock-import/apply").attach("file", FIXTURE);
    const after = await Product.findById(sibling._id);
    expect(after.colorsStock.every((c) => c.inStock === true)).toBe(true);
    expect(after.colorsStock.every((c) => c.qty === 0)).toBe(true);
    expect(after.inStock).toBe(true);
  });

  it("is idempotent: applying the same file twice gives the same quantities", async () => {
    const p = await Product.create({
      brand: "WalkaroO",
      article: "W5687",
      price: 279,
      itemSet: [{ size: "6x10", lengths: 6 }],
      colors: { SBRN: ["a.jpg"] },
    });
    await adminAgent().post("/api/v1/stock-import/apply").attach("file", FIXTURE);
    const first = (await Product.findById(p._id)).colorsStock[0].qty;
    await adminAgent().post("/api/v1/stock-import/apply").attach("file", FIXTURE);
    expect((await Product.findById(p._id)).colorsStock[0].qty).toBe(first);
  });

  it("applies exactly what the preview showed", async () => {
    await Product.create({
      brand: "WalkaroO",
      article: "W5687",
      price: 279,
      itemSet: [{ size: "6x10", lengths: 6 }],
      colors: { SBRN: ["a.jpg"], DBRN: ["b.jpg"] },
    });
    const preview = (
      await adminAgent().post("/api/v1/stock-import/preview").attach("file", FIXTURE)
    ).body;
    const applied = (
      await adminAgent().post("/api/v1/stock-import/apply").attach("file", FIXTURE)
    ).body;
    const key = (c) => `${c.productId}|${c.color}|${c.after.qty}`;
    expect(preview.changes.length).toBeGreaterThan(0);
    expect(applied.changes.map(key).sort()).toEqual(
      [...preview.changes, ...preview.sweep, ...preview.wrongSize].map(key).sort()
    );
  });

  it("records the run with before/after detail", async () => {
    // Collections are wiped after every test (tests/setup.js), so this test
    // is self-contained: without a matching product, there would be nothing
    // for the run to have changed.
    await Product.create({
      brand: "WalkaroO",
      article: "W5687",
      price: 279,
      itemSet: [{ size: "6x10", lengths: 6 }],
      colors: { SBRN: ["a.jpg"], DBRN: ["b.jpg"] },
    });
    const res = await adminAgent()
      .post("/api/v1/stock-import/apply")
      .attach("file", FIXTURE);
    const run = await StockImportRun.findById(res.body.runId);
    expect(run.reportDate.toISOString().slice(0, 10)).toBe("2026-11-26");
    expect(run.changes.length).toBeGreaterThan(0);
    expect(run.changes[0]).toHaveProperty("before.qty");
    // Persisted with the full plan before the write runs, then flipped once
    // the write actually completes - never left at "pending" on success.
    expect(run.status).toBe("applied");
  });

  it("does not touch a colour-less product sharing a fully-resolved article", async () => {
    // Mirrors the measured catalog shape: a colour-less document sharing an
    // article with a document whose rows fully resolve must never be forced
    // out of stock just for being swept-up by the gate.
    await Product.create({
      brand: "WalkaroO",
      article: "WGP53443",
      price: 1,
      itemSet: [{ size: "6x10", lengths: 6 }],
      colors: { BLK: ["a.jpg"], BRN: ["b.jpg"] },
    });
    const colorless = await Product.create({
      brand: "WalkaroO",
      article: "WGP53443",
      price: 1,
      itemSet: [{ size: "6x10", lengths: 6 }],
      colors: {},
    });
    await adminAgent().post("/api/v1/stock-import/apply").attach("file", FIXTURE);
    const after = await Product.findById(colorless._id);
    expect(after.inStock).toBe(true);
    expect(after.colorsStock).toEqual([]);
  });

  it("writes a single bulkWrite rather than one save() per product", async () => {
    const bulkWriteSpy = jest.spyOn(Product, "bulkWrite");
    await Product.create({
      brand: "WalkaroO",
      article: "W5687",
      price: 279,
      itemSet: [{ size: "6x10", lengths: 6 }],
      colors: { SBRN: ["a.jpg"], DBRN: ["b.jpg"] },
    });
    await adminAgent().post("/api/v1/stock-import/apply").attach("file", FIXTURE);
    expect(bulkWriteSpy).toHaveBeenCalledTimes(1);
    bulkWriteSpy.mockRestore();
  });
});
