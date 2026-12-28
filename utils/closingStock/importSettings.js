const { detectLayout, cellText } = require("./detectLayout");
const parseClosingStock = require("./parseClosingStock");
const { normalizeArticle, brandFilter } = require("./catalog");
const { normalizeText } = require("./choiceKey");

const FIELDS = ["article", "color", "size", "qty"];
const ARTICLE_MODES = ["name-number", "number"];
const PROFILE_SCAN_ROWS = 40;

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isIndex = (value, length) => Number.isInteger(value) && value >= 0 && value < length;
const isComplete = (columns) => FIELDS.every((field) => Number.isInteger(columns?.[field]));

/** Every brand in the shop, once, however it was typed. */
const listShopBrands = (products) =>
  [...new Set(products.map((product) => normalizeText(product.brand)))].filter(Boolean).sort();

/** Checks heading settings and drops anything unexpected. @throws {Error} */
function readHeadings(headings, shopBrands) {
  if (!isPlainObject(headings)) throw new Error("The headings settings are not valid.");
  return Object.fromEntries(
    Object.entries(headings).map(([heading, value]) => {
      const brands = value?.brands;
      if (!Array.isArray(brands) || !brands.every((brand) => typeof brand === "string")) {
        throw new Error(`Choose the shop brand for "${heading}".`);
      }
      const names = [...new Set(brands.map(normalizeText))];
      const unknown = names.find((brand) => !shopBrands.includes(brand));
      if (unknown !== undefined) throw new Error(`The shop has no brand called "${unknown}".`);
      if (!ARTICLE_MODES.includes(value.articleMode)) {
        throw new Error("Choose how articles are written in this file.");
      }
      return [heading, { brands: names, articleMode: value.articleMode }];
    })
  );
}

/**
 * Checks settings sent by the client against the actual workbook.
 * With `partial`, unfinished settings are allowed, as while matching columns.
 * @throws {Error} with a message fit for the admin
 */
function readSettings(input, buffer, shopBrands, { partial = false } = {}) {
  if (!isPlainObject(input)) throw new Error("The column settings are not valid.");
  const { sheets } = detectLayout(buffer);
  const sheet = sheets.find((s) => s.name === input.sheet);
  if (!sheet) throw new Error("That sheet is not in this file.");

  const settings = { sheet: sheet.name };
  if (!(partial && input.headerRow === undefined)) {
    if (!isIndex(input.headerRow, sheet.rows.length)) {
      throw new Error("That header row is not in this file.");
    }
    settings.headerRow = input.headerRow;
  }

  if (!(partial && input.columns === undefined)) {
    const width = Math.max(0, ...sheet.rows.map((row) => row.length));
    settings.columns = {};
    for (const field of FIELDS) {
      const column = input.columns?.[field];
      if (!isIndex(column, width) && !(partial && column === null)) {
        throw new Error("Choose a column for the article, colour, size and quantity.");
      }
      settings.columns[field] = column;
    }
  }

  settings.headings = readHeadings(input.headings ?? {}, shopBrands);
  return settings;
}

/** Finds the header row and columns a saved profile describes, or null. */
function locateProfile(profile, rows) {
  const wanted = FIELDS.map((field) => profile.columnHeaders?.[field]);
  if (!wanted.every(Boolean)) return null;
  for (let headerRow = 0; headerRow < Math.min(rows.length, PROFILE_SCAN_ROWS); headerRow++) {
    const texts = rows[headerRow].map(cellText);
    if (wanted.every((header) => texts.includes(header))) {
      return {
        headerRow,
        columns: Object.fromEntries(FIELDS.map((f, i) => [f, texts.indexOf(wanted[i])])),
      };
    }
  }
  return null;
}

/** The headings rows sit under; "" when some rows have none. */
function listHeadings(parsed) {
  const unreadable = parsed.warnings.filter((warning) => warning.type === "unparseable-row");
  const used = [...parsed.rows, ...unreadable].map((row) => row.brandGroup ?? "");
  return [...new Set([...parsed.brandGroups, ...(used.includes("") ? [""] : [])])];
}

function suggestBrands(heading, shopBrands) {
  const [word] = normalizeText(heading).split(" ");
  return word ? shopBrands.filter((brand) => brand.split(" ")[0] === word) : [];
}

