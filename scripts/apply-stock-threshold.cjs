// One-off backfill: re-derive every imported colour's inStock flag from its
// stored qty using the customer threshold (<= 6 pairs = out of stock), so the
// catalog follows the rule without waiting for the next closing-stock import.
//
// Only colours that already carry a numeric qty (i.e. came from a stock
// import) are touched; manually-managed colours without a qty are left alone.
//
// Dry run by default. To write:  APPLY=1 npm run stock:threshold
require("dotenv").config();
const mongoose = require("mongoose");
const connectDB = require("../db/connect");
const Product = require("../models/Product");
const { isCustomerInStock, CUSTOMER_MIN_STOCK } = require("../utils/stockThreshold");

async function run() {
  const apply = process.env.APPLY === "1";
  await connectDB(process.env.MONGO_URI);

  const products = await Product.find({ "colorsStock.qty": { $type: "number" } })
    .select("article colorsStock inStock")
    .lean();

  const ops = [];
  let coloursFlipped = 0;
  for (const p of products) {
    let changed = false;
    const colorsStock = (p.colorsStock || []).map((c) => {
      if (typeof c.qty !== "number") return c;
      const inStock = isCustomerInStock(c.qty);
      const sizes = (c.sizes || []).map((s) =>
        typeof s.qty === "number" ? { ...s, inStock: isCustomerInStock(s.qty) } : s
      );
      if (inStock !== c.inStock) {
        changed = true;
        coloursFlipped += 1;
      }
      if (sizes.some((s, i) => s.inStock !== (c.sizes || [])[i]?.inStock)) changed = true;
      return { ...c, inStock, sizes };
    });
    const inStock = colorsStock.length ? colorsStock.some((c) => c.inStock !== false) : p.inStock;
    if (inStock !== p.inStock) changed = true;
    if (changed) {
      ops.push({ updateOne: { filter: { _id: p._id }, update: { $set: { colorsStock, inStock } } } });
    }
  }

  console.log(
    `Threshold: <= ${CUSTOMER_MIN_STOCK} pairs is out of stock. ` +
      `${products.length} imported products scanned, ${ops.length} to update, ${coloursFlipped} colour flags change.`
  );
  if (apply && ops.length) {
    const res = await Product.bulkWrite(ops);
    console.log(`Updated ${res.modifiedCount} products.`);
  } else if (!apply) {
    console.log("Dry run — nothing written. Re-run with APPLY=1 to save.");
  }
  await mongoose.disconnect();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
