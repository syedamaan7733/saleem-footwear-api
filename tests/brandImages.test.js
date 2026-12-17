const request = require("supertest");
const app = require("../app");
const Product = require("../models/Product");

async function makeAdmin() {
  await request(app)
    .post("/api/v1/auth/register")
    .send({ name: "Admin User", phone: "9000000001", pin: "111111" });
  const res = await request(app)
    .post("/api/v1/auth/login")
    .send({ identifier: "9000000001", pin: "111111" });
  return res.body.token;
}

describe("brand images", () => {
  it("overrides the brand showcase image, case-insensitively, and can be reset", async () => {
    const token = await makeAdmin();
    await Product.create({
      brand: "WalkaroO",
      article: "1",
      price: 1,
      itemSet: [{ size: "6x10", lengths: 6 }],
      colors: { BLK: ["p.jpg"] },
      images: ["p.jpg"],
    });

    await request(app)
      .put("/api/v1/brand-images/walkaroo")
      .send({ imageUrl: "https://x/brand.jpg" })
      .expect(401);

    await request(app)
      .put("/api/v1/brand-images/WALKAROO")
      .set("Authorization", `Bearer ${token}`)
      .send({ imageUrl: "https://x/brand.jpg" })
      .expect(200);

    let res = await request(app).get("/api/v1/products/brand-showcase").expect(200);
    expect(res.body.brands[0]).toMatchObject({
      brand: "WalkaroO",
      image: "https://x/brand.jpg",
      productImage: "p.jpg",
      hasCustomImage: true,
    });

    await request(app)
      .delete("/api/v1/brand-images/walkaroo")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    res = await request(app).get("/api/v1/products/brand-showcase").expect(200);
    expect(res.body.brands[0]).toMatchObject({ image: "p.jpg", hasCustomImage: false });
  });
});
