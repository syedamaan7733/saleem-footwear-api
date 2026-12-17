const multer = require("multer");
const router = require("express").Router();

const {
  getBrandImages,
  setBrandImage,
  deleteBrandImage,
} = require("../controllers/brandImageController");
const {
  authenticateUser,
  authorizePermission,
} = require("../middleware/authentication");

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
});

const adminOnly = [authenticateUser, authorizePermission("admin")];

router.route("/").get(getBrandImages);
router
  .route("/:brand")
  .put(adminOnly, upload.single("image"), setBrandImage)
  .delete(adminOnly, deleteBrandImage);

module.exports = router;
