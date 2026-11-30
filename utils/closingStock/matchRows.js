const { parseSizeRange, overlapScore } = require("./sizeRange");
const resolveColor = require("./resolveColor");

/** Uppercases and strips everything but letters and digits, so punctuation/case never block a match. */
function normalizeArticle(value) {
  return String(value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** Trims and uppercases, so stray whitespace/case never produces a false brand mismatch. */
function normalizeBrand(value) {
  return String(value ?? "").trim().toUpperCase();
}

/** Plain iterative Levenshtein edit distance between two strings. */
function editDistance(a, b) {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const d = [];
  for (let i = 0; i < rows; i++) {
    d.push(new Array(cols).fill(0));
    d[i][0] = i;
  }
  for (let j = 0; j < cols; j++) d[0][j] = j;
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      if (a[i - 1] === b[j - 1]) {
        d[i][j] = d[i - 1][j - 1];
      } else {
        d[i][j] = 1 + Math.min(d[i - 1][j - 1], d[i - 1][j], d[i][j - 1]);
      }
    }
  }
  return d[rows - 1][cols - 1];
}

/** Best overlapScore between a row's size range and any size in a candidate's itemSet. Non-positive when nothing overlaps (or there is nothing to compare). */
function bestSizeScore(rowRange, itemSet) {
  let best = 0;
  for (const item of itemSet || []) {
    const score = overlapScore(rowRange, parseSizeRange(item.size));
    if (score > best) best = score;
  }
  return best;
}

/** Joins a product id and a colour string into a map key that can't collide, even though colour keys may contain spaces. */
function groupKey(productId, colorText) {
  return [productId, colorText].join("\u0000");
}

/** Same condition/handling markers parseClosingStock strips before reading the colour code. */
const MARKER_RE = /\s*\((?:R|B|\+|BX)\)/gi;

/** Removes condition markers from a raw description, so two lines differing only by a marker compare equal. */
function stripMarkers(description) {
  return String(description ?? "").replace(MARKER_RE, "").trim();
}

/**
 * Matches parsed closing-stock rows to catalog products and colours.
 * Pure function: no I/O.
 *
 * Matching rule, per row:
 *   1. Candidates = products sharing the row's normalised article.
 *   2. Score each candidate by its best size-range overlap against the row.
 *   3. A unique candidate with a positive top score wins outright.
 *   4. Otherwise (no overlap anywhere, or a tie) fall back to colour: resolve the
 *      row's colour code against each candidate's colour keys and keep the match
 *      only if exactly one candidate owns it. Two or more owners is ambiguous.
 *   5. Resolve the colour against the chosen product's colour keys.
 *
 * @param {Array<object>} rows - parsed closing-stock rows (see parseClosingStock.js).
 * @param {Array<object>} products - catalog products with `_id`, `article`, `brand`, `itemSet`, `colors`.
 * @returns {{ matched: object[], unmatchedArticles: object[], unresolvedColors: object[], blockedRows: object[], sweepable: Set, warnings: object[] }}
 */
