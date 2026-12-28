const { StatusCodes } = require("http-status-codes");
const CustomError = require("../errors");
const Product = require("../models/Product");
const StockImportRun = require("../models/StockImportRun");
const StockImportProfile = require("../models/StockImportProfile");
const StockImportChoice = require("../models/StockImportChoice");

const SAMPLE_ROWS = 10;
const SAMPLE_FAILURES = 5;
const HEADER_CHOICES = 40;
const parseClosingStock = require("../utils/closingStock/parseClosingStock");
const buildPlan = require("../utils/closingStock/buildPlan");
const { cellText, readSheets } = require("../utils/closingStock/detectLayout");
const { normalizeArticle, brandFilter } = require("../utils/closingStock/catalog");
const { normalizeText } = require("../utils/closingStock/choiceKey");
const { readChoices, toLookup } = require("../utils/closingStock/importChoices");
const {
  listShopBrands,
  readHeadings,
  readSettings,
  resolveSettings,
  columnHeadersFor,
} = require("../utils/closingStock/importSettings");

function requireFile(req) {
  if (!req.file) {
    throw new CustomError.BadRequestError(
      "Please upload the closing-stock file as 'file'."
    );
  }
  return req.file.buffer;
}

/**
 * Runs something that reads the workbook. Anything it throws - a missing
 * header, or a file that isn't a spreadsheet at all - means this upload, not
 * the server. Always a 400.
 */
function readWorkbook(read) {
  try {
    return read();
  } catch (error) {
    throw new CustomError.BadRequestError(
      `Could not read this file as a closing-stock workbook: ${error.message}`
    );
  }
}

const loadProducts = () =>
  Product.find({}).select("article brand colors colorsStock itemSet").lean();

/** Runs a check on client input whose errors are the client's to fix. */
function checkInput(check) {
  try {
    return check();
  } catch (error) {
    throw new CustomError.BadRequestError(error.message);
  }
}

/** Works out how to read the upload: sent settings, a saved profile, or detection. */
async function readUpload(req, { allowGuess }) {
  const buffer = requireFile(req);
  const [products, profiles] = await Promise.all([
    loadProducts(),
    StockImportProfile.find({}).lean(),
  ]);
  const shopBrands = listShopBrands(products);
  readWorkbook(() => readSheets(buffer));

  const sent = req.body?.settings
    ? checkInput(() =>
        readSettings(JSON.parse(req.body.settings), buffer, shopBrands, { partial: allowGuess })
      )
    : undefined;
  const resolved = readWorkbook(() =>
    resolveSettings({ buffer, sent, products, profiles, shopBrands, allowGuess })
  );
  return { buffer, products, shopBrands, ...resolved };
}

/** Reads the upload and works out what it would change. Writes nothing. */
async function planImport(req) {
  const [{ buffer, products, settings }, choiceDocs] = await Promise.all([
    readUpload(req, { allowGuess: false }),
    StockImportChoice.find({}).lean(),
  ]);
  const parsed = readWorkbook(() => parseClosingStock(buffer, settings));
  const plan = buildPlan({ parsed, products, settings, choices: toLookup(choiceDocs) });
  return { parsed, settings, plan, products, choiceDocs };
}

/** The remembered choices this file relied on, so a wrong one can be undone. */
function listRemembered(usedChoices, docs, products) {
  const used = { color: usedChoices.colors, closeSize: usedChoices.closeSizes };
  return docs
    .filter((doc) => used[doc.kind]?.has(doc.key))
    .map(({ kind, parts, value }) => ({
      kind,
      ...parts,
      ...(kind === "closeSize" && {
        article: products.find((product) => String(product._id) === parts.productId)?.article,
      }),
      value,
    }));
}

/**
 * POST /api/v1/stock-import/inspect
 *
 * Describes the upload's columns and shows how rows would be read with the
 * sent or suggested settings. Writes nothing.
 */
const inspectStockImport = async (req, res) => {
  const { buffer, products, shopBrands, settings, layout, headings, notSold } = await readUpload(req, {
    allowGuess: true,
  });
  const report = { sample: [], readCount: 0, rowCount: 0, matchedRows: 0 };

  if (headings.length > 0) {
    const parsed = readWorkbook(() => parseClosingStock(buffer, settings));
    const isAllowed = brandFilter(settings.headings);
    const isInShop = (row) =>
      products.some(
        (product) =>
          normalizeArticle(product.article) === normalizeArticle(row.article) &&
          isAllowed(row.brandGroup, product)
      );
    const failed = parsed.warnings
      .filter((warning) => warning.type === "unparseable-row")
      .map(({ lineNo, description, detail }) => ({ lineNo, description, error: detail }));
    const shownFailures = failed.slice(0, SAMPLE_FAILURES);
    report.sample = [
      ...shownFailures,
      ...parsed.rows
        .slice(0, SAMPLE_ROWS - shownFailures.length)
        .map((row) => ({ ...row, inShop: isInShop(row) })),
    ];
    report.readCount = parsed.rows.length;
    report.rowCount = parsed.rows.length + failed.length;
    report.matchedRows = parsed.rows.filter(isInShop).length;
  }

  const { rows } = layout.sheets.find((sheet) => sheet.name === layout.sheet);
  res.status(StatusCodes.OK).json({
    sheets: layout.sheets.map((sheet) => sheet.name),
    headers: layout.headers,
    headerChoices: rows
      .slice(0, HEADER_CHOICES)
      .map((row, index) => ({ index, text: row.map(cellText).filter(Boolean).join(" | ") }))
      .filter((choice) => choice.text),
    headings,
    notSold,
    settings,
    shopBrands,
    ...report,
  });
};

