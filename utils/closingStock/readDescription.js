const { TRAILING_SIZE_RE, sizeLabel } = require("./sizeRange");

/** Condition/handling markers, whether spaced or glued to the preceding word. */
const MARKER_RE = /\s*\((?:R|B|\+|BX)\)/gi;

/** Name (may be empty), the first standalone number, and whatever follows it. */
const ARTICLE_RE = /^(.*?)(\d+)(?=[\s-]|$)[\s-]*(.*)$/;

const clean = (value) => String(value ?? "").replace(MARKER_RE, "").trim();
const withoutSize = (text) => text.replace(TRAILING_SIZE_RE, "").trim();
const compact = (text) => text.toUpperCase().replace(/\s+/g, "");

/**
 * Turns one row's cells into article, colour and size.
 *
 * @param {{article: unknown, color: unknown, size: unknown}} cells
 * @param {{columns: {article: number, color: number, size: number}, articleMode: "number"|"name-number"}} options
 *   `columns` says which fields share a cell, so shared text can be split.
 * @returns {{name: string, number: string, article: string, colorCode: string, size: string}
 *   | {error: "no-size"|"no-article"|"no-color"}}
 */
function readCells(cells, { columns, articleMode }) {
  const size = sizeLabel(clean(cells.size));
  if (!size) return { error: "no-size" };

  let articleText = clean(cells.article);
  if (columns.article === columns.size) articleText = withoutSize(articleText);
  const match = articleText.match(ARTICLE_RE);
  const name = match ? match[1].replace(/[\s-]+$/, "").trim() : "";
  const number = match ? match[2] : "";
  const sharesColor = columns.article === columns.color;

  let article = number;
  if (articleMode !== "number") {
    article = sharesColor ? number && compact(name + number) : compact(articleText);
  }
  if (!article) return { error: "no-article" };

  let colorCode;
  if (sharesColor) {
    colorCode = match[3].trim();
  } else {
    colorCode = clean(cells.color);
    if (columns.color === columns.size) colorCode = withoutSize(colorCode);
  }
  if (!colorCode) return { error: "no-color" };

  return { name, number, article, colorCode, size };
}

module.exports = { readCells, MARKER_RE };
