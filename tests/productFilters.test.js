const request = require("supertest");
const xlsx = require("xlsx");
const app = require("../app");
const Product = require("../models/Product");

const auth = "/api/v1/auth";

async function tokenFor(phone, pin) {
  await request(app).post(`${auth}/register`).send({ name: "User " + phone, phone, pin });
  const res = await request(app).post(`${auth}/login`).send({ identifier: phone, pin });
  return res.body.token;
}

// The first registered user becomes admin (see adminGuards.test.js).
const adminToken = () => tokenFor("9000000001", "111111");

function makeProduct(overrides = {}, stock = []) {
  return {
    brand: "Generic",
    article: "ART",
    category: "casual",
    gender: "male",
    price: 500,
    itemSet: [{ size: "7", lengths: 12 }],
    colors: { RED: ["a.jpg"] },
    colorsStock: stock,
    ...overrides,
  };
}

async function seed() {
  await Product.create(
    makeProduct({ brand: "Nike", article: "AF1", category: "sports", price: 900, colors: { RED: ["a.jpg"], BLUE: ["b.jpg"] } }, [
      { color: "RED", qty: 30, inStock: true, sizes: [{ size: "7", qty: 30, inStock: true }] },
      { color: "BLUE", qty: 20, inStock: true },
    ])
  );
  await Product.create(
    makeProduct({ brand: "Adidas", article: "UB22", category: "running", gender: "female", price: 1200 }, [
      { color: "RED", qty: 5, inStock: true },
    ])
  );
  await Product.create(
    makeProduct({ brand: "Bata", article: "SCHOOL01", category: "sports", inStock: false, price: 300 }, [
      { color: "RED", qty: 0, inStock: false },
    ])
  );
}

const articles = (res) => res.body.products.map((p) => p.article).sort();

describe("GET /products filters", () => {
  beforeEach(seed);

  it("filters by category", async () => {
    const res = await request(app).get("/api/v1/products?category=sports");
    expect(articles(res)).toEqual(["AF1", "SCHOOL01"]);
    expect(res.body.totalProducts).toBe(2);
  });

  it("accepts several comma-separated categories", async () => {
    const res = await request(app).get("/api/v1/products?category=running,sports");
    expect(res.body.totalProducts).toBe(3);
  });

  it("filters by stock=in / stock=out", async () => {
    const inRes = await request(app).get("/api/v1/products?stock=in");
    expect(articles(inRes)).toEqual(["AF1", "UB22"]);
    const outRes = await request(app).get("/api/v1/products?stock=out");
    expect(articles(outRes)).toEqual(["SCHOOL01"]);
  });

  it("keeps supporting the legacy inStock param", async () => {
    const res = await request(app).get("/api/v1/products?inStock=false");
    expect(articles(res)).toEqual(["SCHOOL01"]);
  });

  it("combines category + stock", async () => {
    const res = await request(app).get("/api/v1/products?category=sports&stock=in");
    expect(articles(res)).toEqual(["AF1"]);
  });

  it("filters by gender aliases, brand and price range", async () => {
    expect(articles(await request(app).get("/api/v1/products?gender=women"))).toEqual(["UB22"]);
    expect(articles(await request(app).get("/api/v1/products?brand=nike"))).toEqual(["AF1"]);
    expect(
      articles(await request(app).get("/api/v1/products?minPrice=400&maxPrice=1000"))
    ).toEqual(["AF1"]);
  });

  it("ignores qty filters and hides totalQty for anonymous users", async () => {
    const res = await request(app).get("/api/v1/products?minQty=10");
    expect(res.body.totalProducts).toBe(3);
    expect(res.body.products[0].totalQty).toBeUndefined();
  });

  it("lets admins filter by total stock quantity", async () => {
    const token = await adminToken();
    const res = await request(app)
      .get("/api/v1/products?minQty=1&maxQty=10")
      .set("Authorization", `Bearer ${token}`);
    expect(articles(res)).toEqual(["UB22"]);
    expect(res.body.products[0].totalQty).toBe(5);
  });

  it("lets admins sort by stock quantity", async () => {
    const token = await adminToken();
    const res = await request(app)
      .get("/api/v1/products?sortBy=stockQty&sortOrder=desc")
      .set("Authorization", `Bearer ${token}`);
    expect(res.body.products.map((p) => p.totalQty)).toEqual([50, 5, 0]);
  });
});

describe("GET /products/filters", () => {
  beforeEach(seed);

  it("returns distinct categories, brands and genders", async () => {
    const res = await request(app).get("/api/v1/products/filters");
    expect(res.status).toBe(200);
    expect(res.body.categories).toEqual(["running", "sports"]);
    expect(res.body.brands).toEqual(["Adidas", "Bata", "Nike"]);
    expect(res.body.genders.map((g) => g.id)).toContain("male");
  });
});

describe("brand listings collapse case variants", () => {
  beforeEach(async () => {
    await seed();
    await Product.create(makeProduct({ brand: "NIKE", article: "AM90", inStock: false }));
  });

  it("GET /products/filters lists each brand once", async () => {
    const res = await request(app).get("/api/v1/products/filters");
    expect(res.body.brands.map((b) => b.toLowerCase())).toEqual(["adidas", "bata", "nike"]);
  });

  it("GET /products/brand-showcase groups brands with counts and an image", async () => {
    const res = await request(app).get("/api/v1/products/brand-showcase");
    expect(res.status).toBe(200);
    const nike = res.body.brands.find((b) => b.brand.toLowerCase() === "nike");
    expect(nike).toMatchObject({ count: 2, inStock: 1 });
    expect(res.body.brands[0].brand.toLowerCase()).toBe("nike"); // most products first
    expect(res.body.brands).toHaveLength(3);
  });

  it("brand filter matches every case variant", async () => {
    const res = await request(app).get("/api/v1/products?brand=Nike");
    expect(res.body.totalProducts).toBe(2);
  });
});

describe("GET /products/export", () => {
  beforeEach(seed);

  it("rejects anonymous users", async () => {
    const res = await request(app).get("/api/v1/products/export");
    expect(res.status).toBe(401);
  });

  it("returns an xlsx of the filtered list with a stock breakdown", async () => {
    const token = await adminToken();
    const res = await request(app)
      .get("/api/v1/products/export?category=sports")
      .set("Authorization", `Bearer ${token}`)
      .buffer(true)
      .parse((r, cb) => {
        const chunks = [];
        r.on("data", (c) => chunks.push(c));
        r.on("end", () => cb(null, Buffer.concat(chunks)));
      });

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/spreadsheetml/);

    const wb = xlsx.read(res.body, { type: "buffer" });
    expect(wb.SheetNames).toEqual(["Products", "Stock"]);

    const products = xlsx.utils.sheet_to_json(wb.Sheets.Products);
    expect(products.map((r) => r.Article).sort()).toEqual(["AF1", "SCHOOL01"]);
    expect(products.find((r) => r.Article === "AF1")["Total Qty"]).toBe(50);

    const stock = xlsx.utils.sheet_to_json(wb.Sheets.Stock);
    const af1 = stock.filter((r) => r.Article === "AF1");
    expect(af1).toEqual([
      expect.objectContaining({ Colour: "RED", Size: "7", Qty: 30 }),
      expect.objectContaining({ Colour: "BLUE", Qty: 20 }),
    ]);
  });
});
