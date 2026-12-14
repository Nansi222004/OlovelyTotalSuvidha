import { Request, Response } from "express";
import HeaderCategory from "../../../models/HeaderCategory";
import Category from "../../../models/Category";

// @desc    Get all header categories (Admin)
// @route   GET /api/v1/header-categories/admin
// @access  Private/Admin
export const getAdminHeaderCategories = async (
  _req: Request,
  res: Response
) => {
  try {
    const categories = await HeaderCategory.find().sort({
      order: 1,
      createdAt: -1,
    });
    return res.json(categories);
  } catch (error) {
    return res.status(500).json({ message: "Server Error", error });
  }
};

// @desc    Get published header categories (Public)
// @route   GET /api/v1/header-categories
// @access  Public
export const getHeaderCategories = async (_req: Request, res: Response) => {
  try {
    const categories = await HeaderCategory.find({ status: "Published" }).sort({
      order: 1,
      createdAt: -1,
    }).lean();
    const categoryRows = await Category.find({
      status: "Active",
      headerCategoryId: { $in: categories.map((category) => category._id) },
    }).select("headerCategoryId commerceChannels").lean();

    const channelsByHeader = new Map<string, Set<string>>();
    for (const row of categoryRows) {
      if (!row.headerCategoryId) continue;
      const key = row.headerCategoryId.toString();
      const channels = channelsByHeader.get(key) || new Set<string>();
      for (const channel of row.commerceChannels || []) channels.add(channel);
      channelsByHeader.set(key, channels);
    }

    return res.json(categories.map((category) => ({
      ...category,
      commerceChannels: ["QUICK_COMMERCE", "ECOMMERCE"].filter((channel) =>
        channelsByHeader.get(category._id.toString())?.has(channel)
      ),
    })));
  } catch (error) {
    return res.status(500).json({ message: "Server Error", error });
  }
};

// @desc    Create a header category
// @route   POST /api/v1/header-categories
// @access  Private/Admin
// Tab ids the customer app already uses for built-in tabs; a header slug must never equal them.
const RESERVED_SLUGS = new Set(["all", "more-categories"]);

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const slugifyHeaderName = (name: string): string =>
  name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "category";

// The slug is the stable id of a header category (customer tab id, promo strip and
// home section links), so it is built from the name once, at creation, and made unique.
const generateUniqueSlug = async (name: string): Promise<string> => {
  const base = slugifyHeaderName(name);
  for (let attempt = 1; ; attempt++) {
    const candidate = attempt === 1 ? base : `${base}-${attempt}`;
    if (RESERVED_SLUGS.has(candidate)) continue;
    if (!(await HeaderCategory.exists({ slug: candidate }))) return candidate;
  }
};

const findByNameCaseInsensitive = (name: string, excludeId?: string) =>
  HeaderCategory.findOne({
    name: { $regex: `^${escapeRegex(name)}$`, $options: "i" },
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
  });

// Older admin bundles sent the theme key as `slug`; accept that as the theme.
const resolveTheme = (body: any): string | undefined => {
  const theme = typeof body.theme === "string" ? body.theme.trim() : "";
  if (theme) return theme;
  const legacy = typeof body.slug === "string" ? body.slug.trim() : "";
  return legacy || undefined;
};

export const createHeaderCategory = async (req: Request, res: Response) => {
  try {
    const { iconLibrary, iconName, relatedCategory, status, order } = req.body;
    const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
    if (!name) {
      return res.status(400).json({ message: "Header category name is required" });
    }

    const nameExists = await findByNameCaseInsensitive(name);
    if (nameExists) {
      return res
        .status(400)
        .json({ message: `A header category named "${nameExists.name}" already exists` });
    }

    const category = await HeaderCategory.create({
      name,
      iconLibrary,
      iconName,
      slug: await generateUniqueSlug(name),
      theme: resolveTheme(req.body),
      relatedCategory,
      status,
      order,
    });

    return res.status(201).json(category);
  } catch (error: any) {
    if (error?.code === 11000) {
      return res
        .status(409)
        .json({ message: "Another header category was just created with the same name. Please try again." });
    }
    return res.status(500).json({ message: "Server Error", error: error?.message });
  }
};

// @desc    Update a header category
// @route   PUT /api/v1/header-categories/:id
// @access  Private/Admin
export const updateHeaderCategory = async (req: Request, res: Response) => {
  try {
    const { iconLibrary, iconName, relatedCategory, status, order } = req.body;
    const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
    const theme = resolveTheme(req.body);
    const category = await HeaderCategory.findById(req.params.id);

    if (category) {
      if (name && name.toLowerCase() !== category.name.toLowerCase()) {
        const nameExists = await findByNameCaseInsensitive(name, category._id.toString());
        if (nameExists) {
          return res
            .status(400)
            .json({ message: `A header category named "${nameExists.name}" already exists` });
        }
      }

      // The slug is never changed here: it is the stable id that tabs, promo strips
      // and home sections point at. Only the theme color changes.
      category.name = name || category.name;
      category.iconLibrary = iconLibrary || category.iconLibrary;
      category.iconName = iconName || category.iconName;
      if (theme) category.theme = theme;
      category.relatedCategory = relatedCategory; // Allow clearing it (undefined or null or empty string)
      category.status = status || category.status;
      category.order = order !== undefined ? order : category.order;

      const updatedCategory = await category.save();
      return res.json(updatedCategory);
    } else {
      return res.status(404).json({ message: "Header category not found" });
    }
  } catch (error: any) {
    console.error("Update Header Category Error:", error);
    if (error.code === 11000) {
      return res
        .status(400)
        .json({ message: "A header category with this name already exists" });
    }
    return res
      .status(500)
      .json({ message: "Server Error", error: error.message });
  }
};

// @desc    Delete a header category
// @route   DELETE /api/v1/header-categories/:id
// @access  Private/Admin
export const deleteHeaderCategory = async (req: Request, res: Response) => {
  try {
    const category = await HeaderCategory.findById(req.params.id);

    if (category) {
      await category.deleteOne();
      return res.json({ message: "Header category removed" });
    } else {
      return res.status(404).json({ message: "Header category not found" });
    }
  } catch (error) {
    return res.status(500).json({ message: "Server Error", error });
  }
};