/** How many of a heading's rows name an article the shop has, in one article mode. */
function countKnown(buffer, layout, heading, brands, articleMode, products) {
  const headings = { [heading]: { brands, articleMode } };
  const isAllowed = brandFilter(headings);
  const known = new Set(
    products.filter((p) => isAllowed(heading, p)).map((p) => normalizeArticle(p.article))
  );
  return parseClosingStock(buffer, { ...layout, headings }).rows.filter(
    (row) => (row.brandGroup ?? "") === heading && known.has(normalizeArticle(row.article))
  ).length;
}

/**
 * Completes settings: what was sent, else a saved profile, else detection.
 *
 * @param {object} input
 * @param {object} [input.sent] - settings already checked by readSettings
 * @param {object[]} input.profiles - saved profiles
 * @param {boolean} input.allowGuess - whether guessed columns are acceptable;
 *   only while an admin is looking at them
 * @returns {{settings: object, layout: object, headings: string[], notSold: string[]}}
 *   `notSold`: headings an admin earlier marked as not in the shop
 */
function resolveSettings({ buffer, sent, products, profiles, shopBrands, allowGuess }) {
  let layout = detectLayout(buffer, sent);
  let columns = sent?.columns;
  let usedProfile = null;

  if (!columns && sent?.headerRow === undefined) {
    const { rows } = layout.sheets.find((s) => s.name === layout.sheet);
    for (const profile of profiles) {
      const found = locateProfile(profile, rows);
      if (!found) continue;
      const parsed = parseClosingStock(buffer, { sheet: layout.sheet, ...found });
      if (!listHeadings(parsed).some((h) => normalizeText(h) === profile.headingKey)) continue;
      layout = detectLayout(buffer, { sheet: layout.sheet, headerRow: found.headerRow });
      columns = found.columns;
      usedProfile = profile;
      break;
    }
  }

  if (!columns) {
    // Preview and apply give the parser's own "not a closing stock report" error.
    if (!allowGuess && !layout.isStandard) parseClosingStock(buffer);
    columns = layout.columns;
  }

  const base = { sheet: layout.sheet, headerRow: layout.headerRow, columns };
  if (!isComplete(columns)) {
    return { settings: { ...base, headings: sent?.headings || {} }, layout, headings: [], notSold: [] };
  }

  const headingNames = listHeadings(parseClosingStock(buffer, base));
  const headings = {};
  const notSold = [];
  for (const heading of headingNames) {
    if (sent?.headings && Object.hasOwn(sent.headings, heading)) {
      headings[heading] = sent.headings[heading];
      continue;
    }
    // "" is shared by every file without headings, so it also needs its headers.
    const profile = heading === ""
      ? usedProfile?.headingKey === "" && usedProfile
      : profiles.find((p) => p.headingKey === normalizeText(heading));
    const saved = (profile?.brands || []).filter((brand) => shopBrands.includes(brand));
    // Saved with no brand means "not in my shop", which is an answer to keep;
    // saved brands that have since vanished are not.
    const isNotSold = Boolean(profile) && profile.brands.length === 0;
    if (isNotSold) notSold.push(heading);
    const brands = saved.length > 0 || isNotSold ? saved : suggestBrands(heading, shopBrands);
    const count = (mode) => countKnown(buffer, base, heading, brands, mode, products);
    const articleMode =
      profile?.articleMode || (count("number") > count("name-number") ? "number" : "name-number");
    headings[heading] = { brands, articleMode };
  }
  return { settings: { ...base, headings }, layout, headings: headingNames, notSold };
}

/** Header texts for saving a profile, or undefined when they cannot identify the columns. */
function columnHeadersFor(columns, headers) {
  if (!Array.isArray(headers) || !headers.every((h) => typeof h === "string")) return undefined;
  const texts = FIELDS.map((field) => cellText(headers[columns?.[field]]));
  const isUsable = texts.every(
    (header) => header && header.length <= 200 && headers.filter((h) => cellText(h) === header).length === 1
  );
  return isUsable ? Object.fromEntries(FIELDS.map((f, i) => [f, texts[i]])) : undefined;
}

module.exports = { listShopBrands, readHeadings, readSettings, resolveSettings, columnHeadersFor };
