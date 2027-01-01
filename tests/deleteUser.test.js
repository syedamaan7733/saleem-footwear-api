const request = require("supertest");
const app = require("../app");
const User = require("../models/User");
const Order = require("../models/Order");
const Cart = require("../models/Cart");

const base = "/api/v1/auth";

// The first registered user becomes admin.
async function makeAdmin() {
  await request(app)
    .post(`${base}/register`)
    .send({ name: "Admin User", phone: "9000000001", pin: "111111" });
  const res = await request(app)
    .post(`${base}/login`)
    .send({ identifier: "9000000001", pin: "111111" });
  return res.body.token;
}

async function makeDealer(phone = "9000000002") {
  await request(app)
    .post(`${base}/register`)
    .send({ name: "Dealer User", phone, pin: "222222" });
  return User.findOne({ phone });
}

async function loginDealer(phone) {
  const res = await request(app)
    .post(`${base}/login`)
    .send({ identifier: phone, pin: "222222" });
  return res.body.token;
}

describe("DELETE /users/:id", () => {
  it("admin deletes a dealer, their cart goes, orders stay with a snapshot", async () => {
    const adminToken = await makeAdmin();
    const dealer = await makeDealer();
    await Order.collection.insertOne({
      userId: dealer._id,
      items: [],
      totalPrice: 500,
      totalItems: 1,
      status: "accepted",
      createdAt: new Date(),
    });
    await Cart.collection.insertOne({
      userId: dealer._id,
      items: [],
      totalPrice: 0,
      totalItems: 0,
    });

    const res = await request(app)
      .delete(`/api/v1/users/${dealer._id}`)
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(await User.findById(dealer._id)).toBeNull();
    expect(await Cart.findOne({ userId: dealer._id })).toBeNull();

    const order = await Order.findOne({ userId: dealer._id });
    expect(order).not.toBeNull();
    expect(order.customerSnapshot.name).toBe("Dealer User");
    expect(order.customerSnapshot.phone).toBe("9000000002");
  });

  it("deleted dealer no longer appears in the admin customer list", async () => {
    const adminToken = await makeAdmin();
    const dealer = await makeDealer();

    await request(app)
      .delete(`/api/v1/users/${dealer._id}`)
      .set("Authorization", `Bearer ${adminToken}`);

    const list = await request(app)
      .get("/api/v1/users")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(list.body.users).toHaveLength(0);
  });

  it("deleted dealer can no longer log in", async () => {
    const adminToken = await makeAdmin();
    const dealer = await makeDealer();

    await request(app)
      .delete(`/api/v1/users/${dealer._id}`)
      .set("Authorization", `Bearer ${adminToken}`);

    const login = await request(app)
      .post(`${base}/login`)
      .send({ identifier: "9000000002", pin: "222222" });
    expect(login.status).toBe(401);
  });

  it("kills the deleted dealer's live session instead of letting it keep working", async () => {
    const adminToken = await makeAdmin();
    const dealer = await makeDealer();
    // The dealer is already signed in on their phone when the admin deletes
    // them, so this token was issued while the account was still valid.
    const dealerToken = await loginDealer("9000000002");

    expect(
      (
        await request(app)
          .get("/api/v1/users/me")
          .set("Authorization", `Bearer ${dealerToken}`)
      ).status
    ).toBe(200);

    await request(app)
      .delete(`/api/v1/users/${dealer._id}`)
      .set("Authorization", `Bearer ${adminToken}`);

    const me = await request(app)
      .get("/api/v1/users/me")
      .set("Authorization", `Bearer ${dealerToken}`);
    expect(me.status).toBe(401);

    const addToCart = await request(app)
      .post("/api/v1/cart/add-to-cart")
      .set("Authorization", `Bearer ${dealerToken}`)
      .send({ productId: "64b7f0c2f1a2b3c4d5e6f7a8", quantity: 1 });
    expect(addToCart.status).toBe(401);
  });

  it("a dealer cannot delete another dealer", async () => {
    await makeAdmin(); // consumes the first-admin slot
    const victim = await makeDealer("9000000003");
    await makeDealer("9000000004");
    const dealerToken = await loginDealer("9000000004");

    const res = await request(app)
      .delete(`/api/v1/users/${victim._id}`)
      .set("Authorization", `Bearer ${dealerToken}`);

    expect(res.status).toBe(403);
    expect(await User.findById(victim._id)).not.toBeNull();
  });

  it("rejects an unauthenticated delete", async () => {
    await makeAdmin();
    const dealer = await makeDealer();

    const res = await request(app).delete(`/api/v1/users/${dealer._id}`);

    expect(res.status).toBe(401);
    expect(await User.findById(dealer._id)).not.toBeNull();
  });

  it("admin cannot delete another admin", async () => {
    const adminToken = await makeAdmin();
    const other = await makeDealer("9000000005");
    await User.updateOne({ _id: other._id }, { $set: { role: "admin" } });

    const res = await request(app)
      .delete(`/api/v1/users/${other._id}`)
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(400);
    expect(await User.findById(other._id)).not.toBeNull();
  });

  it("admin cannot delete their own account", async () => {
    const adminToken = await makeAdmin();
    const admin = await User.findOne({ phone: "9000000001" });

    const res = await request(app)
      .delete(`/api/v1/users/${admin._id}`)
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(400);
    expect(await User.findById(admin._id)).not.toBeNull();
  });

  it("404s on an unknown id", async () => {
    const adminToken = await makeAdmin();

    const res = await request(app)
      .delete("/api/v1/users/64b7f0c2f1a2b3c4d5e6f7a8")
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(404);
  });
});
