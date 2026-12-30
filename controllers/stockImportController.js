const { StatusCodes } = require("http-status-codes");
const CustomError = require("../errors");
const Product = require("../models/Product");
const StockImportRun = require("../models/StockImportRun");
const parseClosingStock = require("../utils/closingStock/parseClosingStock");
const matchRows = require("../utils/closingStock/matchRows");
const { PAIRS_PER_SET } = require("../utils/pricing");

/**
 * Whether a colour holding `qty` pairs counts as in stock.
 *
 * Customers buy in sets of PAIRS_PER_SET pairs, so a colour sitting at or
 * below one set's worth has nothing left to sell once the next order takes
 * it: the import marks it out of stock rather than advertising a set that
 * can't be shipped.
 */
function isSellableQty(qty) {
  return qty > PAIRS_PER_SET;
}

/**
 * Merges a matched entry's row-level size breakdown (one entry per source
 * row, so the same size can repeat) into one entry per size, summing qty.
 *
 * Per-size `inStock` stays a plain "are there any pairs of this size" flag -
 * it describes the breakdown, not sellability. Whether the colour as a whole
 * can be sold is isSellableQty() on its total, decided by the callers below.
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
    // Anything parseClosingStock throws - a missing header, a wrong-column
    // spreadsheet, or a file that isn't a spreadsheet at all (xlsx's own
    // "PNG Image File is not a spreadsheet" for a picked-wrong-file mistake) -
    // means this upload, not the server. Always a 400.
    throw new CustomError.BadRequestError(
      `Could not read this file as a closing-stock workbook: ${error.message}`
    );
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
    blockedRows,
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
        inStock: isSellableQty(entry.qty),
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
      blockedRows: blockedRows.length,
      sweep: sweep.length,
      // Surfaced separately: a later apply step refuses to run the
      // out-of-stock sweep when this is non-zero.
      unparseableRows: unparseableRows.length,
    },
    changes,
    unmatchedArticles,
    unresolvedColors,
    blockedRows,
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
    // Anything parseClosingStock throws - a missing header, a wrong-column
    // spreadsheet, or a file that isn't a spreadsheet at all (xlsx's own
    // "PNG Image File is not a spreadsheet" for a picked-wrong-file mistake) -
    // means this upload, not the server. Always a 400.
    throw new CustomError.BadRequestError(
      `Could not read this file as a closing-stock workbook: ${error.message}`
    );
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
    blockedRows,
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

  // No second (hydrated) query: everything the write needs - current
  // colorsStock for the "before" snapshot, and the colours Map for ordering -
  // is already on the lean documents fetched above for matching. bulkWrite
  // below writes by _id directly, so full documents (with their `images`
  // arrays) never need to come back over the wire at all.
  const changes = [];
  const bulkOps = [];
  let sweptCount = 0;

  for (const productId of productIdsToTouch) {
    const leanProduct = leanById.get(productId);
    if (!leanProduct) continue;

    // Rebuilt in colours-Map order: the storefront reads availability
    // positionally, so colorsStock must always line up with colors' keys.
    const colorKeys = Object.keys(leanProduct.colors || {});
    // A product with no colours is something this import has nothing to say
    // about - skip it entirely rather than let an empty colorsStock force
    // product-level inStock to false with no change record anywhere.
    if (colorKeys.length === 0) continue;

    const productMatches = matchedByProduct.get(productId) || new Map();
    const doSweep = !sweepDisabled && sweepable.has(productId);

    const newColorsStock = colorKeys.map((color) => {
      const before = currentStock(leanProduct, color);

      if (productMatches.has(color)) {
        const entry = productMatches.get(color);
        const sizes = mergeSizes(entry.sizes);
        const qty = entry.qty;
        const inStock = isSellableQty(qty);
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

    const newInStock = newColorsStock.some((c) => c.inStock);
    bulkOps.push({
      updateOne: {
        filter: { _id: productId },
        update: { $set: { colorsStock: newColorsStock, inStock: newInStock } },
      },
    });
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
    blockedRows: blockedRows.length,
    swept: sweptCount,
  };

  // Persisted with the full computed plan *before* the write runs: a
  // timeout, an Atlas blip or one failing op partway through bulkWrite still
  // leaves an audit record of exactly what this run intended to change,
  // rather than no record at all. Marked "applied" only once the write
  // actually completes; a crash in between leaves it "pending" so the admin
  // can tell the catalog may be partly written.
  const run = await StockImportRun.create({
    fileName: req.file.originalname,
    reportDate,
    appliedBy: req.user.userId,
    counts,
    changes,
    warnings,
    status: "pending",
  });

  try {
    if (bulkOps.length > 0) {
      await Product.bulkWrite(bulkOps);
    }
    run.status = "applied";
    await run.save();
  } catch (error) {
    run.status = "failed";
    run.error = error.message;
    await run.save();
    throw error;
  }

  res.status(StatusCodes.CREATED).json({
    runId: run._id,
    counts,
    changes,
    blockedRows,
    warnings,
    sweepSkipped: sweepDisabled,
  });
};

module.exports = { previewStockImport, applyStockImport };
