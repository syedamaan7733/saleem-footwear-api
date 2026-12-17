const Product = require("../models/Product");
const BrandImage = require("../models/BrandImage");
const { StatusCodes } = require("http-status-codes");
const CustomError = require("../errors");
const { resolveProductSort } = require("../utils/productSort");
const { CANONICAL, buildGenderFilter } = require("../utils/normalizeGender");
const xlsx = require("xlsx");
const {
  buildProductFilter,
  totalQtyOf,
  TOTAL_QTY_EXPR,
} = require("../utils/productFilters");
const { buildProductWorkbook } = require("../utils/productExport");

const GENDER_LABELS = {
  male: "Men's",
  female: "Women's",
  kids: "Kids'",
  unisex: "Unisex",
};

const createProduct = async (req, res) => {
  const items = req.body;
  req.body.user = req.user.userId;
  const product = await Product.create(items);
  res.status(StatusCodes.CREATED).json({ product });
};

// const getAllProducts = async (req, res) => {

//   const products = await Product.find({})
//     .sort({ createdAt: -1 })
//     .select(
//       "brand colors inStock price images itemSet material category gender article createdAt"
//     );
//   // console.log("OK");

//   res.status(StatusCodes.OK).json({ count: products.length, products });
// };
const LIST_FIELDS =
  "brand colors inStock price images itemSet colorsStock material category gender article createdAt";

const isAdminRequest = (req) => req.user?.role === "admin";

/**
 * Find products for a filter + sort, returned in sort order. Sorting by total
 * stock quantity needs a computed field, so that path ranks ids with an
 * aggregation and then loads the documents (keeping Mongoose serialisation
 * identical to the normal path).
 */
async function findProducts(filter, { sortBy, sortOrder, skip = 0, limit }) {
  if (sortBy === "stockQty") {
    const direction = sortOrder === "asc" ? 1 : -1;
    const pipeline = [
      { $match: filter },
      { $addFields: { _totalQty: TOTAL_QTY_EXPR } },
      { $sort: { _totalQty: direction, createdAt: -1 } },
      { $skip: skip },
    ];
    if (limit) pipeline.push({ $limit: limit });
    pipeline.push({ $project: { _id: 1 } });
    const ranked = await Product.aggregate(pipeline);
    const ids = ranked.map((r) => r._id);
    const docs = await Product.find({ _id: { $in: ids } }).select(LIST_FIELDS);
    const byId = new Map(docs.map((d) => [String(d._id), d]));
    return ids.map((id) => byId.get(String(id))).filter(Boolean);
  }

  let query = Product.find(filter)
    .sort(resolveProductSort(sortBy, sortOrder))
    .select(LIST_FIELDS)
    .skip(skip);
  if (limit) query = query.limit(limit);
  return query;
}

const getAllProducts = async (req, res) => {
  const { page = 1, limit = 10, sortOrder } = req.query;
  const isAdmin = isAdminRequest(req);

  const pageNumber = Math.max(parseInt(page, 10) || 1, 1);
  const limitNumber = Math.min(Math.max(parseInt(limit, 10) || 10, 1), 200);
  const skip = (pageNumber - 1) * limitNumber;

  const filter = buildProductFilter(req.query, { isAdmin });
  // Quantity sorting is admin-only; everyone else falls back to newest-first.
  const sortBy = req.query.sortBy === "stockQty" && !isAdmin ? undefined : req.query.sortBy;

  const [docs, totalProducts] = await Promise.all([
    findProducts(filter, { sortBy, sortOrder, skip, limit: limitNumber }),
    Product.countDocuments(filter),
  ]);

  const products = isAdmin
    ? docs.map((d) => ({ ...d.toJSON(), totalQty: totalQtyOf(d) }))
    : docs;

  res.status(StatusCodes.OK).json({
    count: products.length,
    totalProducts,
    totalPages: Math.ceil(totalProducts / limitNumber) || 1,
    currentPage: pageNumber,
    products,
  });
};

/**
 * Distinct values for the product filter UI, in one round trip.
 * @route GET /api/v1/products/filters
 */
