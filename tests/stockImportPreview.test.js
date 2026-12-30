const request = require("supertest");
const path = require("path");
const xlsx = require("xlsx");
const app = require("../app");
const Product = require("../models/Product");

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

describe("POST /api/v1/stock-import/preview", () => {
  it("rejects a non-admin", async () => {
    // authenticateUser runs before upload.single("file") and rejects before
    // any body is read, so attaching the 52KB fixture here only races the
    // server's early-close against supertest still streaming it (EPIPE).
    // The assertion only cares about the auth outcome, not the upload.
    const res = await request(app).post("/api/v1/stock-import/preview");
    expect([401, 403]).toContain(res.status);
  });

  it("previews without writing anything", async () => {
    const p = await Product.create({
      brand: "WalkaroO",
      article: "W5687",
      price: 279,
      itemSet: [{ size: "6x10", lengths: 6 }],
      colors: { SBRN: ["a.jpg"] },
    });
    const res = await adminAgent()
      .post("/api/v1/stock-import/preview")
      .attach("file", FIXTURE);
    expect(res.status).toBe(200);
    expect(res.body.counts.rows).toBe(193);
    expect(res.body.changes.find((c) => c.color === "SBRN").after.qty).toBe(
      214
    );
    const after = await Product.findById(p._id);
    expect(after.colorsStock[0].qty).toBe(0);
  });

  it("reports unresolved colours and unmatched articles", async () => {
    const res = await adminAgent()
      .post("/api/v1/stock-import/preview")
      .attach("file", FIXTURE);
    expect(res.body.unmatchedArticles.length).toBeGreaterThan(0);
  });

  it("carries the file's rows on each unmatched article so the UI can pre-fill", async () => {
    const res = await adminAgent().post("/api/v1/stock-import/preview").attach("file", FIXTURE);
    const gg = res.body.unmatchedArticles.find((u) => u.article === "GG5688");
    expect(gg.fileRows).toEqual(expect.arrayContaining([
      expect.objectContaining({ colorCode: "BRN", qty: 24, size: "6X10" }),
      expect.objectContaining({ colorCode: "TAN", qty: 31, size: "6X10" }),
    ]));
  });

  it("reports blocked rows separately from warnings", async () => {
    const res = await adminAgent().post("/api/v1/stock-import/preview").attach("file", FIXTURE);
    expect(Array.isArray(res.body.blockedRows)).toBe(true);
    expect(res.body.counts.blockedRows).toBe(res.body.blockedRows.length);
  });

  it("rejects a request with no file", async () => {
    const res = await adminAgent().post("/api/v1/stock-import/preview");
    expect(res.status).toBe(400);
  });

  it("previews a colour at or below one set's worth of pairs as out of stock", async () => {
    // Customers buy in sets of 6 pairs, so 6 or fewer pairs left is nothing
    // sellable: the preview an admin approves must say "out of stock" for
    // those, not show them as a no-op that leaves the colour on the shop.
    const p = await Product.create({
      brand: "WalkaroO",
      article: "7777",
      price: 1,
      itemSet: [{ size: "6x10", lengths: 6 }],
      colors: { BLK: ["a.jpg"], RED: ["b.jpg"], TAN: ["c.jpg"] },
    });
    await Product.updateOne(
      { _id: p._id },
      {
        $set: {
          inStock: true,
          colorsStock: [
            { color: "BLK", qty: 40, inStock: true, sizes: [] },
            { color: "RED", qty: 40, inStock: true, sizes: [] },
            { color: "TAN", qty: 40, inStock: true, sizes: [] },
          ],
        },
      }
    );

    const workbook = xlsx.utils.book_new();
    const sheet = xlsx.utils.aoa_to_sheet([
      ["S.No.", "Description", "Total Stock", "Unit"],
      [1, "7777 BLK                (6X10)", 1, "PR"],
      [2, "7777 RED                (6X10)", 6, "PR"],
      [3, "7777 TAN                (6X10)", 7, "PR"],
    ]);
    xlsx.utils.book_append_sheet(workbook, sheet, "Sheet1");
    const buffer = xlsx.write(workbook, { type: "buffer", bookType: "xlsx" });

    const res = await adminAgent()
      .post("/api/v1/stock-import/preview")
      .attach("file", buffer, "closing-stock-low-qty.xlsx");

    const byColor = Object.fromEntries(
      res.body.changes.map((c) => [c.color, c.after])
    );
    expect(byColor.BLK).toMatchObject({ qty: 1, inStock: false });
    expect(byColor.RED).toMatchObject({ qty: 6, inStock: false });
    // Exactly one pair over a full set is still sellable - the boundary is
    // "more than 6", not "6 or more".
    expect(byColor.TAN).toMatchObject({ qty: 7, inStock: true });
  });

  it("rejects a workbook that is not a closing-stock report", async () => {
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(
      wb,
      xlsx.utils.aoa_to_sheet([["name", "qty"], ["widget", 3]]),
      "Sheet1"
    );
    const bad = xlsx.write(wb, { type: "buffer", bookType: "xlsx" });
    const res = await adminAgent()
      .post("/api/v1/stock-import/preview")
      .attach("file", bad, "not-closing-stock.xlsx");
    expect(res.status).toBe(400);
  });

  it("rejects a non-spreadsheet file (e.g. an image picked by mistake) with 400, not 500", async () => {
    // xlsx.read throws its own "PNG Image File is not a spreadsheet" for
    // this, a message that never matched the old /closing stock/i filter and
    // escaped as an uncaught 500. Picking the wrong file out of a Downloads
    // folder is the most likely mistake an admin makes.
    const pngBytes = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(100),
    ]);
    const res = await adminAgent()
      .post("/api/v1/stock-import/preview")
      .attach("file", pngBytes, "closing-stock.png");
    expect(res.status).toBe(400);
  });

  it("rejects a file over the upload size limit with 400, not 500", async () => {
    // multer rejects this before the route handler ever runs (LIMIT_FILE_SIZE),
    // and the global error handler previously had no special case for it, so
    // it fell through to the default 500.
    const tooBig = Buffer.alloc(6 * 1024 * 1024, 1);
    const res = await adminAgent()
      .post("/api/v1/stock-import/preview")
      .attach("file", tooBig, "closing-stock-huge.xls");
    expect(res.status).toBe(400);
  });
});
