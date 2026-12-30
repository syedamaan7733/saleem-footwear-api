const { COLOR_ALIASES, COLOR_TOKENS } = require("./colorAliases");
const editDistance = require("./editDistance");

/** Uppercases and strips everything but letters and digits, so punctuation/case never block a match. */
function normalize(value) {
  return String(value).toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/**
 * Resolves a raw ERP colour code to one of a product's catalog colour keys.
 * Pure function: no I/O.
 *
 * Tries, in order, until one hits:
 *   1. direct    - both sides normalised (uppercased, non-alphanumerics stripped) and compared.
 *   2. remembered - the key an admin matched this code to before, if the product has it.
 *   3. alias     - the normalised code looked up in COLOR_ALIASES, accepted only if the
 *                  result is one of candidateKeys.
 *   4. decomposition - every split point of the normalised code is tried; each fragment is
 *                  mapped through COLOR_TOKENS (a fragment absent from the table maps to
 *                  itself) and matched against a two-word candidate whose words, mapped
 *                  through the same table, equal that pair in order.
 * Otherwise returns a null key with up to 3 fuzzy suggestions (closest by edit distance
 * on the normalised forms).
 *
 * @param {string} code - raw ERP colour token, e.g. "N.BLU"
 * @param {string[]} candidateKeys - catalog colour keys available on the chosen product
 * @param {string} [remembered] - the catalog key previously chosen for this code
 * @returns {{ key: string|null, via: "direct"|"remembered"|"alias"|"decomposition"|null, suggestions: string[] }}
 */
function resolveColor(code, candidateKeys, remembered) {
  const normalizedCode = normalize(code);

  const direct = candidateKeys.find((key) => normalize(key) === normalizedCode);
  if (direct) {
    return { key: direct, via: "direct", suggestions: [] };
  }

  if (remembered && candidateKeys.includes(remembered)) {
    return { key: remembered, via: "remembered", suggestions: [] };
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