const getFilterOptions = async (req, res) => {
  const [categories, brands, materials] = await Promise.all([
    Product.distinct("category"),
    Product.distinct("brand"),
    Product.distinct("material"),
  ]);
  // Trim, drop blanks, and collapse case variants ("PARAGON" / "Paragon") —
  // the brand filter is case-insensitive, so one entry per brand is enough.
  const clean = (list) => {
    const seen = new Map();
    for (const v of list) {
      if (typeof v !== "string" || !v.trim()) continue;
      const key = v.trim().toLowerCase();
      if (!seen.has(key)) seen.set(key, v.trim());
    }
    return [...seen.values()].sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: "base" })
    );
  };

  res.status(StatusCodes.OK).json({
    categories: clean(categories),
    brands: clean(brands),
    materials: clean(materials),
    genders: CANONICAL.map((id) => ({ id, label: GENDER_LABELS[id] ?? id })),
  });
};

/**
 * Brands for the storefront "Shop by brand" section: one entry per brand
 * (case-insensitive), with product counts and the newest product's image.
 * @route GET /api/v1/products/brand-showcase
 */
const getBrandShowcase = async (req, res) => {
  const rows = await Product.aggregate([
    { $match: { brand: { $type: "string", $ne: "" } } },
    { $sort: { createdAt: -1 } },
    {
      $group: {
        _id: { $toLower: { $trim: { input: "$brand" } } },
        brand: { $first: { $trim: { input: "$brand" } } },
        image: { $first: { $arrayElemAt: ["$images", 0] } },
        count: { $sum: 1 },
        inStock: { $sum: { $cond: [{ $eq: ["$inStock", false] }, 0, 1] } },
      },
    },
    { $match: { _id: { $ne: "" } } },
    { $sort: { count: -1, brand: 1 } },
    { $project: { _id: 1, brand: 1, image: 1, count: 1, inStock: 1 } },
  ]);

  // An admin-configured brand image wins over the newest product's photo.
  const custom = await BrandImage.find({}).select("key imageUrl").lean();
  const customByKey = new Map(custom.map((c) => [c.key, c.imageUrl]));
  const brands = rows.map(({ _id, ...row }) => {
    const customImage = customByKey.get(_id);
    return {
      ...row,
      image: customImage || row.image,
      productImage: row.image,
      hasCustomImage: Boolean(customImage),
    };
  });

  res.status(StatusCodes.OK).json({ count: brands.length, brands });
};

/**
 * Export the (filtered) product list as an .xlsx workbook. Admin only.
 * Accepts the same filter/sort params as GET /products, but ignores paging so
 * the sheet always contains every matching product.
 *
 * Sheets:
 *  - "Products": one row per product with total qty
 *  - "Stock":    one row per product x colour x size
 */
const exportProducts = async (req, res) => {
  const filter = buildProductFilter(req.query, { isAdmin: true });
  const products = await findProducts(filter, {
    sortBy: req.query.sortBy,
    sortOrder: req.query.sortOrder,
  });

  const workbook = buildProductWorkbook(products);
  const buffer = xlsx.write(workbook, { type: "buffer", bookType: "xlsx" });

  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  );
  res.setHeader("Content-Disposition", `attachment; filename="products-${stamp}.xlsx"`);
  res.status(StatusCodes.OK).send(buffer);
};

const getSingleProduct = async (req, res) => {
  const { id: productId } = req.params;
  const product = await Product.findOne({ _id: productId });
  if (!product) {
    throw new CustomError.NotFoundError(`No product with id: ${productId}`);
  }
  // console.log(product);

  res.status(StatusCodes.OK).json({ product });
};

const updateProduct = async (req, res) => {
  const { id: productId } = req.params;
  let product = await Product.findById(productId);
  if (!product) {
    throw new CustomError.NotFoundError(`No product with ID: ${productId}`);
  }

  // Update product fields manually
  Object.keys(req.body).forEach((key) => {
    product[key] = req.body[key];
  });

  // Save the product (triggers `pre("save")` middleware)
  await product.save();

  res.status(StatusCodes.OK).json({
    success: true,
    message: `Product with ID ${productId} has been updated successfully.`,
    data: product,
  });
};

const deleteProduct = async (req, res) => {
  const { id: productId } = req.params;
  const product = await Product.findOne({ _id: productId });
  if (!product) {
    throw new CustomError.NotFoundError(`No product with Id: ${productId}`);
  }
  await Product.deleteOne({ _id: productId });
  res.status(StatusCodes.OK).json({ msg: "Product have been deleted ;)" });
};

