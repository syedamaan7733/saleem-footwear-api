const mongoose = require("mongoose");

/**
 * How files with a given heading (e.g. "PARAGON POLYMERS") are read.
 * Columns are kept by header text, so they survive columns being moved.
 */
const stockImportProfileSchema = new mongoose.Schema(
  {
    // Normalised heading; "" for files that have none.
    headingKey: { type: String, default: "", unique: true },
    brands: { type: [String], default: [] },
    articleMode: { type: String, enum: ["number", "name-number"], required: true },
    columnHeaders: {
      article: String,
      color: String,
      size: String,
      qty: String,
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model("StockImportProfile", stockImportProfileSchema);
