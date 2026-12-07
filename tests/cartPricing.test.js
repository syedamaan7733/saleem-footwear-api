const request = require("supertest");
const app = require("../app");
const Product = require("../models/Product");
const Cart = require("../models/Cart");
const { linePrice, PAIRS_PER_SET } = require("../utils/pricing");

const auth = "/api/v1/auth";

async function dealerToken() {
  await request(app).post(`${auth}/register`).send({ name: "Dealer", phone: "9000000009", pin: "123456" });
  const res = await request(app).post(`${auth}/login`).send({ identifier: "9000000009", pin: "123456" });
  return res.body.token;
}

async function makeProduct(price = 150) {
  return Product.create({
    brand: "Ajanta",
    article: "PORI33",
    category: "hawai",
    price,
    itemSet: [{ size: "6X10", lengths: 0 }],
    colors: { BLUE: ["a.jpg"] },
  });
}

describe("linePrice", () => {
  it("charges per pair x 6 pairs per set", () => {
    expect(PAIRS_PER_SET).toBe(6);
    expect(linePrice(150, 1)).toBe(900);
    expect(linePrice(150, 3)).toBe(2700);
    expect(linePrice(229.75, 2)).toBe(2757);
  });
});

describe("cart pricing (1 set = 6 pairs)", () => {
  it("prices a new line as price x 6 x sets", async () => {
    const token = await dealerToken();
    const product = await makeProduct(150);
    const res = await request(app)
      .post("/api/v1/cart/add-to-cart")
      .set("Authorization", `Bearer ${token}`)
      .send({ productId: String(product._id), quantity: 2, itemSet: [{ size: "6X10", lengths: 0 }], color: "BLUE" });

    expect(res.status).toBe(201);
    expect(res.body.data.items[0].price).toBe(1800);
    expect(res.body.data.totalPrice).toBe(1800);
    expect(res.body.data.totalItems).toBe(2);
  });

  it("re-prices on quantity update", async () => {
    const token = await dealerToken();
    const product = await makeProduct(100);
    const add = await request(app)
      .post("/api/v1/cart/add-to-cart")
      .set("Authorization", `Bearer ${token}`)
      .send({ productId: String(product._id), quantity: 1, itemSet: [{ size: "6X10", lengths: 0 }], color: "BLUE" });
    const itemId = add.body.data.items[0]._id;

    const res = await request(app)
      .patch(`/api/v1/cart/${itemId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ quantity: 4 });

    expect(res.status).toBe(200);
    expect(res.body.data.items[0].price).toBe(2400);
    expect(res.body.data.totalPrice).toBe(2400);
  });

  it("heals carts stored under the old per-unit pricing when fetched", async () => {
    const token = await dealerToken();
    const product = await makeProduct(150);
    await request(app)
      .post("/api/v1/cart/add-to-cart")
      .set("Authorization", `Bearer ${token}`)
      .send({ productId: String(product._id), quantity: 2, itemSet: [{ size: "6X10", lengths: 0 }], color: "BLUE" });

    // Simulate a cart saved before the change (price x quantity only).
    const cart = await Cart.findOne({});
    cart.items[0].price = 300;
    cart.totalPrice = 300;
    await cart.save();

    const res = await request(app).get("/api/v1/cart").set("Authorization", `Bearer ${token}`);
    expect(res.body.data.items[0].price).toBe(1800);
    expect(res.body.data.totalPrice).toBe(1800);
    expect((await Cart.findOne({})).totalPrice).toBe(1800);
  });
});
