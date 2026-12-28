const { StatusCodes } = require("http-status-codes");
const CustomError = require("../errors");
const Product = require("../models/Product");
const StockImportRun = require("../models/StockImportRun");
const parseClosingStock = require("../utils/closingStock/parseClosingStock");
const buildPlan = require("../utils/closingStock/buildPlan");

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

/** Reads the upload and works out what it would change. Writes nothing. */
async function planImport(req) {
  const buffer = requireFile(req);
  const settings = undefined;
  const parsed = readWorkbook(() => parseClosingStock(buffer, settings));
  const products = await loadProducts();
  return { parsed, settings, plan: buildPlan({ parsed, products, settings }) };
}

/**
 * POST /api/v1/stock-import/preview
 *
 * Reports exactly what an apply step would change. Writes nothing.
 */
const previewStockImport = async (req, res) => {
  const { parsed, plan } = await planImport(req);
  const { changes, bulkOps, ...report } = plan;

  res.status(StatusCodes.OK).json({
    reportDate: parsed.reportDate,
    brandGroups: parsed.brandGroups,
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
    settings,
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

module.exports = { previewStockImport, applyStockImport };
