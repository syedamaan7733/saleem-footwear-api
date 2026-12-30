const request = require("supertest");
const fs = require("fs");
const path = require("path");
const xlsx = require("xlsx");
const app = require("../app");
const Product = require("../models/Product");
const StockImportRun = require("../models/StockImportRun");

const url = (p) => `/api/v1/stock-import/${p}`;
const WALKAROO = path.join(__dirname, "fixtures/closing-stock.xls");
const PARAGON = path.join(__dirname, "fixtures/closing-stock-paragon.xls");
const HEADING = "PARAGON POLYMERS";

let token;
beforeEach(async () => {
  const user = { phone: "9000000001", pin: "111111" };
  await request(app).post("/api/v1/auth/register").send({ name: "Admin User", ...user });
  const res = await request(app).post("/api/v1/auth/login").send({ identifier: user.phone, pin: user.pin });
  token = res.body.token;
});

const auth = (req) => req.set("Authorization", `Bearer ${token}`);
const upload = (route, file, settings) => {
  const req = auth(request(app).post(url(route)));
  if (settings !== undefined) {
    req.field("settings", typeof settings === "string" ? settings : JSON.stringify(settings));
  }
  return Buffer.isBuffer(file) ? req.attach("file", file, "stock.xlsx") : req.attach("file", file);
};
const put = (route, body) => auth(request(app).put(url(route))).send(body);
const book = (aoa) => {
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet(aoa), "Stock");
  return xlsx.write(wb, { type: "buffer", bookType: "xlsx" });
};
const product = (o = {}) => Product.create({
  brand: "PARAGON", article: "3330", price: 1, itemSet: [{ size: "6x10", lengths: 6 }],
  colors: { BLUE: ["a.jpg"], RED: ["b.jpg"] }, ...o,
});

it.each([["post", "inspect"], ["put", "profiles"], ["put", "choices"]])(
  "%s /%s rejects a request with no token", async (method, route) => {
    const res = await request(app)[method](url(route));
    expect([401, 403]).toContain(res.status);
  });

describe("inspect", () => {
  it("suggests the brand and number-only articles for a Paragon file", async () => {
    await product();
    await product({ brand: "PARAGON ", article: "9085" });
    const { status, body } = await upload("inspect", PARAGON);
    expect(status).toBe(200);
    expect(body.headings).toEqual([HEADING]);
    expect(body.settings.headings[HEADING]).toEqual({ brands: ["PARAGON"], articleMode: "number" });
    expect(body.settings).toMatchObject({ headerRow: 7, columns: { article: 1, color: 1, size: 1, qty: 2 } });
    expect(body).toMatchObject({ readCount: 447, rowCount: 447, shopBrands: ["PARAGON"], sheets: ["MARG ERP 9+ Excel Report"] });
    expect(body.matchedRows).toBeGreaterThan(0);
    expect(body.sample).toHaveLength(10);
  });

  it("suggests name and number for a Walkaroo file", async () => {
    await product({ brand: "WalkaroO", article: "W5687" });
    const { body } = await upload("inspect", WALKAROO);
    expect(body.settings.headings.WALKAROO).toEqual({ brands: ["WALKAROO"], articleMode: "name-number" });
  });

  it("guesses custom columns and shows failed rows first", async () => {
    await product();
    const file = book([["Item", "Shade", "Size Run", "Pairs"], ["BLOT 3330", "BLUE", "6/10", 5], ["BLOT 3330", "RED", "", 5]]);
    const { body } = await upload("inspect", file);
    expect(body.settings.columns).toEqual({ article: 0, color: 1, size: 2, qty: 3 });
    expect(body.headings).toEqual([""]);
    expect(body).toMatchObject({ readCount: 1, rowCount: 2 });
    expect(body.sample[0].error).toMatch(/no size/i);
  });

  it("still answers when no column can be guessed", async () => {
    const { status, body } = await upload("inspect", book([["foo", "bar"], ["x", 1]]));
    expect(status).toBe(200);
    expect(body.settings.columns.article).toBeNull();
    expect(body.headers).toEqual(["foo", "bar"]);
  });

  it("follows a header row the admin picks", async () => {
    const file = book([["Item", "Qty"], ["Code", "Tone", "Run", "Count"], ["3330", "RED", "6x10", 5]]);
    const { body } = await upload("inspect", file, { sheet: "Stock", headerRow: 1 });
    expect(body.headers).toEqual(["Code", "Tone", "Run", "Count"]);
  });
});

