const xlsx = require("xlsx");

/** Header cells of the MARG ERP closing-stock report, in column order. */
const STANDARD_HEADER = ["S.No.", "Description", "Total Stock", "Unit"];

const HEADER_SCAN_ROWS = 40;

const HEADER_WORDS = {
  article: /description|item|article|product/i,
  color: /colou?r|shade/i,
  size: /size/i,
  qty: /stock|qty|quantity|pairs/i,
};

const cellText = (cell) => String(cell ?? "").trim();

const isStandardHeader = (row) =>
  STANDARD_HEADER.every((text, index) => cellText(row?.[index]) === text);

/** One request reads the same upload several times; parse the workbook once. */
const sheetCache = new WeakMap();

/** @returns {Array<{name: string, rows: unknown[][]}>} every sheet, from its first row. */
function readSheets(buffer) {
  if (sheetCache.has(buffer)) return sheetCache.get(buffer);
  const workbook = xlsx.read(buffer, { type: "buffer" });
  const sheets = workbook.SheetNames.map((name) => ({
    name,
    rows: xlsx.utils.sheet_to_json(workbook.Sheets[name], {
      header: 1, raw: true, defval: "", range: 0, blankrows: true,
    }),
  }));
  sheetCache.set(buffer, sheets);
  return sheets;
}

/** Column guesses from header words. Article text usually carries colour and size too. */
function guessColumns(headers) {
  const columns = {};
  for (const [field, words] of Object.entries(HEADER_WORDS)) {
    const index = headers.findIndex((header) => words.test(header));
    columns[field] = index === -1 ? null : index;
  }
  if (columns.color === null) columns.color = columns.article;
  if (columns.size === null) columns.size = columns.article;
  return columns;
}

function guessHeaderRow(rows) {
  const scanned = rows.slice(0, HEADER_SCAN_ROWS);
  const standard = scanned.findIndex(isStandardHeader);
  if (standard !== -1) return standard;
  const guess = scanned.findIndex((row) => {
    const texts = row.map(cellText);
    return Object.values(HEADER_WORDS).filter((words) => texts.some((t) => words.test(t))).length >= 2;
  });
  return Math.max(guess, 0);
}

/**
 * Describes a workbook's layout. `chosen` pins the sheet and/or header row the
 * admin picked; everything else is a guess they can correct.
 */
function detectLayout(buffer, chosen = {}) {
  const sheets = readSheets(buffer);
  const sheet = sheets.find((s) => s.name === chosen.sheet) || sheets[0];
  const headerRow = chosen.headerRow ?? guessHeaderRow(sheet.rows);
  const headers = (sheet.rows[headerRow] || []).map(cellText);
  return {
    sheets,
    sheet: sheet.name,
    headerRow,
    headers,
    columns: guessColumns(headers),
    isStandard: isStandardHeader(sheet.rows[headerRow]),
  };
}

module.exports = { detectLayout, readSheets, isStandardHeader, cellText };
