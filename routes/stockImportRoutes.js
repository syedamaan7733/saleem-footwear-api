const router = require("express").Router();
const multer = require("multer");

const { previewStockImport } = require("../controllers/stockImportController");
const {
  authenticateUser,
  authorizePermission,
} = require("../middleware/authentication");

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

/**
 * Stock Import Routes
 *
 * Base path: /api/v1/stock-import
 */
router.post(
  "/preview",
  [authenticateUser, authorizePermission("admin"), upload.single("file")],
  previewStockImport
);

module.exports = router;