/*
 *____________________________*
 |CATEGORY RELATED CONTROLLERS|
  ____________________________
*/

// const searchCategory = async (req, res) => {
//   const { gender } = req.query;
//   // console.log(gender);

//   try {
//     let categories;

//     if (!gender) {
//       categories = await Product.distinct("category");
//     } else {
//       // Find all distinct categories in the Product collection based on the gender
//       categories = await Product.distinct("category", { gender: gender });
//       // console.log(categories);
//     }
//     //
//     // Send the list of categories as a response
//     res.status(200).json({
//       success: true,
//       data: categories,
//       totalCategory: `Total category in ${gender} section: ${categories.length}`,
//     });
//   } catch (error) {
//     // Handle errors
//     console.error("Error fetching categories:", error);
//     res.status(500).json({
//       success: false,
//       message: "An error occurred while fetching categories",
//       error: error.message,
//     });
//   }
// };

const searchCategory = async (req, res) => {
  const { gender } = req.query;

  try {
    let categories;

    // Step 1: Fetch distinct categories
    if (!gender) {
      categories = await Product.distinct("category");
    } else {
      categories = await Product.distinct("category", { gender: gender });
    }

    // Step 2: Fetch one product image for each category
    const categoryWithImages = await Promise.all(
      categories.map(async (category) => {
        // Find one product with the matching category
        const product = await Product.findOne({ category })
          .select("category images")
          .sort({ createdAt: -1 }); // Sorting by creation date to get the latest product

        return {
          category,
          image: product.images[0], // Take the first image (you can adjust if needed)
        };
      })
    );

    // Step 3: Send the response with categories and images
    res.status(200).json({
      success: true,
      data: categoryWithImages,
      totalCategories: `Total category in ${gender || "all"} section: ${
        categories.length
      }`,
    });
  } catch (error) {
    console.error("Error fetching categories with images:", error);
    res.status(500).json({
      success: false,
      message: "An error occurred while fetching categories with images",
      error: error.message,
    });
  }
};

const searchGenders = async (req, res) => {
  try {
    const genders = await Promise.all(
      CANONICAL.map(async (id) => {
        const genderFilter = buildGenderFilter(id);
        const count = genderFilter
          ? await Product.countDocuments(genderFilter)
          : 0;
        return {
          id,
          label: GENDER_LABELS[id] ?? id,
          count,
        };
      })
    );

    res.status(200).json({
      success: true,
      genders,
    });
  } catch (error) {
    console.error("Error fetching genders:", error);
    res.status(500).json({
      success: false,
      message: "An error occurred while fetching genders",
      error: error.message,
    });
  }
};

const searchProductsByCategory = async (req, res) => {
  const {
    category,
    gender,
    page = 1,
    limit = 20,
    inStock,
    sortBy,
    sortOrder,
  } = req.query;

  try {
    const pageNumber = parseInt(page, 10);
    const limitNumber = parseInt(limit, 10);
    const skip = (pageNumber - 1) * limitNumber;

    const filter = { category };
    if (gender) filter.gender = gender;
    if (inStock === "true" || inStock === "1") filter.inStock = true;
    if (inStock === "false" || inStock === "0") filter.inStock = false;

    const sort = resolveProductSort(sortBy, sortOrder);

    const products = await Product.find(filter)
      .sort(sort)
      .skip(skip)
      .limit(limitNumber);

    const totalProducts = await Product.countDocuments(filter);

    res.status(200).json({
      success: true,
      products,
      count: products.length,
      totalProducts,
      totalPages: Math.ceil(totalProducts / limitNumber) || 1,
      currentPage: pageNumber,
    });
  } catch (error) {
    console.error("Error fetching products:", error);
    res.status(500).json({
      success: false,
      message: "An error occurred while fetching products",
      error: error.message,
    });
  }
};

