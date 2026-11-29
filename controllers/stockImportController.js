const { StatusCodes } = require("http-status-codes");
const CustomError = require("../errors");
const Product = require("../models/Product");
const StockImportRun = require("../models/StockImportRun");
const parseClosingStock = require("../utils/closingStock/parseClosingStock");
const matchRows = require("../utils/closingStock/matchRows");

/**
 * Merges a matched entry's row-level size breakdown (one entry per source
 * row, so the same size can repeat) into one entry per size, summing qty.
 */
function mergeSizes(sizes) {
  const bySize = new Map();
  for (const { size, qty } of sizes) {
    bySize.set(size, (bySize.get(size) || 0) + (Number(qty) || 0));
  }
  return [...bySize.entries()].map(([size, qty]) => ({
    size,
    qty,
    inStock: qty > 0,
  }));
}

/** The product's existing stock for one colour, or a zeroed-out default when it has none yet. */
function currentStock(product, color) {
  const existing = (product?.colorsStock || []).find((c) => c.color === color);
  if (!existing) return { qty: 0, inStock: false, sizes: [] };
  return {
    qty: existing.qty ?? 0,
    inStock: existing.inStock ?? false,
    sizes: existing.sizes || [],
  };
}

/**
 * POST /api/v1/stock-import/preview
 *
 * Parses an uploaded MARG closing-stock workbook, matches its rows against
 * the catalog, and reports exactly what an apply step would change. Writes
 * nothing to the database.
 */
const previewStockImport = async (req, res) => {
  if (!req.file) {
    throw new CustomError.BadRequestError(
      "Please upload the closing-stock file as 'file'."
    );
  }

  let parsed;
  try {
    parsed = parseClosingStock(req.file.buffer);
  } catch (error) {
    // parseClosingStock throws a plain Error (message matches /closing stock/i)
    // when the workbook doesn't look like a closing-stock report at all.
    if (/closing stock/i.test(error.message)) {
      throw new CustomError.BadRequestError(error.message);
    }
    throw error;
  }

  const { reportDate, brandGroups, rows, warnings: parseWarnings } = parsed;

  const products = await Product.find({})
    .select("article brand colors colorsStock itemSet")
    .lean();

  const matchInput = products.map((product) => ({
    _id: product._id,
    article: product.article,
    brand: product.brand,
    itemSet: product.itemSet,
    colors: product.colors || {},
  }));

  const {
    matched,
    unmatchedArticles,
    unresolvedColors,
    sweepable,
    warnings: matchWarnings,
  } = matchRows(rows, matchInput);

  const productsById = new Map(products.map((p) => [String(p._id), p]));

  const changes = matched.map((entry) => {
    const product = productsById.get(entry.productId);
    return {
      productId: entry.productId,
      article: entry.article,
      color: entry.colorKey,
      rows: entry.rows,
      before: currentStock(product, entry.colorKey),
      after: {
        qty: entry.qty,
        inStock: entry.qty > 0,
        sizes: mergeSizes(entry.sizes),
      },
    };
  });

  // Colours the file did mention, so the sweep below doesn't re-list them.
  const matchedKeys = new Set(
    matched.map((entry) => `${entry.productId}\u0000${entry.colorKey}`)
  );

  // Colours that would go out of stock: every colour on a "sweepable" product
  // (one whose every row for its article resolved cleanly) that this file
  // didn't mention at all.
  const sweep = [];
  for (const productId of sweepable) {
    const product = productsById.get(productId);
    if (!product) continue;
    // Same source apply uses to rebuild colorsStock (Object.keys(colors)),
    // so preview can never show a sweep candidate apply wouldn't also see.
    for (const color of Object.keys(product.colors || {})) {
      const key = `${productId}\u0000${color}`;
      if (matchedKeys.has(key)) continue;
      sweep.push({
        productId,
        article: product.article,
        color,
        before: currentStock(product, color),
        after: { qty: 0, inStock: false, sizes: [] },
      });
    }
  }

  const unparseableRows = parseWarnings.filter(
    (warning) => warning.type === "unparseable-row"
  );
  const warnings = [...parseWarnings, ...matchWarnings];

  res.status(StatusCodes.OK).json({
    reportDate,
    brandGroups,
    counts: {
      rows: rows.length,
      matched: matched.length,
      unmatchedArticles: unmatchedArticles.length,
      unresolvedColors: unresolvedColors.length,
      sweep: sweep.length,
      // Surfaced separately: a later apply step refuses to run the
      // out-of-stock sweep when this is non-zero.
      unparseableRows: unparseableRows.length,
    },
    changes,
    unmatchedArticles,
    unresolvedColors,
    sweep,
    warnings,
  });
};

/**
 * POST /api/v1/stock-import/apply
 *
 * Re-parses and re-matches the uploaded MARG closing-stock workbook (never
 * trusting a client-supplied diff), writes the resulting per-colour stock
 * onto the catalog, and persists a StockImportRun recording what changed.
 *
 * Runs the gated out-of-stock sweep: any colour on a "sweepable" product
 * (every row for its article resolved cleanly) that this file didn't
 * mention at all is cleared to zero. A row that parseClosingStock could not
 * read at all (an "unparseable-row" warning) has no article to attribute it
 * to, so per-article gating can't account for it - the whole sweep is
 * refused for the upload rather than risk clearing colours on the strength
 * of incomplete data.
 */
