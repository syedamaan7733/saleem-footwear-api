const router = require("express").Router();
const multer = require("multer");

const {
  inspectStockImport,
  saveProfiles,
  saveChoices,
  previewStockImport,
  applyStockImport,
} = require("../controllers/stockImportController");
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
  "/inspect",
  [authenticateUser, authorizePermission("admin"), upload.single("file")],
  inspectStockImport
);

router.put("/profiles", [authenticateUser, authorizePermission("admin")], saveProfiles);

router.put("/choices", [authenticateUser, authorizePermission("admin")], saveChoices);

router.post(
  "/preview",
  [authenticateUser, authorizePermission("admin"), upload.single("file")],
  previewStockImport
);

router.post(
  "/apply",
  [authenticateUser, authorizePermission("admin"), upload.single("file")],
  applyStockImport
);

module.exports = router;
