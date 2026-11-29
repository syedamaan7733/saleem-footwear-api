const { COLOR_ALIASES, COLOR_TOKENS } = require("./colorAliases");

/** Uppercases and strips everything but letters and digits, so punctuation/case never block a match. */
function normalize(value) {
  return String(value).toUpperCase().replace(/[^A-Z0-9]/g, "");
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

/**
 * Resolves a raw ERP colour code to one of a product's catalog colour keys.
 * Pure function: no I/O.
 *
 * Tries, in order, until one hits:
 *   1. direct    - both sides normalised (uppercased, non-alphanumerics stripped) and compared.
 *   2. alias     - the normalised code looked up in COLOR_ALIASES, accepted only if the
 *                  result is one of candidateKeys.
 *   3. decomposition - every split point of the normalised code is tried; each fragment is
 *                  mapped through COLOR_TOKENS (a fragment absent from the table maps to
 *                  itself) and matched against a two-word candidate whose words, mapped
 *                  through the same table, equal that pair in order.
 * Otherwise returns a null key with up to 3 fuzzy suggestions (closest by edit distance
 * on the normalised forms).
 *
 * @param {string} code - raw ERP colour token, e.g. "N.BLU"
 * @param {string[]} candidateKeys - catalog colour keys available on the chosen product
 * @returns {{ key: string|null, via: "direct"|"alias"|"decomposition"|null, suggestions: string[] }}
 */
function resolveColor(code, candidateKeys) {
  const normalizedCode = normalize(code);

  const direct = candidateKeys.find((key) => normalize(key) === normalizedCode);
  if (direct) {
    return { key: direct, via: "direct", suggestions: [] };
  }

  const aliased = COLOR_ALIASES[normalizedCode];
  if (aliased && candidateKeys.includes(aliased)) {
    return { key: aliased, via: "alias", suggestions: [] };
  }

  for (const candidate of candidateKeys) {
    const words = candidate.trim().split(/\s+/);
    if (words.length !== 2) continue;
    const mappedWords = words.map((word) => COLOR_TOKENS[word] || word);
    for (let i = 1; i < normalizedCode.length; i++) {
      const left = normalizedCode.slice(0, i);
      const right = normalizedCode.slice(i);
      const mappedLeft = COLOR_TOKENS[left] || left;
      const mappedRight = COLOR_TOKENS[right] || right;
      if (mappedLeft === mappedWords[0] && mappedRight === mappedWords[1]) {
        return { key: candidate, via: "decomposition", suggestions: [] };
      }
    }
  }

  const suggestions = candidateKeys
    .map((key) => ({ key, distance: editDistance(normalizedCode, normalize(key)) }))
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 3)
    .map((entry) => entry.key);

  return { key: null, via: null, suggestions };
}

module.exports = resolveColor;
