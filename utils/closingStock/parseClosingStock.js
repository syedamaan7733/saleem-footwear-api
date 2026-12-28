const { readSheets, isStandardHeader, cellText } = require("./detectLayout");
const { readCells } = require("./readDescription");

const STANDARD_COLUMNS = { article: 1, color: 1, size: 1, qty: 2 };

/** Report date line, e.g. "CLOSING STOCK AS ON 26/11/2026". */
const REPORT_DATE_RE = /CLOSING STOCK AS ON\s+(\d{2})\/(\d{2})\/(\d{4})/i;

/** A quantity cell holding only dashes means the item has no stock. */
const EMPTY_STOCK_RE = /^[-\u2010-\u2015\u2212]+$/;

const SERIAL_HEADER_RE = /^(s(r|l)?\.?\s*no\.?|serial.*)$/i;
const TOTAL_RE = /^((grand|sub)[\s-]*)?total\s*:?$/i;

const CAUSE_TEXT = {
  "no-size": "No size was found in this row, so it was skipped.",
  "no-article": "No article number was found in this row, so it was skipped.",
  "no-color": "No colour was found in this row, so it was skipped.",
  "bad-quantity": "Could not read a quantity for this row, so it was skipped.",
};

/**
 * Quantities arrive as numbers or padded strings (e.g. "        -6"). A dash is
 * MARG's way of printing zero; a blank cell is unknown, never zero.
 * @returns {number} NaN when unreadable
 */
function toQuantity(raw) {
  if (typeof raw === "number") return raw;
  const text = cellText(raw);
  if (text === "") return NaN;
  if (EMPTY_STOCK_RE.test(text)) return 0;
  return Number(text.replace(/,/g, ""));
}

function toSerial(raw) {
  if (typeof raw === "number") return raw;
  const match = String(raw ?? "").match(/^\s*(\d+)\s*\.?\s*$/);
  return match ? Number(match[1]) : null;
}

function findMissingSerials(serials) {
  const seen = new Set(serials);
  const missing = [];
  const last = serials.reduce((a, b) => Math.max(a, b), 0);
  // A stray huge number in the serial column is not a list of missing rows.
  if (last > serials.length * 2 + 100) return missing;
  for (let n = 1; n < last; n++) if (!seen.has(n)) missing.push(n);
  return missing;
}

function chooseSheet(sheets, settings) {
  if (settings) {
    const sheet = sheets.find((s) => s.name === settings.sheet);
    if (!sheet) throw new Error(`The sheet "${settings.sheet}" is not in this file.`);
    return { rows: sheet.rows, headerRow: settings.headerRow, columns: settings.columns };
  }
  const { rows } = sheets[0];
  const headerRow = rows.findIndex(isStandardHeader);
  if (headerRow === -1) {
    throw new Error(
      "This file does not look like a closing stock report: the expected header row (S.No., Description, Total Stock, Unit) was not found."
    );
  }
  return { rows, headerRow, columns: STANDARD_COLUMNS };
}

/**
 * Parses a closing-stock workbook into structured rows. Pure: no database or HTTP.
 *
 * @param {Buffer} buffer - raw workbook bytes
 * @param {object} [settings] - which sheet, header row and columns to read, and how
 *   each heading writes its articles. Omitted: the standard MARG layout.
 */
function parseClosingStock(buffer, settings) {
  const { rows: data, headerRow, columns } = chooseSheet(readSheets(buffer), settings);
  const headerKey = JSON.stringify((data[headerRow] || []).map(cellText));
  const serialColumn = (data[headerRow] || []).findIndex((c) => SERIAL_HEADER_RE.test(cellText(c)));

  // A lone line of text after data is either a new brand heading or page chrome
  // (company name, date line, ...). Chrome is always followed by a reprinted
  // header, so the line only becomes the heading if data comes first.
  let dataSeenSinceHeader = false;
  let pendingHeading = null;
  let reportDate = null;
  let currentBrandGroup = null;
  let printedTotal = null;
  const serials = [];
  const brandGroups = [];
  const rows = [];
  const warnings = [];

  const startBrandGroup = (heading) => {
    currentBrandGroup = heading;
    if (!brandGroups.includes(heading)) brandGroups.push(heading);
  };

  data.forEach((row, index) => {
    if (index >= headerRow && JSON.stringify(row.map(cellText)) === headerKey) {
      dataSeenSinceHeader = false;
      pendingHeading = null;
      return;
    }

    const filled = row.filter((cell) => cellText(cell) !== "");
    if (filled.length === 0) return;

    if (!reportDate) {
      const date = filled.length === 1 && cellText(filled[0]).match(REPORT_DATE_RE);
      if (date) {
        reportDate = new Date(Date.UTC(Number(date[3]), Number(date[2]) - 1, Number(date[1])));
        return;
      }
    }
    if (index < headerRow) return;

    if (filled.some((cell) => TOTAL_RE.test(cellText(cell)))) {
      const total = toQuantity(row[columns.qty]);
      if (!Number.isNaN(total)) printedTotal = total;
      return;
    }

    const serial = serialColumn === -1 ? null : toSerial(row[serialColumn]);
    const cells = {
      article: row[columns.article],
      color: row[columns.color],
      size: row[columns.size],
    };
    const readRow = (heading) =>
      readCells(cells, {
        columns,
        articleMode: settings?.headings?.[heading ?? ""]?.articleMode || "name-number",
      });
    const qty = toQuantity(row[columns.qty]);

    // Anything that looks like stock must be read or reported, never dropped:
    // a row lost silently would have its colour cleared as missing.
    const isData =
      serial !== null ||
      !Number.isNaN(qty) ||
      !readRow(currentBrandGroup).error ||
      (serialColumn === -1 && filled.length > 1 && cellText(row[columns.article]) !== "");

    if (!isData) {
      if (filled.length === 1) {
        const heading = cellText(filled[0]);
        if (dataSeenSinceHeader) pendingHeading = heading;
        else startBrandGroup(heading);
      }
      return;
    }

    if (pendingHeading !== null) {
      startBrandGroup(pendingHeading);
      pendingHeading = null;
    }
    dataSeenSinceHeader = true;
    if (serial !== null) serials.push(serial);
    const lineNo = serial ?? index + 1;
    const description = [...new Set([columns.article, columns.color, columns.size])]
      .map((column) => String(row[column] ?? ""))
      .join(" | ");

    const parsed = readRow(currentBrandGroup);
    const cause = parsed.error || (Number.isNaN(qty) ? "bad-quantity" : null);
    if (cause) {
      warnings.push({
        type: "unparseable-row",
        cause,
        lineNo,
        description,
        brandGroup: currentBrandGroup,
        detail: CAUSE_TEXT[cause],
      });
      return;
    }

    if (qty < 0) {
      warnings.push({
        type: "negative-quantity",
        lineNo,
        description,
        detail: `Quantity is negative (${qty}). Please confirm this with the inventory team.`,
      });
    }

    rows.push({ lineNo, description, ...parsed, qty, brandGroup: currentBrandGroup });
  });

  return {
    reportDate,
    brandGroups,
    rows,
    warnings,
    fileCheck: {
      printedTotal,
      sum: rows.reduce((total, row) => total + row.qty, 0),
      missingSerials: findMissingSerials(serials),
    },
  };
}

module.exports = parseClosingStock;
