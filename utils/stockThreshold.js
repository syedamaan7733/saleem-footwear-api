/**
 * Customer-facing stock threshold.
 *
 * A colour (or size) with this many pairs or fewer is shown to customers as
 * out of stock. Admins still see the real quantity in colorsStock[].qty /
 * totalQty — only the inStock flags follow this rule.
 */
const CUSTOMER_MIN_STOCK = 6;

/** true when qty is strictly above the customer threshold. */
function isCustomerInStock(qty) {
  const n = Number(qty);
  return Number.isFinite(n) && n > CUSTOMER_MIN_STOCK;
}

module.exports = { CUSTOMER_MIN_STOCK, isCustomerInStock };
