const xlsx = require("xlsx");
const { totalQtyOf } = require("./productFilters");

const PRODUCT_HEADERS = [
  "Article",
  "Brand",
  "Category",
  "Gender",
  "Material",
  "Price",
  "Colours",
  "Status",
  "Total Qty",
  "Created",
];

const STOCK_HEADERS = ["Article", "Brand", "Category", "Colour", "Size", "Qty", "Status"];

const toPlain = (p) => (typeof p?.toObject === "function" ? p.toObject() : p);

/** Colour names, whether `colors` is a Mongoose Map or a plain object. */
function colourNames(product) {
  const colors = product.colors;
  if (!colors) return [];
  if (colors instanceof Map) return [...colors.keys()];
  return Object.keys(colors);
}

const statusLabel = (inStock) => (inStock ? "In stock" : "Out of stock");

const fmtDate = (d) => (d ? new Date(d).toISOString().slice(0, 10) : "");

function productRows(products) {
  return products.map((raw) => {
    const p = toPlain(raw);
    return [
      p.article ?? "",
      p.brand ?? "",
      p.category ?? "",
      p.gender ?? "",
      p.material ?? "",
      typeof p.price === "number" ? p.price : "",
      colourNames(p).join(", "),
      statusLabel(p.inStock),
      totalQtyOf(p),
      fmtDate(p.createdAt),
    ];
  });
}

function stockRows(products) {
  const rows = [];
  for (const raw of products) {
    const p = toPlain(raw);
    const base = [p.article ?? "", p.brand ?? "", p.category ?? ""];
    const stock = p.colorsStock || [];
    if (stock.length === 0) {
      rows.push([...base, "", "", 0, statusLabel(p.inStock)]);
      continue;
    }
    for (const c of stock) {
      const sizes = c.sizes || [];
      if (sizes.length === 0) {
        rows.push([...base, c.color, "", Number(c.qty) || 0, statusLabel(c.inStock)]);
        continue;
      }
      for (const s of sizes) {
        rows.push([
          ...base,
          c.color,
          s.size ?? "",
          Number(s.qty) || 0,
          statusLabel(s.inStock ?? (Number(s.qty) || 0) > 0),
        ]);
      }
    }
  }
  return rows;
}

function sheetFrom(headers, rows, widths) {
  const ws = xlsx.utils.aoa_to_sheet([headers, ...rows]);
  ws["!cols"] = widths.map((wch) => ({ wch }));
  ws["!autofilter"] = {
    ref: xlsx.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: headers.length - 1 } }),
  };
  return ws;
}

/**
 * Build the export workbook for a list of products (docs or plain objects).
 * @returns {import("xlsx").WorkBook}
 */
function buildProductWorkbook(products) {
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(
    wb,
    sheetFrom(PRODUCT_HEADERS, productRows(products), [16, 16, 16, 10, 14, 10, 32, 13, 10, 12]),
    "Products"
  );
  xlsx.utils.book_append_sheet(
    wb,
    sheetFrom(STOCK_HEADERS, stockRows(products), [16, 16, 16, 16, 8, 8, 13]),
    "Stock"
  );
  return wb;
}

module.exports = { buildProductWorkbook, PRODUCT_HEADERS, STOCK_HEADERS };
