const { normalizeText } = require("./choiceKey");

/** Uppercases and strips everything but letters and digits, so punctuation/case never block a match. */
function normalizeArticle(value) {
  return String(value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

const productSizes = (product) => (product.itemSet || []).map((item) => item.size);

/** Tests whether a heading's rows may touch a product. No `headings` at all means no brand limit. */
function brandFilter(headings) {
  if (!headings) return () => true;
  const allowed = new Map(
    Object.entries(headings).map(([heading, { brands }]) => [
      heading,
      new Set((brands || []).map(normalizeText)),
    ])
  );
  return (heading, product) =>
    Boolean(allowed.get(heading ?? "")?.has(normalizeText(product.brand)));
}

module.exports = { normalizeArticle, productSizes, brandFilter };
