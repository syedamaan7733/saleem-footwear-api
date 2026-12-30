const { StatusCodes } = require("http-status-codes");
const CustomError = require("../errors");
const BrandImage = require("../models/BrandImage");
const { uploadToCloudinary } = require("../utils/cloudinaryUpload");

/** GET /api/v1/brand-images — every configured brand image. */
const getBrandImages = async (req, res) => {
  const images = await BrandImage.find({}).sort({ brand: 1 }).select("brand imageUrl updatedAt");
  res.status(StatusCodes.OK).json({ count: images.length, images });
};

/**
 * PUT /api/v1/brand-images/:brand — set (or replace) a brand's image.
 * Accepts a multipart `image` file, or an `imageUrl` in the body.
 */
const setBrandImage = async (req, res) => {
  const brand = String(req.params.brand ?? "").trim();
  if (!brand) throw new CustomError.BadRequestError("Please provide a brand.");

  let imageUrl = typeof req.body?.imageUrl === "string" ? req.body.imageUrl.trim() : "";
  if (req.file) imageUrl = await uploadToCloudinary(req.file);
  if (!imageUrl) throw new CustomError.BadRequestError("Please upload an image.");

  const image = await BrandImage.findOneAndUpdate(
    { key: BrandImage.keyFor(brand) },
    { key: BrandImage.keyFor(brand), brand, imageUrl },
    { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
  );
  res.status(StatusCodes.OK).json({ image });
};

/** DELETE /api/v1/brand-images/:brand — revert to the newest product's photo. */
const deleteBrandImage = async (req, res) => {
  await BrandImage.deleteOne({ key: BrandImage.keyFor(req.params.brand) });
  res.status(StatusCodes.OK).json({ success: true });
};

module.exports = { getBrandImages, setBrandImage, deleteBrandImage };
