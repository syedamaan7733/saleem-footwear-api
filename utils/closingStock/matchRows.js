const { sizeFit } = require("./sizeRange");
const { MARKER_RE } = require("./readDescription");
const { normalizeArticle, productSizes, brandFilter } = require("./catalog");
const { normalizeText, choiceKey, closeSizeKey } = require("./choiceKey");
const editDistance = require("./editDistance");
const resolveColor = require("./resolveColor");
const findSharedNumbers = require("./sharedNumbers");

/** Joins an id and some text (a colour, an article) into a map key that can't collide, even though colour keys may contain spaces. */
function groupKey(productId, colorText) {
  return [productId, colorText].join("\u0000");
}

/** Removes condition markers from a raw description, so two lines differing only by a marker compare equal. */
function stripMarkers(description) {
  return String(description ?? "").replace(MARKER_RE, "").trim();
}

/**
 * Matches parsed closing-stock rows to catalog products and colours.
 * Pure function: no I/O.
 *
 * Matching rule, per row:
 *   1. Candidates = products of the heading's brands with the row's article.
 *   2. Size decides: products with exactly this size, else products whose range
 *      contains it or is contained by it ("close"). Neither: the row is listed
 *      in sizeNotInShop and its stock goes nowhere.
 *   3. Colour only breaks a tie between products of the same size.
 *   4. A close size is held in closeSizes until an admin has confirmed it.
 *   5. A number the file uses under different names is held in sharedNumbers
 *      until an admin says which product each name is.
 *
 * @param {Array<object>} rows - parsed closing-stock rows (see parseClosingStock.js).
 * @param {Array<object>} products - catalog products with `_id`, `article`, `brand`, `itemSet`, `colors`.
 * @param {{headings?: object, choices?: {colors?: object, closeSizes?: object, names?: object}}} [options]
 */
