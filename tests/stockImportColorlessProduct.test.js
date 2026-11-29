const request = require("supertest");
const path = require("path");

// This file-scoped mock stubs matchRows so the test can directly assert the
// controller's own defensive guard, independent of whether today's real
// matching logic can produce a colour-less product in `sweepable` (after the
// Fix 1 narrowing, it practically can't - a row can never resolve to a
// product with no colour keys to resolve against). The guard in the
// controller must hold regardless of how `sweepable`/`matched` are computed.
jest.mock("../utils/closingStock/matchRows");

const app = require("../app");
const Product = require("../models/Product");
const matchRows = require("../utils/closingStock/matchRows");

const base = "/api/v1/auth";
const FIXTURE = path.join(__dirname, "fixtures/closing-stock.xls");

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

describe("apply: a product with no colour keys", () => {
  it("is left untouched even when matchRows marks it sweepable", async () => {
    const p = await Product.create({
      brand: "WalkaroO",
      article: "NOCLR1",
      price: 10,
      itemSet: [{ size: "6x10", lengths: 6 }],
      colors: {},
    });

    matchRows.mockReturnValue({
      matched: [],
      unmatchedArticles: [],
      unresolvedColors: [],
      blockedRows: [],
      sweepable: new Set([String(p._id)]),
      warnings: [],
    });

    const res = await adminAgent()
      .post("/api/v1/stock-import/apply")
      .attach("file", FIXTURE);

    expect(res.status).toBe(201);

    const after = await Product.findById(p._id);
    // Product-level inStock default is true and must stay that way: an empty
    // colorsStock must never be built for a colour-less product just because
    // it landed in `sweepable`.
    expect(after.inStock).toBe(true);
    expect(
      res.body.changes.some((c) => c.productId === String(p._id))
    ).toBe(false);
  });
});
