const { buildGenderFilter } = require("./normalizeGender");

/**
 * Total pairs across every colour of a product, as a Mongo aggregation
 * expression. `$sum` over an array ignores missing / non-numeric entries, so
 * products that were never stock-imported count as 0.
 */
const TOTAL_QTY_EXPR = { $sum: "$colorsStock.qty" };

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** "a,b" | ["a","b"] -> ["a","b"] (trimmed, empties dropped). */
function toList(value) {
  if (value == null) return [];
  const parts = Array.isArray(value) ? value : String(value).split(",");
  return parts.map((p) => String(p).trim()).filter(Boolean);
}

function toNumber(value) {
  if (value === undefined || value === null || String(value).trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Resolve the stock-status filter. Accepts the shareable `stock=in|out` param
 * and the legacy `inStock=true|false|1|0` param.
 * @returns {boolean | null}
 */
function resolveStockStatus({ stock, inStock }) {
  const s = typeof stock === "string" ? stock.trim().toLowerCase() : "";
  if (s === "in" || s === "instock" || s === "in-stock") return true;
  if (s === "out" || s === "outofstock" || s === "out-of-stock") return false;
  if (inStock === "true" || inStock === "1") return true;
  if (inStock === "false" || inStock === "0") return false;
  return null;
}

/**
 * Turn product-list query params into a Mongo filter.
 *
 * Public params: category, gender, brand, material, stock (in|out), search,
 * minPrice, maxPrice. Admin-only params (ignored for everyone else, since
 * quantities are internal): minQty, maxQty.
 *
 * @param {Record<string, any>} query  req.query
 * @param {{ isAdmin?: boolean }} [opts]
 */
function buildProductFilter(query = {}, { isAdmin = false } = {}) {
  const and = [];

  const categories = toList(query.category);
  if (categories.length === 1) and.push({ category: categories[0] });
  else if (categories.length > 1) and.push({ category: { $in: categories } });

  if (query.gender) {
    const genderFilter = buildGenderFilter(query.gender);
    // Unknown gender values fall back to an exact match so they still filter.
    and.push(genderFilter || { gender: query.gender });
  }

  const brands = toList(query.brand);
  if (brands.length) {
    and.push({
      brand: { $in: brands.map((b) => new RegExp(`^${escapeRegex(b)}$`, "i")) },
    });
  }

  const materials = toList(query.material);
  if (materials.length === 1) and.push({ material: materials[0] });
  else if (materials.length > 1) and.push({ material: { $in: materials } });

  const stockStatus = resolveStockStatus(query);
  if (stockStatus !== null) and.push({ inStock: stockStatus });

  const term = typeof query.search === "string" ? query.search.trim() : "";
  if (term) {
    const rx = new RegExp(escapeRegex(term), "i");
    and.push({ $or: [{ article: rx }, { brand: rx }, { category: rx }] });
  }

  const minPrice = toNumber(query.minPrice);
  const maxPrice = toNumber(query.maxPrice);
  if (minPrice !== null || maxPrice !== null) {
    const price = {};
    if (minPrice !== null) price.$gte = minPrice;
    if (maxPrice !== null) price.$lte = maxPrice;
    and.push({ price });
  }

  if (isAdmin) {
    const minQty = toNumber(query.minQty);
    const maxQty = toNumber(query.maxQty);
    if (minQty !== null) and.push({ $expr: { $gte: [TOTAL_QTY_EXPR, minQty] } });
    if (maxQty !== null) and.push({ $expr: { $lte: [TOTAL_QTY_EXPR, maxQty] } });
  }

  if (and.length === 0) return {};
  if (and.length === 1) return and[0];
  return { $and: and };
}

/** Sum of colour quantities for a product document / plain object. */
function totalQtyOf(product) {
  const stock = product?.colorsStock || [];
  return stock.reduce((acc, c) => acc + (Number(c?.qty) || 0), 0);
}

module.exports = { buildProductFilter, totalQtyOf, TOTAL_QTY_EXPR, toList };
