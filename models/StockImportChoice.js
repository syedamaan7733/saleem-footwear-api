const mongoose = require("mongoose");

/** One answer an admin gave during an import, reused by later imports. */
const stockImportChoiceSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ["color", "closeSize", "name"], required: true },
    key: { type: String, required: true },
    // The named parts the key was built from, for showing and undoing it.
    parts: { type: mongoose.Schema.Types.Mixed, required: true },
    value: { type: mongoose.Schema.Types.Mixed, required: true },
  },
  { timestamps: true }
);

stockImportChoiceSchema.index({ kind: 1, key: 1 }, { unique: true });

module.exports = mongoose.model("StockImportChoice", stockImportChoiceSchema);