const applyStockImport = async (req, res) => {
  if (!req.file) {
    throw new CustomError.BadRequestError(
      "Please upload the closing-stock file as 'file'."
    );
  }

  let parsed;
  try {
    parsed = parseClosingStock(req.file.buffer);
  } catch (error) {
    // parseClosingStock throws a plain Error (message matches /closing stock/i)
    // when the workbook doesn't look like a closing-stock report at all.
    if (/closing stock/i.test(error.message)) {
      throw new CustomError.BadRequestError(error.message);
    }
    throw error;
  }

  const { reportDate, rows, warnings: parseWarnings } = parsed;

  // Matching needs lean (plain-object) products: `colors` is a Mongoose Map,
  // and Object.keys() on a hydrated document's Map field returns [] - which
  // would silently make every colour fail to resolve.
  const leanProducts = await Product.find({})
    .select("article brand colors colorsStock itemSet")
    .lean();

  const matchInput = leanProducts.map((product) => ({
    _id: product._id,
    article: product.article,
    brand: product.brand,
    itemSet: product.itemSet,
    colors: product.colors || {},
  }));

  const {
    matched,
    unmatchedArticles,
    unresolvedColors,
    sweepable,
    warnings: matchWarnings,
  } = matchRows(rows, matchInput);

  const leanById = new Map(leanProducts.map((p) => [String(p._id), p]));

  const unparseableRows = parseWarnings.filter(
    (warning) => warning.type === "unparseable-row"
  );
  const sweepDisabled = unparseableRows.length > 0;

  const matchedByProduct = new Map();
  for (const entry of matched) {
    if (!matchedByProduct.has(entry.productId)) {
      matchedByProduct.set(entry.productId, new Map());
    }
    matchedByProduct.get(entry.productId).set(entry.colorKey, entry);
  }

  // Only touch products this file actually has something to say about:
  // either a matched row, or (when the sweep is enabled) membership in a
  // fully-resolved article. Everything else is left completely alone.
  const productIdsToTouch = new Set(matchedByProduct.keys());
  if (!sweepDisabled) {
    for (const productId of sweepable) productIdsToTouch.add(productId);
  }

  // Writing needs hydrated documents so they can be saved.
  const hydratedProducts = await Product.find({
    _id: { $in: [...productIdsToTouch] },
  });
  const hydratedById = new Map(
    hydratedProducts.map((doc) => [String(doc._id), doc])
  );

  const changes = [];
  let sweptCount = 0;

  for (const productId of productIdsToTouch) {
    const doc = hydratedById.get(productId);
    const leanProduct = leanById.get(productId);
    if (!doc || !leanProduct) continue;

    // Rebuilt in colours-Map order: the storefront reads availability
    // positionally, so colorsStock must always line up with colors' keys.
    const colorKeys = Object.keys(leanProduct.colors || {});
    const productMatches = matchedByProduct.get(productId) || new Map();
    const doSweep = !sweepDisabled && sweepable.has(productId);

    const newColorsStock = colorKeys.map((color) => {
      const before = currentStock(doc, color);

      if (productMatches.has(color)) {
        const entry = productMatches.get(color);
        const sizes = mergeSizes(entry.sizes);
        const qty = entry.qty;
        const inStock = qty > 0;
        changes.push({
          productId,
          article: entry.article,
          color,
          before,
          after: { qty, inStock, sizes },
          reason: "row",
        });
        // Assignment, not increment: re-applying the same file must land
        // on the same numbers.
        return { color, qty, inStock, sizes };
      }

      if (doSweep) {
        sweptCount += 1;
        changes.push({
          productId,
          article: leanProduct.article,
          color,
          before,
          after: { qty: 0, inStock: false, sizes: [] },
          reason: "sweep",
        });
        return { color, qty: 0, inStock: false, sizes: [] };
      }

      // Not mentioned and not swept: leave this colour exactly as it was.
      return {
        color,
        qty: before.qty,
        inStock: before.inStock,
        sizes: before.sizes,
      };
    });

    doc.colorsStock = newColorsStock;
    doc.inStock = newColorsStock.some((c) => c.inStock);
    await doc.save();
  }

  const warnings = [...parseWarnings, ...matchWarnings].map((warning) =>
    typeof warning === "string" ? warning : JSON.stringify(warning)
  );
  if (sweepDisabled) {
    // Surfaced to the admin so it's clear why nothing was swept, not just
    // that the swept count happens to be zero.
    warnings.unshift(
      `Out-of-stock sweep skipped: ${unparseableRows.length} row(s) in this file could not be parsed, so no article's absent colours could be safely cleared.`
    );
  }

  const counts = {
    rows: rows.length,
    matched: matched.length,
    unmatchedArticles: unmatchedArticles.length,
    unresolvedColors: unresolvedColors.length,
    swept: sweptCount,
  };

  const run = await StockImportRun.create({
    fileName: req.file.originalname,
    reportDate,
    appliedBy: req.user.userId,
    counts,
    changes,
    warnings,
  });

  res.status(StatusCodes.CREATED).json({
    runId: run._id,
    counts,
    changes,
    warnings,
    sweepSkipped: sweepDisabled,
  });
};

module.exports = { previewStockImport, applyStockImport };
