/**
 * Pricing rules for cart lines.
 *
 * Product.price is the price of ONE PAIR. Customers order in sets, and one set
 * is always 6 pairs ("Pair of 6"). CartItem.quantity counts sets, so a line
 * costs  price x 6 x quantity.
 */
const PAIRS_PER_SET = 6;

/** Price of `sets` sets of a product whose per-pair price is `pairPrice`. */
function linePrice(pairPrice, sets) {
  const price = Number(pairPrice) || 0;
  const qty = Number(sets) || 0;
  return Math.round(price * PAIRS_PER_SET * qty * 100) / 100;
}

/**
 * Recompute every line price and the cart totals from the current product
 * prices. Expects `cart.items[].productId` to be populated; lines whose
 * product no longer exists keep their stored price.
 * Mutates `cart`; returns true if anything changed.
 */
function repriceCart(cart) {
  let changed = false;
  for (const item of cart.items) {
    const product = item.productId;
    if (!product || typeof product !== "object" || product.price === undefined) continue;
    const next = linePrice(product.price, item.quantity);
    if (item.price !== next) {
      item.price = next;
      changed = true;
    }
  }
  const totalPrice = Math.round(cart.items.reduce((t, i) => t + (i.price || 0), 0) * 100) / 100;
  const totalItems = cart.items.reduce((t, i) => t + (i.quantity || 0), 0);
  if (cart.totalPrice !== totalPrice || cart.totalItems !== totalItems) {
    cart.totalPrice = totalPrice;
    cart.totalItems = totalItems;
    changed = true;
  }
  return changed;
}

module.exports = { PAIRS_PER_SET, linePrice, repriceCart };