/** PUT /api/v1/stock-import/profiles - remembers how each heading's files are read. */
const saveProfiles = async (req, res) => {
  const shopBrands = listShopBrands(await loadProducts());
  const headings = checkInput(() => readHeadings(req.body?.settings?.headings, shopBrands));
  const columnHeaders = columnHeadersFor(req.body.settings.columns, req.body.headers);

  await Promise.all(
    Object.entries(headings).map(([heading, { brands, articleMode }]) =>
      StockImportProfile.updateOne(
        { headingKey: normalizeText(heading) },
        {
          $set: { brands, articleMode, ...(columnHeaders && { columnHeaders }) },
          ...(!columnHeaders && { $unset: { columnHeaders: 1 } }),
        },
        { upsert: true }
      )
    )
  );
  res.status(StatusCodes.OK).json({ saved: Object.keys(headings).length });
};

/** PUT /api/v1/stock-import/choices - remembers answers; a null value forgets one. */
const saveChoices = async (req, res) => {
  const choices = checkInput(() => readChoices(req.body?.choices));
  await StockImportChoice.bulkWrite(
    choices.map(({ kind, key, parts, value }) =>
      value === null
        ? { deleteOne: { filter: { kind, key } } }
        : { updateOne: { filter: { kind, key }, update: { $set: { parts, value } }, upsert: true } }
    )
  );
  res.status(StatusCodes.OK).json({ saved: choices.length });
};

/**
 * POST /api/v1/stock-import/preview
 *
 * Reports exactly what an apply step would change. Writes nothing.
 */
const previewStockImport = async (req, res) => {
  const { parsed, settings, plan, products, choiceDocs } = await planImport(req);
  const { changes, bulkOps, usedChoices, ...report } = plan;

  res.status(StatusCodes.OK).json({
    reportDate: parsed.reportDate,
    brandGroups: parsed.brandGroups,
    settings,
    remembered: listRemembered(usedChoices, choiceDocs, products),
    ...report,
    changes: changes.filter((change) => change.reason === "row"),
    wrongSize: changes.filter((change) => change.reason === "wrong-size"),
  });
};

/**
 * POST /api/v1/stock-import/apply
 *
 * Re-reads the uploaded workbook (never trusting a client-supplied diff),
 * writes the resulting per-colour stock onto the catalog, and persists a
 * StockImportRun recording what changed.
 */
const applyStockImport = async (req, res) => {
  const { parsed, settings, plan } = await planImport(req);
  const { changes, counts, blockedRows, bulkOps, sweepSkipped } = plan;

  const warnings = plan.warnings.map((warning) => JSON.stringify(warning));
  if (sweepSkipped) {
    // Surfaced to the admin so it's clear why nothing was swept, not just
    // that the swept count happens to be zero.
    warnings.unshift(
      `Out-of-stock sweep skipped: ${counts.unparseableRows} row(s) in this file could not be parsed, so no article's absent colours could be safely cleared.`
    );
  }

  // Persisted with the full computed plan *before* the write runs: a
  // timeout, an Atlas blip or one failing op partway through bulkWrite still
  // leaves an audit record of exactly what this run intended to change,
  // rather than no record at all. Marked "applied" only once the write
  // actually completes; a crash in between leaves it "pending" so the admin
  // can tell the catalog may be partly written.
  const run = await StockImportRun.create({
    fileName: req.file.originalname,
    reportDate: parsed.reportDate,
    appliedBy: req.user.userId,
    settings: {
      ...settings,
      // A list, because headings are file text and may not be valid field names.
      headings: Object.entries(settings.headings).map(([heading, value]) => ({ heading, ...value })),
    },
    counts,
    changes,
    warnings,
    status: "pending",
  });

  try {
    if (bulkOps.length > 0) {
      await Product.bulkWrite(bulkOps);
    }
    run.status = "applied";
    await run.save();
  } catch (error) {
    run.status = "failed";
    run.error = error.message;
    await run.save();
    throw error;
  }

  res.status(StatusCodes.CREATED).json({
    runId: run._id,
    counts,
    changes,
    blockedRows,
    warnings,
    sweepSkipped,
  });
};

module.exports = {
  inspectStockImport,
  saveProfiles,
  saveChoices,
  previewStockImport,
  applyStockImport,
};
