const editDistance = require("./editDistance");
const { normalizeText, choiceKey } = require("./choiceKey");

const MAX_TYPO_DISTANCE = 2;
/** Shorter names ("BX", "WS") are different ranges, not misspellings of each other. */
const MIN_TYPO_LENGTH = 5;

const isSameName = (a, b) =>
  a === b ||
  (Math.min(a.length, b.length) >= MIN_TYPO_LENGTH && editDistance(a, b) <= MAX_TYPO_DISTANCE);

const brandLabel = (heading) =>
  [...new Set((heading?.brands || []).map(normalizeText))].sort().join("+");

/** Groups names so that every misspelling of a name lands with it. */
function groupNames(names) {
  const groups = [];
  for (const name of names) {
    const same = groups.filter((group) => group.some((other) => isSameName(name, other)));
    for (const group of same) groups.splice(groups.indexOf(group), 1);
    groups.push([...same.flat(), name]);
  }
  return groups;
}

/**
 * Finds shop articles that the file lists under clearly different names, e.g.
 * BLK EVA 1225 and PARALITE 1225, when matching by number alone.
 *
 * @param {object[]} rows - parsed rows
 * @param {(row: object) => object[]} candidatesFor - shop products a row's article could be
 * @param {{headings?: object, choices?: {names?: object}}} options
 * @returns {{entries: object[], answerFor: (row: object) => undefined|null|string[]}}
 *   `answerFor` gives undefined when nothing was asked about the row, null when
 *   its number is shared but unanswered, and otherwise the product ids chosen for its name.
 */
function findSharedNumbers(rows, candidatesFor, { headings, choices }) {
  const byNumber = new Map();
  for (const row of rows) {
    const heading = headings?.[row.brandGroup ?? ""];
    if (heading?.articleMode !== "number") continue;
    const candidates = candidatesFor(row);
    if (candidates.length === 0) continue;
    const brand = brandLabel(heading);
    const key = choiceKey(brand, row.number);
    if (!byNumber.has(key)) {
      byNumber.set(key, { brand, number: row.number, candidates, rowsByName: new Map() });
    }
    const { rowsByName } = byNumber.get(key);
    const name = normalizeText(row.name);
    if (!rowsByName.has(name)) rowsByName.set(name, []);
    rowsByName.get(name).push({
      lineNo: row.lineNo, colorCode: row.colorCode, size: row.size, qty: row.qty,
    });
  }

  const entries = [];
  const answers = new Map();
  for (const { brand, number, candidates, rowsByName } of byNumber.values()) {
    const groups = groupNames([...rowsByName.keys()]);
    const isAnswered = [...rowsByName.keys()].some(
      (name) => choices?.names?.[choiceKey(brand, name, number)]
    );
    // One name alone raises no question, but an earlier answer about it still
    // holds: the other name may simply have sold out of this file.
    if (groups.length < 2 && !isAnswered) continue;
    const candidateIds = new Set(candidates.map((product) => String(product._id)));

    const names = groups.map((group) => {
      const keys = group.map((name) => choiceKey(brand, name, number));
      const saved = keys.map((key) => choices?.names?.[key]).find(Boolean);
      const known = saved?.filter((id) => candidateIds.has(id));
      // An answer whose every product has since been deleted is no answer.
      const productIds = saved && (saved.length === 0 || known.length > 0) ? known : null;
      for (const key of keys) answers.set(key, productIds);
      return { names: group, productIds, rows: group.flatMap((name) => rowsByName.get(name)) };
    });

    entries.push({
      brand,
      number,
      names,
      candidates: candidates.map((product) => ({
        productId: String(product._id),
        article: product.article,
        sizes: (product.itemSet || []).map((item) => item.size),
      })),
    });
  }

  const answerFor = (row) =>
    answers.get(choiceKey(brandLabel(headings?.[row.brandGroup ?? ""]), row.name, row.number));
  return { entries, answerFor };
}

module.exports = findSharedNumbers;
