const matchRows = require("./matchRows");
const { normalizeArticle, productSizes, brandFilter } = require("./catalog");
const { parseSizes, sizeFit, sizeLabel } = require("./sizeRange");
const { isCustomerInStock } = require("../stockThreshold");

/** One entry per size, summing rows that repeat a size. */
function mergeSizes(sizes) {
  const bySize = new Map();
  for (const { size, qty } of sizes) {
    bySize.set(size, (bySize.get(size) || 0) + (Number(qty) || 0));
  }
  return [...bySize.entries()].map(([size, qty]) => ({
    size,
    qty,
    inStock: isCustomerInStock(qty),
  }));
}

/** The product's existing stock for one colour, or a zeroed-out default when it has none yet. */
function currentStock(product, color) {
  const existing = (product.colorsStock || []).find((c) => c.color === color);
  return {
    qty: existing?.qty ?? 0,
    inStock: existing?.inStock ?? false,
    sizes: existing?.sizes || [],
  };
}

/**
 * Sizes the colour already holds that the file did not report, for when the
 * file may be incomplete and so is no evidence that they are gone.
 */
function unreportedSizes(stock, reported) {
  const labels = new Set(reported.map((entry) => sizeLabel(entry.size)));
  return stock.sizes.filter((entry) => !labels.has(sizeLabel(entry.size)));
}

const emptyStock = () => ({ qty: 0, inStock: false, sizes: [] });

/**
 * The colour's stock without sizes that belong to some other product, or null
 * when nothing needs removing. A size nobody can read is left alone.
 */
function withoutWrongSizes(stock, sizes) {
  const kept = stock.sizes.filter(
    ({ size }) => parseSizes(size).length === 0 || sizeFit(size, sizes) !== "none"
  );
  if (kept.length === stock.sizes.length) return null;
  const qty = kept.reduce((sum, entry) => sum + (Number(entry.qty) || 0), 0);
  return { qty, inStock: isCustomerInStock(qty), sizes: kept };
}

/**
 * Works out everything an import would change. Pure: preview shows this and
 * apply writes it, so the two cannot disagree.
 *
 * @param {object} input
 * @param {object} input.parsed - output of parseClosingStock
 * @param {object[]} input.products - lean catalog products. They must be lean:
 *   `colors` is a Mongoose Map, and Object.keys() on a hydrated Map returns [].
 * @param {object} [input.settings] - layout settings; `headings` limits brands
 * @param {object} [input.choices] - remembered admin choices
 */
function buildPlan({ parsed, products, settings, choices }) {
  const { rows, warnings: parseWarnings, fileCheck } = parsed;
  const headings = settings?.headings;
  const {
    matched,
    sweepable,
    unmatchedArticles,
    unresolvedColors,
    blockedRows,
    closeSizes = [],
    sizeNotInShop = [],
    sharedNumbers = [],
    usedChoices,
    warnings: matchWarnings,
  } = matchRows(rows, products, { headings, choices });

  // An unreadable row has no article to blame, so per-article gating cannot
  // account for it: nothing is cleared on the strength of incomplete data.
  const unparseableRows = parseWarnings.filter((w) => w.type === "unparseable-row").length;
  const clearingDisabled = unparseableRows > 0;

  const matchedByProduct = new Map();
  for (const entry of matched) {
    if (!matchedByProduct.has(entry.productId)) matchedByProduct.set(entry.productId, new Map());
    matchedByProduct.get(entry.productId).set(entry.colorKey, entry);
  }

  const headingsByArticle = new Map();
  for (const row of rows) {
    const key = normalizeArticle(row.article);
    if (!headingsByArticle.has(key)) headingsByArticle.set(key, new Set());
    headingsByArticle.get(key).add(row.brandGroup);
  }
  const isAllowed = brandFilter(headings);
  const undecided = new Set(
    sharedNumbers
      .filter((entry) => entry.names.some((name) => name.productIds === null))
      .flatMap((entry) => entry.candidates.map((candidate) => candidate.productId))
  );
  const canRemoveWrongSizes = (product, id) =>
    !clearingDisabled &&
    !undecided.has(id) &&
    productSizes(product).flatMap(parseSizes).length > 0 &&
    [...(headingsByArticle.get(normalizeArticle(product.article)) || [])].some((heading) =>
      isAllowed(heading, product)
    );

  const changes = [];
  const sweep = [];
  const bulkOps = [];

  for (const product of products) {
    const productId = String(product._id);
    const productMatches = matchedByProduct.get(productId) || new Map();
    const isSweepable = sweepable.has(productId);
    const removeWrongSizes = canRemoveWrongSizes(product, productId);
    // Rebuilt in colours-Map order: the storefront reads availability
    // positionally, so colorsStock must always line up with colors' keys.
    const colorKeys = Object.keys(product.colors || {});
    const firstChange = changes.length;

    const colorsStock = colorKeys.map((color) => {
      const before = currentStock(product, color);
      const change = (after, reason, extra) => {
        changes.push({ productId, article: product.article, color, ...extra, before, after, reason });
        return { color, ...after };
      };

      const entry = productMatches.get(color);
      if (entry) {
        // Assignment, not increment: re-applying the same file must land on
        // the same numbers.
        const reported = mergeSizes(entry.sizes);
        const cleaned = (removeWrongSizes && withoutWrongSizes(before, productSizes(product))) || before;
        const kept =
          isSweepable && !clearingDisabled ? [] : unreportedSizes(cleaned, reported);
        const qty = kept.reduce((sum, size) => sum + (Number(size.qty) || 0), entry.qty);
        return change(
          { qty, inStock: isCustomerInStock(qty), sizes: [...reported, ...kept] },
          "row",
          { rows: entry.rows }
        );
      }
      if (isSweepable) {
        sweep.push({ productId, article: product.article, color, before, after: emptyStock() });
        if (!clearingDisabled) return change(emptyStock(), "sweep");
      }
      const corrected = removeWrongSizes && withoutWrongSizes(before, productSizes(product));
      if (corrected) return change(corrected, "wrong-size");
      return { color, ...before };
    });

    // Products the file says nothing about are left completely alone.
    if (changes.length > firstChange) {
      bulkOps.push({
        updateOne: {
          filter: { _id: productId },
          update: { $set: { colorsStock, inStock: colorsStock.some((c) => c.inStock) } },
        },
      });
    }
  }

  const countReason = (reason) => changes.filter((change) => change.reason === reason).length;
  return {
    changes,
    sweep,
    bulkOps,
    sweepSkipped: clearingDisabled,
    unmatchedArticles,
    unresolvedColors,
    blockedRows,
    closeSizes,
    sizeNotInShop,
    sharedNumbers,
    usedChoices,
    warnings: [...parseWarnings, ...matchWarnings],
    fileCheck,
    counts: {
      rows: rows.length,
      matched: matched.length,
      unmatchedArticles: unmatchedArticles.length,
      unresolvedColors: unresolvedColors.length,
      blockedRows: blockedRows.length,
      closeSizes: closeSizes.length,
      sizeNotInShop: sizeNotInShop.length,
      sharedNumbers: sharedNumbers.length,
      sweep: sweep.length,
      swept: countReason("sweep"),
      wrongSize: countReason("wrong-size"),
      unparseableRows,
    },
  };
}

module.exports = buildPlan;
