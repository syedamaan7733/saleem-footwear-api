const xlsx = require("xlsx");

/** Expected header cells for the MARG ERP closing-stock report, in column order. */
const EXPECTED_HEADER = ["S.No.", "Description", "Total Stock", "Unit"];

/**
 * Known report chrome that can sit on its own line (non-empty first cell, all
 * other cells blank) but is not a brand-group heading. These repeat on every
 * printed page of the report, so they must be recognised wherever they occur,
 * not just in the opening preamble.
 */
const CHROME_PATTERNS = [
  /^SF ENTERPRISES$/i,
  /^Phone\s*:/i,
  /^GSTIN\s*:/i,
  /^CLOSING STOCK AS ON\b/i,
  /^TOTAL$/i,
  /MARG ERP/i,
];

/** Trailing size range, e.g. "(6X10)" or "(11X12)". */
const SIZE_RE = /\(\s*(\d+X\d+)\s*\)\s*$/i;

/** Condition/handling markers, whether spaced or glued to the preceding word. */
const MARKER_RE = /\s*\((?:R|B|\+|BX)\)/gi;

/** Optional letter prefix, the article number, and the remaining colour text. */
const ARTICLE_RE = /^(?:([A-Z]+)\s+)?(\d+)\s+(.*)$/;

/** Report date line, e.g. "CLOSING STOCK AS ON 26/11/2026". */
const REPORT_DATE_RE = /CLOSING STOCK AS ON\s+(\d{2})\/(\d{2})\/(\d{4})/i;

/**
 * @param {Array<unknown>} row
 * @returns {boolean} true if this is the column-header row for a report page.
 */
function isHeaderRow(row) {
  return (
    String(row[0] ?? "").trim() === EXPECTED_HEADER[0] &&
    String(row[1] ?? "").trim() === EXPECTED_HEADER[1] &&
    String(row[2] ?? "").trim() === EXPECTED_HEADER[2] &&
    String(row[3] ?? "").trim() === EXPECTED_HEADER[3]
  );
}

/**
 * @param {string} text - trimmed single-cell line
 * @returns {boolean} true if this line is known report chrome rather than a brand group.
 */
function isChromeText(text) {
  return CHROME_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * Coerces a "Total Stock" cell to a number. Values arrive either as native
 * numbers or as whitespace-padded strings (e.g. "        -6").
 * @param {unknown} raw
 * @returns {number}
 */
function toQuantity(raw) {
  if (typeof raw === "number") return raw;
  if (typeof raw === "string") return Number(raw.trim());
  return NaN;
}

/**
 * Splits a raw description cell into article, colour code and size.
 * @param {string} raw
 * @returns {{ article: string, colorCode: string, size: string } | null} null if unparseable.
 */
function parseDescription(raw) {
  let text = String(raw).trim();

  const sizeMatch = text.match(SIZE_RE);
  if (!sizeMatch) return null;
  const size = sizeMatch[1].toUpperCase();
  text = text.slice(0, sizeMatch.index).trim();

  text = text.replace(MARKER_RE, "").trim();

  const articleMatch = text.match(ARTICLE_RE);
  if (!articleMatch) return null;

  const [, prefix, number, colour] = articleMatch;
  const colorCode = colour.trim();
  if (!colorCode) return null;

  const article = `${prefix || ""}${number}`.toUpperCase();

  return { article, colorCode, size };
}

/**
 * Parses a MARG ERP closing-stock workbook buffer (legacy .xls) into structured rows.
 * Pure function: no I/O, no Express/HTTP concerns.
 *
 * @param {Buffer} buffer - raw workbook bytes
 * @returns {{
 *   reportDate: Date|null,
 *   brandGroups: string[],
 *   rows: Array<{ lineNo: number, description: string, article: string, colorCode: string, size: string, qty: number, brandGroup: string|null }>,
 *   warnings: Array<{ type: "negative-quantity"|"unparseable-row", description: string, detail: string }>
 * }}
 */
function parseClosingStock(buffer) {
  const workbook = xlsx.read(buffer, { type: "buffer" });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const data = xlsx.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: "" });

  let seenHeader = false;
  let reportDate = null;
  let currentBrandGroup = null;
  const brandGroups = [];
  const rows = [];
  const warnings = [];

  for (const row of data) {
    if (isHeaderRow(row)) {
      seenHeader = true;
      continue;
    }

    const first = row[0];

    if (typeof first === "number") {
      const rawDescription = String(row[1] ?? "");
      const parsed = parseDescription(rawDescription);

      if (!parsed) {
        warnings.push({
          type: "unparseable-row",
          description: rawDescription,
          detail: "Could not read the article, colour and size from this row, so it was skipped.",
        });
        continue;
      }

      const qty = toQuantity(row[2]);
      if (Number.isNaN(qty)) {
        warnings.push({
          type: "unparseable-row",
          description: rawDescription,
          detail: "Could not read a quantity for this row, so it was skipped.",
        });
        continue;
      }

      if (qty < 0) {
        warnings.push({
          type: "negative-quantity",
          description: rawDescription,
          detail: `Quantity is negative (${qty}). Please confirm this with the inventory team.`,
        });
      }

      rows.push({
        lineNo: first,
        description: rawDescription,
        article: parsed.article,
        colorCode: parsed.colorCode,
        size: parsed.size,
        qty,
        brandGroup: currentBrandGroup,
      });
      continue;
    }

    if (typeof first !== "string" || first.trim() === "") {
      continue;
    }

    const text = first.trim();
    const restIsBlank = row.slice(1).every((cell) => String(cell ?? "").trim() === "");

    if (!restIsBlank) {
      continue; // some other chrome line we don't need, e.g. "Page No..2"
    }

    if (!reportDate) {
      const dateMatch = text.match(REPORT_DATE_RE);
      if (dateMatch) {
        const [, day, month, year] = dateMatch;
        reportDate = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
      }
    }

    if (!seenHeader || isChromeText(text)) {
      continue; // preamble before the first page header, or known report chrome
    }

    currentBrandGroup = text;
    if (!brandGroups.includes(text)) {
      brandGroups.push(text);
    }
  }

  if (!seenHeader) {
    throw new Error(
      "This file does not look like a closing stock report: the expected header row (S.No., Description, Total Stock, Unit) was not found."
    );
  }

  return { reportDate, brandGroups, rows, warnings };
}

module.exports = parseClosingStock;