function matchRows(rows, products) {
  const byArticle = new Map();
  for (const product of products) {
    const key = normalizeArticle(product.article);
    if (!byArticle.has(key)) byArticle.set(key, []);
    byArticle.get(key).push(product);
  }

  const matched = new Map();
  const unmatchedArticles = new Map();
  const unresolvedColors = new Map();
  const blockedRows = [];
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

  for (const row of rows) {
    const normArticle = normalizeArticle(row.article);
    const candidates = byArticle.get(normArticle) || [];

    if (candidates.length === 0) {
      if (!unmatchedArticles.has(normArticle)) {
        const suggestions = [...byArticle.keys()]
          .map((candidateKey) => ({ candidateKey, distance: editDistance(normArticle, candidateKey) }))
          .filter((entry) => entry.distance <= 2)
          .sort((a, b) => a.distance - b.distance)
          .map((entry) => byArticle.get(entry.candidateKey)[0].article);
        unmatchedArticles.set(normArticle, { article: row.article, rows: [], fileRows: [], suggestions });
      }
      const unmatchedEntry = unmatchedArticles.get(normArticle);
      unmatchedEntry.rows.push(row.lineNo);
      unmatchedEntry.fileRows.push({
        lineNo: row.lineNo,
        colorCode: row.colorCode,
        size: row.size,
        qty: row.qty,
      });
      continue;
    }

    const rowRange = parseSizeRange(row.size);
    const scores = candidates.map((candidate) => bestSizeScore(rowRange, candidate.itemSet));
    const maxScore = Math.max(...scores);
    const topCount = scores.filter((score) => score === maxScore).length;

    let chosenProduct = null;
    let colorResult = null;
    // True whenever chosenProduct is a placeholder picked only so the row can
    // flow through the existing unresolvedColors machinery below (the admin
    // picks the real target in the drawer) - never a genuine match. Keeps the
    // brand check from accusing an arbitrary candidate of a mismatch that's
    // really just an artefact of array order.
    let isPlaceholder = false;

    if (topCount === 1 && maxScore > 0) {
      chosenProduct = candidates[scores.indexOf(maxScore)];
    } else {
      const owners = [];
      for (const candidate of candidates) {
        const candidateKeys = Object.keys(candidate.colors || {});
        const result = resolveColor(row.colorCode, candidateKeys);
        if (result.key !== null) owners.push({ product: candidate, result });
      }
      if (owners.length === 1) {
        chosenProduct = owners[0].product;
        colorResult = owners[0].result;
      } else {
        // Neither a unique size winner nor a unique colour owner. Classify by
        // the real cause instead of lumping everything under one label:
        //   - no candidate's size range overlaps, but (one or more) own the
        //     colour -> a genuine size gap.
        //   - some candidate's size range overlaps, but none own the colour
        //     -> a colour gap, reported like any other unresolved colour.
        //   - otherwise (both overlap and own, or neither), with two or more
        //     candidate documents -> genuinely ambiguous between duplicates.
        //   - otherwise, but there's only one candidate document -> nothing
        //     to be ambiguous between; still a colour gap.
        const anyOverlap = maxScore > 0;
        const anyOwner = owners.length > 0;

        if (!anyOverlap && anyOwner) {
          warnings.push({ type: "no-size-overlap", lineNo: row.lineNo, article: row.article, colorCode: row.colorCode, size: row.size });
          bumpArticleCount(normArticle, false);
          continue;
        }

        if ((anyOverlap && !anyOwner) || candidates.length === 1) {
          // Size isn't the (only) problem here, colour is - and with a
          // single candidate document there's no duplicate to be ambiguous
          // between anyway. Fall through to the existing unresolvedColors
          // handling below, using the first candidate - the admin picks the
          // real target in the drawer.
          chosenProduct = candidates[scores.indexOf(maxScore)];
          isPlaceholder = true;
        } else {
          blockedRows.push({
            article: row.article,
            colorCode: row.colorCode,
            size: row.size,
            lineNo: row.lineNo,
            candidateProductIds: candidates.map((candidate) => String(candidate._id)),
          });
          bumpArticleCount(normArticle, false);
          continue;
        }
      }
    }

    if (!isPlaceholder && normalizeBrand(chosenProduct.brand) !== normalizeBrand(row.brandGroup)) {
      warnings.push({
        type: "brand-mismatch",
        productId: chosenProduct._id,
        article: row.article,
        brand: chosenProduct.brand,
        brandGroup: row.brandGroup,
        lineNo: row.lineNo,
      });
    }

    if (!colorResult) {
      const candidateKeys = Object.keys(chosenProduct.colors || {});
      colorResult = resolveColor(row.colorCode, candidateKeys);
    }

    if (colorResult.key === null) {
      const unresolvedKey = groupKey(chosenProduct._id, row.colorCode);
      if (!unresolvedColors.has(unresolvedKey)) {
        unresolvedColors.set(unresolvedKey, {
          productId: String(chosenProduct._id),
          article: chosenProduct.article,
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
    unmatchedArticles: [...unmatchedArticles.values()],
    unresolvedColors: [...unresolvedColors.values()],
    blockedRows,
    sweepable,
    warnings,
  };
}

module.exports = matchRows;