describe("settings are checked", () => {
  const good = {
    sheet: "MARG ERP 9+ Excel Report", headerRow: 7,
    columns: { article: 1, color: 1, size: 1, qty: 2 },
    headings: { [HEADING]: { brands: ["PARAGON"], articleMode: "number" } },
  };
  beforeEach(() => product());

  it("accepts good settings", async () =>
    expect((await upload("preview", PARAGON, good)).status).toBe(200));

  it.each([
    ["a column outside the sheet", { ...good, columns: { ...good.columns, qty: 99 } }],
    ["a missing column", { ...good, columns: { article: 1, color: 1, size: 1 } }],
    ["an unknown sheet", { ...good, sheet: "Nope" }],
    ["a header row outside the sheet", { ...good, headerRow: 5000 }],
    ["an unknown brand", { ...good, headings: { [HEADING]: { brands: ["NIKE"], articleMode: "number" } } }],
    ["an unknown article mode", { ...good, headings: { [HEADING]: { brands: ["PARAGON"], articleMode: "x" } } }],
    ["broken JSON", "{oops"],
    ["a non-object", "[]"],
  ])("rejects %s with 400", async (_, settings) =>
    expect((await upload("preview", PARAGON, settings)).status).toBe(400));

  it("records the settings used on the run", async () => {
    const res = await upload("apply", PARAGON, good);
    expect(res.status).toBe(201);
    const run = await StockImportRun.findById(res.body.runId).lean();
    expect(run.settings.headings).toEqual([{ heading: HEADING, brands: ["PARAGON"], articleMode: "number" }]);
  });
});

it("reads a Paragon file with no settings at all", async () => {
  await product();
  const { body } = await upload("preview", PARAGON);
  expect(body.counts.rows).toBe(447);
  expect(body.changes.find((c) => c.color === "RED").after.qty).toBe(52);
});

it("never lets one brand's file touch another brand's product", async () => {
  const other = await product({ brand: "AJANTA" });
  await product({ article: "9999" });
  await upload("apply", PARAGON);
  const after = await Product.findById(other._id);
  expect(after.colorsStock.every((c) => c.qty === 0 && c.inStock)).toBe(true);
});

