const mongoose = require("mongoose");

/**
 * Schema for a single stock value snapshot (before/after a change)
 */
const stockSnapshotSchema = new mongoose.Schema({
  inStock: {
    type: Boolean,
  },
  qty: {
    type: Number,
  },
  sizes: {
    type: [
      {
        size: { type: String },
        qty: { type: Number },
        inStock: { type: Boolean },
        _id: false,
      },
    ],
  },
  _id: false,
});

/**
 * Schema for a single per-colour change applied during an import run
 */
const stockChangeSchema = new mongoose.Schema({
  productId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Product",
  },
  article: {
    type: String,
  },
  color: {
    type: String,
  },
  before: stockSnapshotSchema,
  after: stockSnapshotSchema,
  reason: {
    type: String,
    enum: ["row", "sweep", "wrong-size"],
  },
  _id: false,
});

/**
 * StockImportRun Schema
 * Records a single closing-stock import run from the MARG ERP spreadsheet
 */
const stockImportRunSchema = new mongoose.Schema({
  fileName: {
    type: String,
  },
  reportDate: {
    type: Date,
  },
  appliedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
  },
  appliedAt: {
    type: Date,
    default: Date.now,
  },
  // Persisted "pending" before the catalog write runs, flipped to "applied"
  // only once it completes, so a crash mid-write still leaves an audit
  // record of what the run intended rather than none at all.
  status: {
    type: String,
    enum: ["pending", "applied", "failed"],
    default: "pending",
  },
  error: {
    type: String,
  },
  // Sheet, columns and brands this run was read with.
  settings: {
    type: mongoose.Schema.Types.Mixed,
  },
  counts: {
    rows: Number,
    matched: Number,
    unmatchedArticles: Number,
    unresolvedColors: Number,
    blockedRows: Number,
    closeSizes: Number,
    sizeNotInShop: Number,
    sharedNumbers: Number,
    swept: Number,
    wrongSize: Number,
  },
  changes: {
    type: [stockChangeSchema],
  },
  warnings: {
    type: [String],
  },
});

module.exports = mongoose.model("StockImportRun", stockImportRunSchema);
