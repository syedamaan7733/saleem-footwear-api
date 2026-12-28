const normalizeText = (value) => String(value ?? "").trim().toUpperCase().replace(/\s+/g, " ");

/** Key for a remembered brand-level choice, e.g. "PARAGON|BLU". */
const choiceKey = (...parts) => parts.map(normalizeText).join("|");

/** Key for a confirmed close size. Product ids are case-sensitive, so not normalised. */
const closeSizeKey = (productId, size) => `${productId}|${size}`;

module.exports = { normalizeText, choiceKey, closeSizeKey };