function matchRows(rows, products, { headings, choices = {} } = {}) {
  const isAllowed = brandFilter(headings);
  const byArticle = new Map();
  for (const product of products) {
    const key = normalizeArticle(product.article);
    if (!byArticle.has(key)) byArticle.set(key, []);
    byArticle.get(key).push(product);
  }

  const candidatesFor = (row) =>
    (byArticle.get(normalizeArticle(row.article)) || []).filter((product) =>
      isAllowed(row.brandGroup, product)
    );
  const { entries: sharedNumbers, answerFor } = findSharedNumbers(rows, candidatesFor, {
    headings,
    choices,
  });

  const matched = new Map();
  const unmatchedArticles = new Map();
  const unresolvedColors = new Map();
  const blockedRows = [];
  const closeSizes = [];
  const sizeNotInShop = [];
  const warnings = [];
  const articleRowCounts = new Map();
  const matchedDescriptors = new Map();
  // Per article, the set of product ids a row actually resolved to - as
  // opposed to every document that merely shares the article's prefix+number.
  // An article can legitimately be several documents (e.g. a kids' and a
  // men's size split at different prices); only the ones rows chose may
  // ever be swept.
  const resolvedProductIdsByArticle = new Map();

  function bumpArticleCount(normArticle, resolved) {
    if (!articleRowCounts.has(normArticle)) articleRowCounts.set(normArticle, { total: 0, resolved: 0 });
    const counts = articleRowCounts.get(normArticle);
    counts.total += 1;
    if (resolved) counts.resolved += 1;
  }

  const usedChoices = { colors: new Set(), closeSizes: new Set() };
  const colorOf = (row, product) => {
    const key = choiceKey(product.brand, row.colorCode);
    const result = resolveColor(
      row.colorCode,
      Object.keys(product.colors || {}),
      choices.colors?.[key]
    );
    if (result.via === "remembered") usedChoices.colors.add(key);
    return result;
  };

  // One entry per size: each size of an article is a product of its own, so
  // each needs creating. Nested by article to keep its sizes together.
  function addUnmatched(row, article) {
    const normArticle = normalizeArticle(article);
    const articleKey = groupKey(row.brandGroup, normArticle);
    if (!unmatchedArticles.has(articleKey)) unmatchedArticles.set(articleKey, new Map());
    const bySize = unmatchedArticles.get(articleKey);
    if (!bySize.has(row.size)) {
      const suggestions = [...byArticle.entries()]
        .map(([key, items]) => ({
          product: items.find((item) => isAllowed(row.brandGroup, item)),
          distance: editDistance(normArticle, key),
        }))
        .filter((entry) => entry.product && entry.distance <= 2)
        .sort((a, b) => a.distance - b.distance)
        .map((entry) => entry.product.article);
      bySize.set(row.size, {
        article,
        size: row.size,
        // What a new product must be called for this file to find it.
        shopArticle: row.article,
        brandGroup: row.brandGroup,
        rows: [],
        fileRows: [],
        suggestions,
      });
    }
    const entry = bySize.get(row.size);
    entry.rows.push(row.lineNo);
    entry.fileRows.push({
      lineNo: row.lineNo,
      colorCode: row.colorCode,
      size: row.size,
      qty: row.qty,
    });
  }

  for (const row of rows) {
    const normArticle = normalizeArticle(row.article);
    let candidates = candidatesFor(row);
    if (candidates.length === 0) {
      addUnmatched(row, row.article);
      continue;
    }

    const answer = answerFor(row);
    if (answer === null) {
      bumpArticleCount(normArticle, false);
      continue;
    }
    if (answer) {
      candidates = candidates.filter((product) => answer.includes(String(product._id)));
      if (candidates.length === 0) {
        addUnmatched(row, `${normalizeText(row.name)} ${row.number}`.trim());
        continue;
      }
    }

    const withFit = (fit) => candidates.filter((p) => sizeFit(row.size, productSizes(p)) === fit);
    const exact = withFit("exact");
    const isClose = exact.length === 0;
    const sameSize = isClose ? withFit("close") : exact;
    if (sameSize.length === 0) {
      // Says nothing about the article's other products, so it is deliberately
      // left out of the per-article counts that gate the sweep.
      sizeNotInShop.push({
        article: row.article,
        colorCode: row.colorCode,
        size: row.size,
        qty: row.qty,
        lineNo: row.lineNo,
        brandGroup: row.brandGroup,
        shopSizes: [...new Set(candidates.flatMap(productSizes))],
      });
      continue;
    }

    let chosenProduct = sameSize[0];
    if (sameSize.length > 1) {
      const owners = sameSize.filter((product) => colorOf(row, product).key !== null);
      if (owners.length > 1) {
        blockedRows.push({
          article: row.article,
          colorCode: row.colorCode,
          size: row.size,
          lineNo: row.lineNo,
          candidateProductIds: owners.map((product) => String(product._id)),
        });
        bumpArticleCount(normArticle, false);
        continue;
      }
      // With no owner, the first product only carries the row into the
      // unresolved-colour list; the admin picks the real target there.
      if (owners.length === 1) [chosenProduct] = owners;
    }

    const colorResult = colorOf(row, chosenProduct);
    if (colorResult.key === null) {
      const unresolvedKey = groupKey(chosenProduct._id, row.colorCode);
      if (!unresolvedColors.has(unresolvedKey)) {
        unresolvedColors.set(unresolvedKey, {
          productId: String(chosenProduct._id),
          article: chosenProduct.article,
          brand: chosenProduct.brand,
          colorCode: row.colorCode,
          candidateKeys: Object.keys(chosenProduct.colors || {}),
          suggestions: colorResult.suggestions,
          rows: [],
        });
      }
      unresolvedColors.get(unresolvedKey).rows.push(row.lineNo);
      bumpArticleCount(normArticle, false);
      continue;
    }

    const closeKey = isClose && closeSizeKey(chosenProduct._id, row.size);
    if (isClose && choices.closeSizes?.[closeKey]) {
      usedChoices.closeSizes.add(closeKey);
    } else if (isClose) {
      closeSizes.push({
        productId: String(chosenProduct._id),
        article: chosenProduct.article,
        colorCode: row.colorCode,
        fileSize: row.size,
        productSizes: productSizes(chosenProduct),
        qty: row.qty,
        lineNo: row.lineNo,
      });
      bumpArticleCount(normArticle, false);
      continue;
    }

    const matchedKey = groupKey(chosenProduct._id, colorResult.key);
    if (!matched.has(matchedKey)) {
      matched.set(matchedKey, {
        productId: String(chosenProduct._id),
        article: chosenProduct.article,
        colorKey: colorResult.key,
        qty: 0,
        sizes: [],
        rows: [],
      });
    }
    const entry = matched.get(matchedKey);
    entry.qty += Number(row.qty) || 0;
    entry.sizes.push({ size: row.size, qty: row.qty });
    entry.rows.push(row.lineNo);

    if (!matchedDescriptors.has(matchedKey)) matchedDescriptors.set(matchedKey, []);
    matchedDescriptors.get(matchedKey).push({ lineNo: row.lineNo, description: row.description });

    if (!resolvedProductIdsByArticle.has(normArticle)) {
      resolvedProductIdsByArticle.set(normArticle, new Set());
    }
    resolvedProductIdsByArticle.get(normArticle).add(String(chosenProduct._id));

    bumpArticleCount(normArticle, true);
  }

  for (const [matchedKey, descriptors] of matchedDescriptors) {
    const byStripped = new Map();
    for (const descriptor of descriptors) {
      const strippedKey = stripMarkers(descriptor.description);
      if (!byStripped.has(strippedKey)) byStripped.set(strippedKey, []);
      byStripped.get(strippedKey).push(descriptor);
    }
    for (const cluster of byStripped.values()) {
      const distinctDescriptions = [...new Set(cluster.map((descriptor) => descriptor.description))];
      if (distinctDescriptions.length > 1) {
        const { productId, colorKey } = matched.get(matchedKey);
        warnings.push({
          type: "marker-collision",
          productId,
          colorKey,
          lineNos: cluster.map((descriptor) => descriptor.lineNo),
          descriptions: distinctDescriptions,
        });
      }
    }
  }

  // Seeded from the products rows actually chose for this article, not from
  // every document sharing the article's bucket - the all-resolved gate then
  // only ever narrows this further, it never widens it back out.
  const sweepable = new Set();
  for (const [normArticle, counts] of articleRowCounts) {
    if (counts.total > 0 && counts.total === counts.resolved) {
      for (const productId of resolvedProductIdsByArticle.get(normArticle) || []) {
        sweepable.add(productId);
      }
    }
  }

  return {
    matched: [...matched.values()],
    unmatchedArticles: [...unmatchedArticles.values()].flatMap((bySize) => [...bySize.values()]),
    unresolvedColors: [...unresolvedColors.values()],
    blockedRows,
    closeSizes,
    sizeNotInShop,
    sharedNumbers,
    usedChoices,
    sweepable,
    warnings,
  };
}

module.exports = matchRows;
