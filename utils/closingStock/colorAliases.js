/**
 * Maps normalised ERP colour codes to catalog colour keys (exact strings as they appear in the catalog).
 * Intentionally omits: BRN → BRN TAN (plain brown vs two-tone variant), BLGY → BLG, GYBL → GYB,
 * DGBR → DGB (unverified guesses from automatic candidate generator, not confirmed against catalog).
 * Note: LTBL → "LIGHT BLU" and NBLU → "NAVY BLUE" are both correct per catalog; both spellings exist.
 */
const COLOR_ALIASES = {
  CML: "CAMEL",
  ESP: "ESPRESSO",
  PSTA: "PISTA",
  TFE: "TOFFEE",
  MRN: "MAROON",
  BGE: "BEIGE",
  NBLU: "NAVY BLUE",
  CHK: "CHIKU",
  MAV: "MAUVE",
  BURG: "BURGUNDY",
  LTBL: "LIGHT BLU",
  DGRG: "DARK GREIGE",
};

/** Maps short fragments to canonical words for decomposition of compound codes */
const COLOR_TOKENS = {
  BK: "BLK",
  BLK: "BLK",
  BR: "BRN",
  BRN: "BRN",
  GY: "GRY",
  GRY: "GRY",
  GR: "GRN",
  GRN: "GRN",
  BL: "BLU",
  BLU: "BLU",
  OL: "OLV",
  OLV: "OLV",
  WT: "WHITE",
  WHT: "WHITE",
  TN: "TAN",
  TAN: "TAN",
  CR: "CREAM",
  BG: "BEIGE",
  KH: "KHAKI",
  GG: "GREIGE",
  OR: "ORANGE",
  YL: "YELLOW",
  TL: "TEAL",
  CM: "CAMEL",
};

module.exports = {
  COLOR_ALIASES,
  COLOR_TOKENS,
};