// search functionality
const searchProduct = async (req, res) => {
  try {
    const { q, page = 1 } = req.query; // Extract 'q' and 'page' from query parameters

    // Construct the search query
    const searchQuery = {
      $or: [
        { gender: { $regex: q } }, // Case-insensitive search in gender
        { brand: { $regex: q, $options: "i" } }, // Case-insensitive search in brand
        { category: { $regex: q, $options: "i" } }, // Case-insensitive search in category
        { article: { $regex: q, $options: "i" } }, // Case-insensitive search in article
      ],
    };

    // Pagination options
    const limit = 10; // Number of results per page
    const skip = (page - 1) * limit; // Calculate how many results to skip

    // Execute the query with pagination
    const products = await Product.find(searchQuery)
      .select(
        "brand article category gender images itemSet colors colorsStock price inStock"
      )
      .skip(skip)
      .limit(limit);

    // Get the total count of matching documents
    const total = await Product.countDocuments(searchQuery);

    // Calculate the total number of pages
    const totalPages = Math.ceil(total / limit);

    // Send the response with products, current page, and total pages
    res.json({
      products,
      currentPage: parseInt(page),
      totalPages,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Internal Server Error" });
  }
};

const querySearch = async (req, res) => {
  res.json({ msg: "hello" });
};

const searchArticle = async (req, res) => {
  try {
    // Extract the article from the request query
    const { article } = req.query;

    // Ensure the article parameter is provided
    if (!article) {
      return res.status(400).json({
        success: false,
        message: "Article query parameter is required",
      });
    }

    // Search for products with the matching article
    const products = await Product.find({
      article: { $regex: article, $options: "i" },
    });

    // Check if products were found
    if (products.length === 0) {
      return res.status(404).json({
        success: false,
        message: "No products found matching the article",
      });
    }

    // Send the list of matching products as a response
    res.status(200).json({
      success: true,
      products: products,
    });
  } catch (error) {
    // Handle errors
    console.error("Error searching for article:", error);
    res.status(500).json({
      success: false,
      message: "An error occurred while searching for the article",
      error: error.message,
    });
  }
};

/**
 * Get all unique brands sorted by latest product
 * Returns brands from products sorted by most recently created product
 * 
 * @route GET /api/v1/products/brands
 * @returns {Object} { success: boolean, count: number, brands: Array<string> }
 */
const searchBrand = async (req, res) => {
  try {
    // Aggregate to get unique brands with their latest product date
    const brands = await Product.aggregate([
      // Group by brand and find the latest product for each
      {
        $group: {
          _id: "$brand",
          latestProduct: { $max: "$createdAt" },
        },
      },
      
      // Sort by latest product date (most recent first)
      { $sort: { latestProduct: -1 } },
      
      // Project only the brand name
      { $project: { _id: 0, brand: "$_id" } },
    ]);

    // Extract brand names into a simple array
    const brandList = brands.map((b) => b.brand);

    res.status(200).json({
      success: true,
      count: brandList.length,
      brands: brandList,
    });
  } catch (error) {
    console.error("Error fetching brands:", error);
    res.status(500).json({
      success: false,
      message: "An error occurred while fetching brands",
      error: error.message,
    });
  }
};

/**
 * Get all unique materials sorted by latest product
 * Returns materials from products sorted by most recently created product
 * Filters out null/undefined materials
 * 
 * @route GET /api/v1/products/materials
 * @returns {Object} { success: boolean, count: number, materials: Array<string> }
 */
const searchMaterial = async (req, res) => {
  try {
    // Aggregate to get unique materials with their latest product date
    const materials = await Product.aggregate([
      // Group by material and find the latest product for each
      {
        $group: {
          _id: "$material",
          latestProduct: { $max: "$createdAt" },
        },
      },
      
      // Sort by latest product date (most recent first)
      { $sort: { latestProduct: -1 } },
      
      // Project only the material name
      { $project: { _id: 0, material: "$_id" } },
    ]);

    // Extract material names and filter out null/undefined values
    const materialList = materials.map((m) => m.material).filter(Boolean);

    res.status(200).json({
      success: true,
      count: materialList.length,
      materials: materialList,
    });
  } catch (error) {
    console.error("Error fetching materials:", error);
    res.status(500).json({
      success: false,
      message: "An error occurred while fetching materials",
      error: error.message,
    });
  }
};

module.exports = {
  createProduct,
  getAllProducts,
  exportProducts,
  getFilterOptions,
  getBrandShowcase,
  getSingleProduct,
  updateProduct,
  deleteProduct,
  searchProduct,
  searchCategory,
  searchGenders,
  searchProductsByCategory,
  querySearch,
  searchArticle,
  searchBrand,
  searchMaterial,
};
