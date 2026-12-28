/** A size at the end of a cell: (6X10), 6/10, 6-10, or with one bracket missing. */
const TRAILING_SIZE_RE = /\(?\s*(\d+)\s*[xX/-]\s*(\d+)\s*\)?\s*$/;

/** The size at the end of some text as "6X10", or null when there is none. */
function sizeLabel(text) {
  const match = String(text ?? "").match(TRAILING_SIZE_RE);
  return match ? `${Number(match[1])}X${Number(match[2])}` : null;
}

/**
 * Every range a size value holds; catalogue values such as "4x9-5x9" hold two.
 * A descending size like 12x1 is a kids' run (12, 13, 1), not "1 to 12".
 */
function parseSizes(value) {
  const text = String(value ?? "").trim();
  let pairs = [...text.matchAll(/(\d+)\s*[xX]\s*(\d+)/g)];
  if (pairs.length === 0) {
    const single = text.match(/^(\d+)\s*[-/]\s*(\d+)$/);
    pairs = single ? [single] : [];
  }
  return pairs.map(([, first, second]) => {
    const lo = Number(first);
    const hi = Number(second);
    return { lo, hi, descending: lo > hi, label: `${lo}X${hi}` };
  });
}

const contains = (outer, inner) => outer.lo <= inner.lo && outer.hi >= inner.hi;

/**
 * How a file row's size relates to a product's sizes. "close" means one range
 * sits inside the other; a partial overlap is a different size.
 * @returns {"exact"|"close"|"none"}
 */
function sizeFit(rowSize, productSizes) {
  const [row] = parseSizes(rowSize);
  if (!row) return "none";
  const ranges = (productSizes || []).flatMap(parseSizes);
  if (ranges.some((range) => range.label === row.label)) return "exact";
  if (row.descending) return "none";
  const close = ranges.some(
    (range) => !range.descending && (contains(range, row) || contains(row, range))
  );
  return close ? "close" : "none";
}

module.exports = { parseSizes, sizeFit, sizeLabel, TRAILING_SIZE_RE };
