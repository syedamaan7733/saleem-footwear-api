const mongoose = require("mongoose");

/**
 * Admin-chosen image for a brand. Keyed by the brand's lower-cased, trimmed
 * name so it matches the case-insensitive grouping used by the brand showcase.
 */
const brandImageSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, index: true },
    brand: { type: String, required: true, trim: true },
    imageUrl: { type: String, required: true, trim: true },
  },
  { timestamps: true }
);

brandImageSchema.statics.keyFor = (brand) => String(brand ?? "").trim().toLowerCase();

module.exports = mongoose.model("BrandImage", brandImageSchema);
