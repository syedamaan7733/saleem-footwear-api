const router = require("express").Router();

const {
  createProduct,
  getAllProducts,
  exportProducts,
  getFilterOptions,
  getBrandShowcase,
  getSingleProduct,
  updateProduct,
  deleteProduct,
  searchBrand,
  searchMaterial,
  searchArticle,
} = require("../controllers/productController");

const {
  authenticateUser,
  authorizePermission,
  optionalAuth,
} = require("../middleware/authentication");

/**
 * Product Routes
 * 
 * Base path: /api/v1/products
 */

// Main product CRUD routes
router
  .route("/")
  .post([authenticateUser, authorizePermission("admin")], createProduct)
  // Public, but signed-in admins unlock qty filters/sorting (optionalAuth).
  .get(optionalAuth, getAllProducts);

// Filter routes (must come before /:id to avoid conflicts)
router.route("/filters").get(getFilterOptions);
router.route("/brand-showcase").get(getBrandShowcase);
router
  .route("/export")
  .get([authenticateUser, authorizePermission("admin")], exportProducts);
router.route("/brands").get(searchBrand);
router.route("/materials").get(searchMaterial);
router.route("/article").get(searchArticle);

// Single product routes
router
  .route("/:id")
  .get(getSingleProduct)
  .patch([authenticateUser, authorizePermission("admin")], updateProduct)
  .delete(deleteProduct);

module.exports = router;