describe("remembered layouts", () => {
  const headers = ["Code", "Tone", "Run", "Count"];
  const file = (head = headers) => book([["My shop"], head, ["BLOT 3330", "RED", "6/10", 5]]);
  const settings = {
    sheet: "Stock", headerRow: 1, columns: { article: 0, color: 1, size: 2, qty: 3 },
    headings: { "": { brands: ["PARAGON"], articleMode: "number" } },
  };
  beforeEach(async () => {
    await product();
    expect((await put("profiles", { settings, headers })).status).toBe(200);
  });

  it("are reused, by header text rather than position", async () => {
    const moved = book([["Count", "Code", "Tone", "Run"], [5, "BLOT 3330", "RED", "6/10"]]);
    const { body } = await upload("inspect", moved);
    expect(body.settings).toMatchObject({
      headerRow: 0, columns: { article: 1, color: 2, size: 3, qty: 0 }, headings: settings.headings,
    });
    expect((await upload("preview", moved)).body.changes[0].after.qty).toBe(5);
  });

  it("are ignored when their headers are missing", async () => {
    const { body } = await upload("inspect", file(["Item", "Shade", "Size", "Qty"]));
    expect(body.settings.columns).toEqual({ article: 0, color: 1, size: 2, qty: 3 });
    expect(body.settings.headings[""].brands).toEqual([]);
  });

  it("keep a heading marked as not in the shop", async () => {
    await put("profiles", {
      headers: ["S.No.", "Description", "Total Stock", "Unit"],
      settings: { columns: { article: 1, color: 1, size: 1, qty: 2 },
        headings: { [HEADING]: { brands: [], articleMode: "number" } } },
    });
    const { body } = await upload("inspect", PARAGON);
    expect(body.settings.headings[HEADING].brands).toEqual([]);
    expect(body.notSold).toEqual([HEADING]);
    expect((await upload("preview", PARAGON)).body.changes).toEqual([]);
  });

  it("keep brand and article mode for a known heading", async () => {
    await put("profiles", {
      headers: ["S.No.", "Description", "Total Stock", "Unit"],
      settings: { columns: { article: 1, color: 1, size: 1, qty: 2 },
        headings: { [HEADING]: { brands: ["PARAGON"], articleMode: "name-number" } } },
    });
    const { body } = await upload("inspect", PARAGON);
    expect(body.settings.headings[HEADING].articleMode).toBe("name-number");
  });
});

describe("remembered choices", () => {
  const color = { kind: "color", brand: "PARAGON ", code: "BLU", value: "BLUE" };

  it("match a colour until undone", async () => {
    await product();
    expect((await put("choices", { choices: [color] })).status).toBe(200);
    const { body } = await upload("preview", PARAGON);
    expect(body.changes.find((c) => c.color === "BLUE").after.qty).toBe(26);
    expect(body.remembered).toEqual([{ kind: "color", brand: "PARAGON", code: "BLU", value: "BLUE" }]);

    await put("choices", { choices: [{ ...color, value: null }] });
    const after = (await upload("preview", PARAGON)).body;
    expect(after.changes.some((c) => c.color === "BLUE")).toBe(false);
    expect(after.remembered).toEqual([]);
  });

  it("confirm a close size", async () => {
    const p = await product({ article: "17009", colors: { TQN: ["a.jpg"] } });
    const before = (await upload("preview", PARAGON)).body;
    expect(before.closeSizes).toHaveLength(1);
    expect(before.changes).toEqual([]);
    await put("choices", { choices: [{ kind: "closeSize", productId: String(p._id), size: "6X9", value: true }] });
    const after = (await upload("preview", PARAGON)).body;
    expect(after.changes[0].after.qty).toBe(4);
    expect(after.remembered).toEqual([
      { kind: "closeSize", productId: String(p._id), size: "6X9", article: "17009", value: true },
    ]);
  });

  it("answer a shared number", async () => {
    const p = await product({ article: "1225", colors: { BLK: ["a.jpg"], BRN: ["b.jpg"] } });
    const { sharedNumbers, changes } = (await upload("preview", PARAGON)).body;
    expect(changes).toEqual([]);
    const { brand, number, names } = sharedNumbers[0];
    await put("choices", { choices: names.flatMap((group) => group.names.map((name) => ({
      kind: "name", brand, name, number, value: name === "BLK EVA" ? [String(p._id)] : [],
    }))) });
    const after = (await upload("preview", PARAGON)).body;
    expect(after.changes.find((c) => c.color === "BLK").after.qty).toBe(65);
  });

  it.each([
    ["not a list", { choices: "x" }],
    ["an unknown kind", { choices: [{ kind: "x", value: "y" }] }],
    ["an object where text belongs", { choices: [{ ...color, code: { $gt: "" } }] }],
    ["a bad product id", { choices: [{ kind: "closeSize", productId: "x", size: "6X9", value: true }] }],
  ])("reject %s", async (_, body) => expect((await put("choices", body)).status).toBe(400));
});
