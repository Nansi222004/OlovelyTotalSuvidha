import FoodTypeMark from '../../../components/FoodTypeMark';
import React, { useState, useEffect, useMemo, useRef } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { uploadImage, uploadImages } from "../../../services/api/uploadService";
import {
  validateImageFile,
  createImagePreview,
  compressImage,
} from "../../../utils/imageUpload";
import {
  createProduct,
  updateProduct,
  getProductById,
  getShops,
  getAllowedHeaderCategories,
  ProductVariation,
  Shop,
} from "../../../services/api/productService";
import {
  getCategories,
  getSubcategories,
  getSubSubCategories,
  Category,
  SubCategory,
  SubSubCategory,
} from "../../../services/api/categoryService";
import { getActiveTaxes, Tax } from "../../../services/api/taxService";
import { getBrands, Brand } from "../../../services/api/brandService";
import { HeaderCategory } from "../../../services/api/headerCategoryService";
import { useAuth } from "../../../context/AuthContext";
import { useSellerChannel } from "../../../context/SellerChannelContext";
import { useAppSettings } from "../../../context/AppSettingsContext";

const MAX_GALLERY_IMAGES = 10;

export default function SellerAddProduct() {
  const navigate = useNavigate();
  const { id } = useParams();
  const { user } = useAuth();
  const { activeChannel, sellerVendorType } = useSellerChannel();
  const { settings: appSettings } = useAppSettings();

  const [formData, setFormData] = useState({
    productName: "",
    headerCategory: "",
    category: "",
    subcategory: "",
    subSubCategory: "",
    publish: "Yes",
    popular: "No",
    dealOfDay: "No",
    brand: "",
    barcode: "",
    wholesaleEnabled: "No",
    wholesalePrice: "",
    wholesaleMinimumQuantity: "",
    smallDescription: "",
    seoTitle: "",
    seoKeywords: "",
    seoImageAlt: "",
    seoDescription: "",
    variationType: "",
    manufacturer: "",
    madeIn: "",
    tax: "",
    isReturnable: "No",
    maxReturnDays: "",
    fssaiLicNo: "",
    foodType: "",
    totalAllowedQuantity: "10",
    mainImageUrl: "",
    galleryImageUrls: [] as string[],
    isShopByStoreOnly: "No",
    shopId: "",
    productType: ((activeChannel || sellerVendorType) === "ECOMMERCE" ? "ECOMMERCE" : "QUICK_COMMERCE") as "QUICK_COMMERCE" | "ECOMMERCE",
    sku: "",
    weightKg: "",
    lengthCm: "",
    widthCm: "",
    heightCm: "",
  });

  // Safeguard: Compute strictly valid channel; when editing, prefer the loaded product's productType
  const requestedChannel =
    id && (formData.productType === "QUICK_COMMERCE" || formData.productType === "ECOMMERCE")
      ? formData.productType
      : sellerVendorType === "HYBRID"
      ? (activeChannel === "QUICK_COMMERCE" || activeChannel === "ECOMMERCE" ? activeChannel : undefined)
      : (sellerVendorType === "QUICK_COMMERCE" || sellerVendorType === "ECOMMERCE" ? sellerVendorType : undefined);

  const [variations, setVariations] = useState<ProductVariation[]>([]);
  const [variationForm, setVariationForm] = useState({
    title: "",
    price: "",
    discPrice: "0",
    stock: "0",
    unlimitedStock: false,
    status: "Available" as "Available" | "Sold out",
    barcode: "",
  });

  const [mainImageFile, setMainImageFile] = useState<File | null>(null);
  const [mainImagePreview, setMainImagePreview] = useState<string>("");
  const [galleryImageFiles, setGalleryImageFiles] = useState<File[]>([]);
  const [galleryImagePreviews, setGalleryImagePreviews] = useState<string[]>(
    []
  );
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string>("");
  const [fieldErrors, setFieldErrors] = useState<{
    productName?: boolean;
    headerCategory?: boolean;
    category?: boolean;
    weightKg?: boolean;
    variations?: boolean;
  }>({});

  const setErrorAndScroll = (msg: string, targetElementId?: string) => {
    setUploadError(msg);
    setTimeout(() => {
      if (targetElementId) {
        const el = document.getElementById(targetElementId);
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          el.focus?.();
          return;
        }
      }
      const bottomBanner = document.getElementById("bottom-submit-error");
      if (bottomBanner) {
        bottomBanner.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }, 100);
  };

  // Synchronize productType with activeChannel for new products
  useEffect(() => {
    if (!id && activeChannel) {
      setFormData((prev) => ({
        ...prev,
        productType: activeChannel,
      }));
    }
  }, [id, activeChannel]);

  const [successMessage, setSuccessMessage] = useState<string>("");

  const [categories, setCategories] = useState<Category[]>([]);
  const [subcategories, setSubcategories] = useState<SubCategory[]>([]);
  const [subSubCategories, setSubSubCategories] = useState<SubSubCategory[]>([]);
  const [taxes, setTaxes] = useState<Tax[]>([]);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [headerCategories, setHeaderCategories] = useState<HeaderCategory[]>(
    []
  );
  const [shops, setShops] = useState<Shop[]>([]);

  // Find selected category object
  const selectedCategory = categories.find(
    (cat: any) => (cat._id || cat.id) === formData.category
  );
  const isCategoryQuickCommerceOnly =
    selectedCategory?.commerceChannels?.length === 1 &&
    selectedCategory.commerceChannels[0] === "QUICK_COMMERCE";
  const isCategoryEcommerceOnly =
    selectedCategory?.commerceChannels?.length === 1 &&
    selectedCategory.commerceChannels[0] === "ECOMMERCE";

  // Auto-switch productType if category supports only one channel
  useEffect(() => {
    if (selectedCategory && selectedCategory.commerceChannels?.length === 1) {
      const requiredChannel = selectedCategory.commerceChannels[0];
      if (
        (sellerVendorType === "HYBRID" || sellerVendorType === requiredChannel) &&
        formData.productType !== requiredChannel
      ) {
        setFormData((prev) => ({
          ...prev,
          productType: requiredChannel,
        }));
      }
    }
  }, [selectedCategory, sellerVendorType, formData.productType]);

  // Immediately refresh category list when active channel changes
  useEffect(() => {
    const fetchFilteredCategories = async () => {
      try {
        const catRes = await getCategories(
          requestedChannel ? { channel: requestedChannel } : undefined
        );
        if (catRes && catRes.success) {
          setCategories(catRes.data);
        }
      } catch (err) {
        console.error("Error refreshing categories for channel:", err);
      }
    };
    fetchFilteredCategories();
  }, [requestedChannel]);

  // Reset category selection only when creating a new product and channel changes incompatibly
  useEffect(() => {
    if (!id && formData.category && requestedChannel && selectedCategory?.commerceChannels) {
      if (!selectedCategory.commerceChannels.includes(requestedChannel)) {
        setFormData((prev) => ({
          ...prev,
          category: "",
          subcategory: "",
          subSubCategory: "",
        }));
      }
    }
  }, [requestedChannel, selectedCategory, formData.category]);

  useEffect(() => {
    const fetchData = async () => {
      try {
        // Use Promise.allSettled to ensure one failing API doesn't break all others
        const results = await Promise.allSettled([
          getCategories(requestedChannel ? { channel: requestedChannel } : undefined),
          getActiveTaxes(),
          getBrands(),
          getAllowedHeaderCategories(),
          getShops(),
        ]);

        // Handle categories
        if (results[0].status === "fulfilled" && results[0].value.success) {
          setCategories(results[0].value.data);
        }

        // Handle taxes
        if (results[1].status === "fulfilled" && results[1].value.success) {
          setTaxes(results[1].value.data);
        }

        // Handle brands
        if (results[2].status === "fulfilled" && results[2].value.success) {
          setBrands(results[2].value.data);
        }

        // Handle header categories (now filtered by seller's allowed categories)
        if (results[3].status === "fulfilled") {
          const headerCatRes = results[3].value;
          if (headerCatRes && headerCatRes.success && Array.isArray(headerCatRes.data)) {
            // Already filtered by backend, only Published ones returned
            setHeaderCategories(headerCatRes.data);
          } else if (headerCatRes && Array.isArray(headerCatRes)) {
            // Fallback for backward compatibility
            const published = (headerCatRes as any[]).filter(
              (hc: HeaderCategory) => hc.status === "Published"
            );
            setHeaderCategories(published);
          }
        }

        // Handle shops (optional - for Shop By Store feature)
        if (results[4].status === "fulfilled" && results[4].value.success) {
          setShops(results[4].value.data);
        } else if (results[4].status === "rejected") {
          // Shops API failed - this is non-critical, log and continue
          console.warn("Failed to fetch shops (Shop By Store feature may be unavailable):", results[4].reason?.message || "Unknown error");
        }
      } catch (err) {
        console.error("Error fetching form data:", err);
      }
    };
    fetchData();
  }, []);

  useEffect(() => {
    if (id) {
      const fetchProduct = async () => {
        try {
          const response = await getProductById(id);
          if (response.success && response.data) {
            const product = response.data;
            setFormData({
              productName: product.productName,
              headerCategory:
                (product.headerCategoryId as any)?._id ||
                (product as any).headerCategoryId ||
                "",
              category:
                (product.category as any)?._id || product.categoryId || "",
              subcategory:
                (product.subcategory as any)?._id ||
                product.subcategoryId ||
                "",
              subSubCategory:
                (product.subSubCategory as any)?._id ||
                (product as any).subSubCategoryId ||
                "",
              publish: product.publish ? "Yes" : "No",
              popular: product.popular ? "Yes" : "No",
              dealOfDay: product.dealOfDay ? "Yes" : "No",
              brand: (product.brand as any)?._id || product.brandId || "",
              barcode: product.barcode || "",
              wholesaleEnabled: (product as any).wholesaleEnabled ? "Yes" : "No",
              wholesalePrice: (product as any).wholesalePrice?.toString() || "",
              wholesaleMinimumQuantity: (product as any).wholesaleMinimumQuantity?.toString() || "",
              smallDescription: product.smallDescription || "",
              seoTitle: product.seoTitle || "",
              seoKeywords: product.seoKeywords || "",
              seoImageAlt: product.seoImageAlt || "",
              seoDescription: product.seoDescription || "",
              variationType: product.variationType || "",
              manufacturer: product.manufacturer || "",
              madeIn: product.madeIn || "",
              tax: (product.tax as any)?._id || product.taxId || "",
              isReturnable: product.isReturnable ? "Yes" : "No",
              maxReturnDays: product.maxReturnDays?.toString() || "",
              fssaiLicNo: product.fssaiLicNo || "",
              foodType: (product as any).foodType || "",
              totalAllowedQuantity:
                product.totalAllowedQuantity?.toString() || "10",
              mainImageUrl: product.mainImageUrl || product.mainImage || "",
              galleryImageUrls: product.galleryImageUrls || (product as any).galleryImages || [],
              isShopByStoreOnly: (product as any).isShopByStoreOnly ? "Yes" : "No",
              shopId: (product as any).shopId?._id || (product as any).shopId || "",
              productType: (product as any).productType || "QUICK_COMMERCE",
              sku: (product as any).sku || "",
              weightKg: (product as any).packageDetails?.weightKg?.toString() || "",
              lengthCm: (product as any).packageDetails?.dimensionsCm?.length?.toString() || "",
              widthCm: (product as any).packageDetails?.dimensionsCm?.width?.toString() || "",
              heightCm: (product as any).packageDetails?.dimensionsCm?.height?.toString() || "",
            });
            setVariations(
              (product.variations || []).map((v: any) => ({
                ...v,
                barcode: v.barcode || "",
              }))
            );
            if (product.mainImageUrl || product.mainImage) {
              setMainImagePreview(
                product.mainImageUrl || product.mainImage || ""
              );
            }
            if (product.galleryImageUrls || (product as any).galleryImages) {
              setGalleryImagePreviews(product.galleryImageUrls || (product as any).galleryImages || []);
            }
            if ((product as any).productType && (product as any).productType !== requestedChannel) {
              const channelCatsRes = await getCategories({ channel: (product as any).productType });
              if (channelCatsRes && channelCatsRes.success && channelCatsRes.data) {
                setCategories((prev) => {
                  const merged = [...prev];
                  for (const c of channelCatsRes.data) {
                    const cid = (c as any)._id || (c as any).id;
                    if (!merged.some((m: any) => (m._id || m.id) === cid)) {
                      merged.push(c);
                    }
                  }
                  return merged;
                });
              }
            }
          }
        } catch (err) {
          console.error("Error fetching product:", err);
          setUploadError("Failed to fetch product details");
        }
      };
      fetchProduct();
    }
  }, [id]);

  useEffect(() => {
    const fetchSubs = async () => {
      if (formData.category) {
        try {
          const res = await getSubcategories(formData.category, { limit: 100 });
          if (res.success) setSubcategories(res.data);
        } catch (err) {
          console.error("Error fetching subcategories:", err);
        }
      } else {
        setSubcategories([]);
        // Clear subcategory selection when category is cleared
        setFormData((prev) => ({ ...prev, subcategory: "" }));
      }
    };
    // Only fetch if category changed and user is interacting (or initial load)
    // For edit mode, we want to load subcategories for the selected category
    if (formData.category) {
      fetchSubs();
    }
  }, [formData.category]);

  useEffect(() => {
    const fetchSubSubs = async () => {
      if (formData.subcategory) {
        try {
          const res = await getSubSubCategories(formData.subcategory);
          if (res.success) setSubSubCategories(res.data);
        } catch (err) {
          console.error("Error fetching sub-subcategories:", err);
        }
      } else {
        setSubSubCategories([]);
        setFormData((prev) => ({ ...prev, subSubCategory: "" }));
      }
    };
    if (formData.subcategory) {
      fetchSubSubs();
    }
  }, [formData.subcategory]);

  // Clear category and subcategory when header category changes
  const previousHeaderCategory = useRef(formData.headerCategory);
  useEffect(() => {
    const headerWasCleared = Boolean(previousHeaderCategory.current) && !formData.headerCategory;
    previousHeaderCategory.current = formData.headerCategory;

    if (!formData.headerCategory && formData.category && !headerWasCleared) {
      // Older products were saved without a header category: take it from their
      // category instead of wiping the category the seller already chose.
      const currentCategory: any = categories.find(
        (cat: any) => (cat._id || cat.id) === formData.category
      );
      const catHeaderId =
        typeof currentCategory?.headerCategoryId === "string"
          ? currentCategory.headerCategoryId
          : currentCategory?.headerCategoryId?._id;
      if (catHeaderId) {
        setFormData((prev) =>
          prev.headerCategory ? prev : { ...prev, headerCategory: catHeaderId }
        );
      }
      return;
    }

    if (formData.headerCategory) {
      // Header category selected - check if current category belongs to it
      const currentCategory = categories.find(
        (cat: any) => (cat._id || cat.id) === formData.category
      );
      if (currentCategory) {
        const catHeaderId =
          typeof currentCategory.headerCategoryId === "string"
            ? currentCategory.headerCategoryId
            : currentCategory.headerCategoryId?._id;
        // If current category doesn't belong to selected header category, clear it
        if (catHeaderId !== formData.headerCategory) {
          setFormData((prev) => ({
            ...prev,
            category: "",
            subcategory: "",
            subSubCategory: "",
          }));
          setSubcategories([]);
          setSubSubCategories([]);
        }
      }
    } else if (headerWasCleared) {
      // Seller cleared the header category - clear category and subcategory
      setFormData((prev) => ({
        ...prev,
        category: "",
        subcategory: "",
      }));
      setSubcategories([]);
    }
  }, [formData.headerCategory, formData.category, categories]);

  const handleChange = (
    e: React.ChangeEvent<
      HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
    >
  ) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
    if (fieldErrors[name as keyof typeof fieldErrors]) {
      setFieldErrors((prev) => ({ ...prev, [name]: false }));
    }
    if (uploadError) {
      setUploadError("");
    }
  };

  const handleMainImageChange = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const validation = validateImageFile(file);
    if (!validation.valid) {
      setUploadError(validation.error || "Invalid image file");
      return;
    }

    setMainImageFile(file);
    setUploadError("");

    try {
      const preview = await createImagePreview(file);
      setMainImagePreview(preview);
    } catch (error) {
      setUploadError("Failed to create image preview");
    }
  };

  const handleGalleryImagesChange = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;

    // Validate all files
    const invalidFiles = files.filter((file) => !validateImageFile(file).valid);
    if (invalidFiles.length > 0) {
      setUploadError(
        "Some files are invalid. Please check file types and sizes."
      );
      return;
    }

    // Gallery holds at most 10 images, counting ones already saved on the product
    const currentCount = formData.galleryImageUrls.length + galleryImageFiles.length;
    if (currentCount + files.length > MAX_GALLERY_IMAGES) {
      setUploadError(
        `You can add up to ${MAX_GALLERY_IMAGES} gallery images. ${Math.max(0, MAX_GALLERY_IMAGES - currentCount)} more allowed.`
      );
      e.target.value = "";
      return;
    }

    // Append new files to existing state
    setGalleryImageFiles((prev) => [...prev, ...files]);
    setUploadError("");

    try {
      const newPreviews = await Promise.all(
        files.map((file) => createImagePreview(file))
      );
      setGalleryImagePreviews((prev) => [...prev, ...newPreviews]);
    } catch (error) {
      setUploadError("Failed to create image previews");
    }

    // Reset file input value to allow selecting the same file again if needed
    e.target.value = "";
  };

  const removeGalleryImage = (index: number) => {
    const existingCount = formData.galleryImageUrls.length;
    if (index < existingCount) {
      setFormData((prev) => ({
        ...prev,
        galleryImageUrls: prev.galleryImageUrls.filter((_, i) => i !== index),
      }));
    } else {
      const fileIndex = index - existingCount;
      setGalleryImageFiles((prev) => prev.filter((_, i) => i !== fileIndex));
    }
    setGalleryImagePreviews((prev) => prev.filter((_, i) => i !== index));
  };

  const minRetailPrice = useMemo(() => {
    if (!variations || variations.length === 0) return 0;
    const prices = variations.map((v) => (v.discPrice > 0 ? v.discPrice : v.price)).filter((p) => p > 0);
    return prices.length > 0 ? Math.min(...prices) : 0;
  }, [variations]);

  const addVariation = () => {
    if (!variationForm.title || !variationForm.price) {
      setUploadError("Please fill in variation title and price");
      return;
    }

    const price = parseFloat(variationForm.price);
    const discPrice = parseFloat(variationForm.discPrice || "0");
    const unlimitedStock = Boolean(variationForm.unlimitedStock);
    const stock = unlimitedStock ? 0 : parseInt(variationForm.stock || "0");

    if (!Number.isFinite(price) || price <= 0) {
      setUploadError("Variation price must be greater than 0");
      return;
    }
    if (!Number.isFinite(discPrice) || discPrice < 0) {
      setUploadError("Discounted price cannot be negative");
      return;
    }
    if (!Number.isFinite(stock) || stock < 0) {
      setUploadError("Stock cannot be negative");
      return;
    }

    if (discPrice > price) {
      setUploadError("Discounted price cannot be greater than price");
      return;
    }

    const newVariation: ProductVariation = {
      title: variationForm.title,
      price,
      discPrice,
      stock,
      unlimitedStock,
      status: variationForm.status,
      barcode: variationForm.barcode?.trim() || undefined,
    };

    setVariations([...variations, newVariation]);
    setFieldErrors((prev) => ({ ...prev, variations: false }));
    setVariationForm({
      title: "",
      price: "",
      discPrice: "0",
      stock: "0",
      unlimitedStock: false,
      status: "Available",
      barcode: "",
    });
    setUploadError("");
  };

  const removeVariation = (index: number) => {
    setVariations((prev) => prev.filter((_, i) => i !== index));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setUploadError("");
    setFieldErrors({});

    // 1. Basic validation - Product Name
    if (!formData.productName.trim()) {
      setFieldErrors({ productName: true });
      setErrorAndScroll("Please enter a product name.", "input-product-name");
      return;
    }

    // 2. Category validation (if NOT shop by store only)
    if (formData.isShopByStoreOnly !== "Yes") {
      if (!formData.headerCategory) {
        setFieldErrors({ headerCategory: true });
        setErrorAndScroll("Please select a header category.", "select-header-category");
        return;
      }
      if (!formData.category) {
        setFieldErrors({ category: true });
        setErrorAndScroll("Please select a category.", "select-category");
        return;
      }
    }

    // 3. Auto-commit pending variation if user typed title & price into inputs but forgot to click "Add Variation"
    let currentVariations = [...variations];
    if (currentVariations.length === 0 && variationForm.title.trim() && variationForm.price) {
      const parsedPrice = parseFloat(variationForm.price);
      if (!isNaN(parsedPrice) && parsedPrice > 0) {
        const autoVar: ProductVariation = {
          title: variationForm.title.trim(),
          price: parsedPrice,
          discPrice: Math.max(0, parseFloat(variationForm.discPrice || "0") || 0),
          stock: variationForm.unlimitedStock ? 0 : Math.max(0, parseInt(variationForm.stock || "0", 10) || 0),
          unlimitedStock: Boolean(variationForm.unlimitedStock),
          status: variationForm.status || "Available",
          barcode: variationForm.barcode ? variationForm.barcode.trim() : undefined,
        };
        currentVariations = [autoVar];
        setVariations(currentVariations);
      }
    }

    // 4. Validate variations
    if (currentVariations.length === 0) {
      setFieldErrors({ variations: true });
      setErrorAndScroll(
        "Please add at least one product variation. Fill in Title and Price under 'Add Variation' and click 'Add Variation'.",
        "section-variations"
      );
      return;
    }

    // 5. Validate Category Channel compatibility
    if (selectedCategory && selectedCategory.commerceChannels && selectedCategory.commerceChannels.length > 0) {
      if (!selectedCategory.commerceChannels.includes(formData.productType)) {
        setErrorAndScroll(
          `Category "${selectedCategory.name}" only allows ${
            selectedCategory.commerceChannels.join(", ")
          }. Cannot create ${formData.productType} product.`,
          "select-category"
        );
        return;
      }
    }

    // 6. Ecommerce package validation
    if (formData.productType === "ECOMMERCE") {
      if (!formData.weightKg || isNaN(parseFloat(formData.weightKg)) || parseFloat(formData.weightKg) <= 0) {
        setFieldErrors({ weightKg: true });
        setErrorAndScroll(
          "Package weight is required and must be greater than 0 kg for Ecommerce products. Check 'Courier Shipping Package Dimensions'.",
          "input-weight-kg"
        );
        return;
      }
      if (formData.lengthCm && (isNaN(parseFloat(formData.lengthCm)) || parseFloat(formData.lengthCm) <= 0)) {
        setErrorAndScroll("Package length must be greater than 0 cm", "input-weight-kg");
        return;
      }
      if (formData.widthCm && (isNaN(parseFloat(formData.widthCm)) || parseFloat(formData.widthCm) <= 0)) {
        setErrorAndScroll("Package width must be greater than 0 cm", "input-weight-kg");
        return;
      }
      if (formData.heightCm && (isNaN(parseFloat(formData.heightCm)) || parseFloat(formData.heightCm) <= 0)) {
        setErrorAndScroll("Package height must be greater than 0 cm", "input-weight-kg");
        return;
      }
    }

    // 7. Wholesale validation
    if (formData.wholesaleEnabled === "Yes") {
      if (user?.wholesaleEnabled === false) {
        setErrorAndScroll("Wholesale selling is not enabled for your seller account.");
        return;
      }
      const wp = parseFloat(formData.wholesalePrice || "0");
      const moq = parseInt(formData.wholesaleMinimumQuantity || "0", 10);
      if (!wp || wp <= 0) {
        setErrorAndScroll("Wholesale price must be greater than 0 when wholesale is enabled.");
        return;
      }
      const effectiveMinRetailPrice = currentVariations.reduce((min, v) => {
        const p = v.discPrice > 0 ? v.discPrice : v.price;
        return p > 0 && (min === 0 || p < min) ? p : min;
      }, 0);
      if (effectiveMinRetailPrice > 0 && wp >= effectiveMinRetailPrice) {
        setErrorAndScroll(`Wholesale price (₹${wp}) must be strictly less than the lowest retail price (₹${effectiveMinRetailPrice}).`);
        return;
      }
      if (!moq || moq < 1) {
        setErrorAndScroll("Wholesale Minimum Order Quantity (MOQ) must be at least 1.");
        return;
      }
    }

    // Editing: the seller removed the main image. Saving with nothing in its place would
    // silently keep the old image, so ask for a new one (a gallery image also counts).
    if (
      id &&
      !mainImageFile &&
      !formData.mainImageUrl &&
      formData.galleryImageUrls.length === 0 &&
      galleryImageFiles.length === 0
    ) {
      setErrorAndScroll("Please add a main product image, or add a gallery image to use as the main image.");
      return;
    }

    setUploading(true);

    try {
      // Keep local copies so we don't rely on async state updates before submit
      let mainImageUrl = formData.mainImageUrl;
      let galleryImageUrls = [...formData.galleryImageUrls];

      // Upload main image if provided
      if (mainImageFile) {
        const compressedMainImage = await compressImage(mainImageFile);
        const mainImageResult = await uploadImage(
          compressedMainImage,
          "olovely/products"
        );
        mainImageUrl = mainImageResult.secureUrl;
        setFormData((prev) => ({
          ...prev,
          mainImageUrl,
        }));
      }

      // Upload newly selected gallery images and preserve remaining existing gallery URLs
      if (galleryImageFiles.length > 0) {
        const compressedGalleryFiles = await Promise.all(
          galleryImageFiles.map((file) => compressImage(file))
        );
        const galleryResults = await uploadImages(
          compressedGalleryFiles,
          "olovely/products/gallery"
        );
        galleryImageUrls = [
          ...galleryImageUrls,
          ...galleryResults.map((result) => result.secureUrl),
        ];
        setFormData((prev) => ({ ...prev, galleryImageUrls }));
      }

      // Auto-fallback: If no main image was uploaded, but gallery images exist, use first gallery image
      if (!mainImageUrl && galleryImageUrls.length > 0) {
        mainImageUrl = galleryImageUrls[0];
        setFormData((prev) => ({
          ...prev,
          mainImageUrl,
        }));
      }

      // Prepare product data for API
      const productData = {
        productName: formData.productName,
        headerCategoryId: formData.headerCategory || undefined,
        categoryId: formData.category || undefined,
        subcategoryId: formData.subcategory || undefined,
        subSubCategoryId: formData.subSubCategory || undefined,
        brandId: formData.brand || undefined,
        publish: formData.publish === "Yes",
        popular: formData.popular === "Yes",
        dealOfDay: formData.dealOfDay === "Yes",
        barcode: formData.barcode ? formData.barcode.trim() : undefined,
        wholesaleEnabled: formData.wholesaleEnabled === "Yes",
        wholesalePrice: formData.wholesaleEnabled === "Yes" && formData.wholesalePrice ? parseFloat(formData.wholesalePrice) : undefined,
        wholesaleMinimumQuantity: formData.wholesaleEnabled === "Yes" && formData.wholesaleMinimumQuantity ? parseInt(formData.wholesaleMinimumQuantity, 10) : undefined,
        seoTitle: formData.seoTitle || undefined,
        seoKeywords: formData.seoKeywords || undefined,
        seoImageAlt: formData.seoImageAlt || undefined,
        seoDescription: formData.seoDescription || undefined,
        smallDescription: formData.smallDescription || undefined,
        manufacturer: formData.manufacturer || undefined,
        madeIn: formData.madeIn || undefined,
        taxId: formData.tax || undefined,
        isReturnable: formData.isReturnable === "Yes",
        maxReturnDays: formData.maxReturnDays
          ? parseInt(formData.maxReturnDays)
          : undefined,
        totalAllowedQuantity: parseInt(formData.totalAllowedQuantity || "10"),
        fssaiLicNo: formData.fssaiLicNo || undefined,
        foodType: formData.foodType || null,
        mainImageUrl: mainImageUrl || undefined,
        galleryImageUrls,
        variations: currentVariations.map((v) => ({
          ...v,
          barcode: v.barcode ? v.barcode.trim() : undefined,
        })),
        variationType: formData.variationType || undefined,
        // Always in the normal catalogue (Shop-by-Store-only option removed from the form)
        isShopByStoreOnly: false,
        shopId: null as any,
        productType: formData.productType,
        sku: formData.sku || undefined,
        weightKg: formData.weightKg ? parseFloat(formData.weightKg) : undefined,
        dimensionsCm: (formData.lengthCm && formData.widthCm && formData.heightCm) ? {
          length: parseFloat(formData.lengthCm),
          width: parseFloat(formData.widthCm),
          height: parseFloat(formData.heightCm),
        } : undefined,
        packageDetails: formData.productType === "ECOMMERCE" ? {
          weightKg: parseFloat(formData.weightKg),
          dimensionsCm: (formData.lengthCm && formData.widthCm && formData.heightCm) ? {
            length: parseFloat(formData.lengthCm),
            width: parseFloat(formData.widthCm),
            height: parseFloat(formData.heightCm),
          } : undefined,
        } : undefined,
      };

      // Create or Update product via API
      let response;
      if (id) {
        response = await updateProduct(id as string, productData);
      } else {
        response = await createProduct(productData);
      }

      if (response.success) {
        setSuccessMessage(
          id ? "Product updated successfully!" : "Product added successfully!"
        );
        setTimeout(() => {
          // Reset form or navigate
          if (!id) {
            setFormData({
              productName: "",
              headerCategory: "",
              category: "",
              subcategory: "",
              subSubCategory: "",
              publish: "Yes",
              popular: "No",
              dealOfDay: "No",
              brand: "",
              smallDescription: "",
              seoTitle: "",
              seoKeywords: "",
              seoImageAlt: "",
              seoDescription: "",
              variationType: "",
              manufacturer: "",
              madeIn: "",
              tax: "",
              isReturnable: "No",
              maxReturnDays: "",
              fssaiLicNo: "",
              foodType: "",
              totalAllowedQuantity: "10",
              mainImageUrl: "",
              galleryImageUrls: [],
              isShopByStoreOnly: "No",
              shopId: "",
              productType: (activeChannel || (sellerVendorType === "ECOMMERCE" ? "ECOMMERCE" : "QUICK_COMMERCE")) as "QUICK_COMMERCE" | "ECOMMERCE",
              sku: "",
              weightKg: "",
              lengthCm: "",
              widthCm: "",
              heightCm: "",
              barcode: "",
              wholesaleEnabled: "No",
              wholesalePrice: "",
              wholesaleMinimumQuantity: "",
            });
            setVariations([]);
            setMainImageFile(null);
            setMainImagePreview("");
            setGalleryImageFiles([]);
            setGalleryImagePreviews([]);
          }
          setSuccessMessage("");
          // Navigate to product list
          navigate("/seller/product/list");
        }, 1500);
      } else {
        setErrorAndScroll(response.message || "Failed to create product");
      }
    } catch (error: any) {
      console.error("[ADD_PRODUCT_ERROR]", error);
      const errMsg =
        error.response?.data?.message ||
        error.message ||
        "Failed to upload images or save product. Please try again.";
      setErrorAndScroll(errMsg);
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="flex flex-col h-full">
      {/* Main Content */}
      <div className="flex-1">
        <form onSubmit={handleSubmit} noValidate className="space-y-6">
          {uploadError && (
            <div
              id="top-submit-error"
              className="bg-red-50 border-2 border-red-400 text-red-900 px-4 py-3.5 rounded-xl shadow-sm flex items-start gap-3">
              <div className="text-red-600 font-bold text-xl mt-0.5">⚠️</div>
              <div className="flex-1">
                <h4 className="font-bold text-sm text-red-950 uppercase tracking-wide">
                  Action Required
                </h4>
                <p className="text-sm font-medium mt-0.5 text-red-800 leading-relaxed">
                  {uploadError}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setUploadError("")}
                className="text-red-400 hover:text-red-700 font-bold text-xl px-1">
                &times;
              </button>
            </div>
          )}
          {/* Product Section */}
          <div className="bg-white rounded-lg shadow-sm border border-neutral-200 overflow-hidden">
            <div className="bg-teal-600 text-white px-4 sm:px-6 py-3">
              <h2 className="text-lg font-semibold">Product</h2>
            </div>
            <div className="p-4 sm:p-6 space-y-4">
              {/* Commerce Channel / Product Type Selection */}
              <div className="p-3 bg-neutral-50 rounded-lg border border-neutral-200" id="section-commerce-channel">
                <label className="block text-xs font-semibold text-neutral-600 uppercase tracking-wider mb-2">
                  Commerce Channel / Fulfillment Mode
                </label>
                {!formData.category || !selectedCategory ? (
                  <div className="p-3 bg-white rounded-lg border border-dashed border-neutral-300 text-neutral-600 text-sm flex items-center gap-2">
                    <span className="text-teal-600">ℹ️</span>
                    <span>Select a category to see available commerce channels.</span>
                  </div>
                ) : isCategoryQuickCommerceOnly ? (
                  <div className="space-y-2">
                    <div className="inline-flex items-center gap-2 px-3.5 py-2 bg-teal-50 text-teal-900 border border-teal-300 rounded-lg font-semibold text-sm">
                      <span>⚡</span>
                      <span>Quick Commerce</span>
                      <span className="text-[11px] font-normal text-teal-700 bg-teal-100 px-2 py-0.5 rounded">Hyperlocal delivery (10–30 mins)</span>
                    </div>
                    {sellerVendorType === "ECOMMERCE" && (
                      <div className="p-2 bg-red-50 border border-red-200 rounded text-xs text-red-700">
                        ⚠️ This category is only available for Quick Commerce, but your seller account is Ecommerce only.
                      </div>
                    )}
                  </div>
                ) : isCategoryEcommerceOnly ? (
                  <div className="space-y-2">
                    <div className="inline-flex items-center gap-2 px-3.5 py-2 bg-amber-50 text-amber-900 border border-amber-300 rounded-lg font-semibold text-sm">
                      <span>📦</span>
                      <span>E-commerce</span>
                      <span className="text-[11px] font-normal text-amber-700 bg-amber-100 px-2 py-0.5 rounded">Courier shipping nationwide (3–7 days)</span>
                    </div>
                    {sellerVendorType === "QUICK_COMMERCE" && (
                      <div className="p-2 bg-red-50 border border-red-200 rounded text-xs text-red-700">
                        ⚠️ This category is only available for Ecommerce, but your seller account is Quick Commerce only.
                      </div>
                    )}
                  </div>
                ) : selectedCategory.commerceChannels?.length === 2 &&
                  selectedCategory.commerceChannels.includes("QUICK_COMMERCE") &&
                  selectedCategory.commerceChannels.includes("ECOMMERCE") ? (
                  <div className="space-y-2">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <button
                        type="button"
                        id="btn-channel-qc"
                        disabled={sellerVendorType === "ECOMMERCE"}
                        onClick={() => setFormData(prev => ({ ...prev, productType: "QUICK_COMMERCE" }))}
                        className={`p-3 rounded-lg border text-left transition-all ${
                          formData.productType === "QUICK_COMMERCE"
                            ? "border-teal-500 bg-teal-50 text-teal-900 ring-2 ring-teal-200 font-semibold"
                            : "border-neutral-200 hover:border-neutral-300 text-neutral-600 bg-white"
                        } ${sellerVendorType === "ECOMMERCE" ? "opacity-40 cursor-not-allowed" : ""}`}
                      >
                        <div className="text-sm flex items-center gap-1.5 font-medium">⚡ Quick Commerce</div>
                        <div className="text-xs text-neutral-500 mt-0.5">Hyperlocal delivery (10–30 mins)</div>
                      </button>
                      <button
                        type="button"
                        id="btn-channel-ecom"
                        disabled={sellerVendorType === "QUICK_COMMERCE"}
                        onClick={() => setFormData(prev => ({ ...prev, productType: "ECOMMERCE" }))}
                        className={`p-3 rounded-lg border text-left transition-all ${
                          formData.productType === "ECOMMERCE"
                            ? "border-teal-500 bg-teal-50 text-teal-900 ring-2 ring-teal-200 font-semibold"
                            : "border-neutral-200 hover:border-neutral-300 text-neutral-600 bg-white"
                        } ${sellerVendorType === "QUICK_COMMERCE" ? "opacity-40 cursor-not-allowed" : ""}`}
                      >
                        <div className="text-sm flex items-center gap-1.5 font-medium">📦 E-commerce</div>
                        <div className="text-xs text-neutral-500 mt-0.5">Courier shipping nationwide (3–7 days)</div>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="p-3 bg-red-50 rounded-lg border border-red-200 text-red-700 text-xs">
                    ⚠️ Selected category has no commerce channels configured. Please contact administrator.
                  </div>
                )}
              </div>

              {/* Ecommerce Package Details */}
              {formData.productType === "ECOMMERCE" && (
                <div className="p-4 bg-amber-50/50 rounded-xl border border-amber-200 space-y-4">
                  <h3 className="text-sm font-bold text-amber-950 flex items-center gap-1.5">
                    📦 Courier Shipping Package Dimensions & SKU
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-neutral-700 mb-1">
                        Package Weight (KG) <span className="text-red-500">*</span>
                      </label>
                      <input
                        id="input-weight-kg"
                        type="number"
                        name="weightKg"
                        value={formData.weightKg}
                        onChange={handleChange}
                        placeholder="e.g. 0.5"
                        step="0.01"
                        min="0.01"
                        className={`w-full px-3 py-2 text-sm bg-white border rounded-lg focus:outline-none focus:ring-2 ${
                          fieldErrors.weightKg
                            ? "border-red-500 ring-2 ring-red-200 bg-red-50/20"
                            : "border-neutral-300 focus:ring-teal-500"
                        }`}
                      />
                      {fieldErrors.weightKg && (
                        <p className="text-xs text-red-600 font-medium mt-1">
                          Package weight is required for Ecommerce.
                        </p>
                      )}
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-neutral-700 mb-1">
                        Length (CM)
                      </label>
                      <input
                        type="number"
                        name="lengthCm"
                        value={formData.lengthCm}
                        onChange={handleChange}
                        placeholder="e.g. 15"
                        step="0.1"
                        min="0.1"
                        className="w-full px-3 py-2 text-sm bg-white border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-neutral-700 mb-1">
                        Width (CM)
                      </label>
                      <input
                        type="number"
                        name="widthCm"
                        value={formData.widthCm}
                        onChange={handleChange}
                        placeholder="e.g. 10"
                        step="0.1"
                        min="0.1"
                        className="w-full px-3 py-2 text-sm bg-white border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-neutral-700 mb-1">
                        Height (CM)
                      </label>
                      <input
                        type="number"
                        name="heightCm"
                        value={formData.heightCm}
                        onChange={handleChange}
                        placeholder="e.g. 5"
                        step="0.1"
                        min="0.1"
                        className="w-full px-3 py-2 text-sm bg-white border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-neutral-700 mb-1">
                      Product SKU (Optional for courier manifest)
                    </label>
                    <input
                      type="text"
                      name="sku"
                      value={formData.sku}
                      onChange={handleChange}
                      placeholder="e.g. SKU-PROD-001"
                      className="w-full sm:w-1/2 px-3 py-2 text-sm bg-white border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-neutral-700 mb-2">
                    Product Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    id="input-product-name"
                    type="text"
                    name="productName"
                    value={formData.productName}
                    onChange={handleChange}
                    placeholder="Enter Product Name"
                    className={`w-full px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 ${
                      fieldErrors.productName
                        ? "border-red-500 ring-2 ring-red-200 bg-red-50/20"
                        : "border-neutral-300 focus:ring-teal-500 focus:border-teal-500"
                    }`}
                  />
                  {fieldErrors.productName && (
                    <p className="text-xs text-red-600 font-medium mt-1">
                      Product name is required.
                    </p>
                  )}
                </div>
                <div>
                  <label className="block text-sm font-medium text-neutral-700 mb-2">
                    Select Header Category{" "}
                    <span className="text-red-500">*</span>
                  </label>
                  <select
                    id="select-header-category"
                    name="headerCategory"
                    value={formData.headerCategory}
                    onChange={handleChange}
                    className={`w-full px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 bg-white ${
                      fieldErrors.headerCategory
                        ? "border-red-500 ring-2 ring-red-200 bg-red-50/20"
                        : "border-neutral-300 focus:ring-teal-500 focus:border-teal-500"
                    }`}>
                    <option value="">
                      {headerCategories.length > 0
                        ? "Select Header Category"
                        : "No Allowed Categories Assigned"}
                    </option>
                    {headerCategories.map((headerCat) => (
                      <option key={headerCat._id} value={headerCat._id}>
                        {headerCat.name}
                      </option>
                    ))}
                  </select>
                  {fieldErrors.headerCategory && (
                    <p className="text-xs text-red-600 font-medium mt-1">
                      Header category is required.
                    </p>
                  )}
                  {headerCategories.length === 0 && (
                    <p className="mt-1 text-xs text-amber-600">
                      No allowed categories assigned. You can select categories in Store Settings or ask Admin.
                    </p>
                  )}
                </div>
                <div>
                  <label className="block text-sm font-medium text-neutral-700 mb-2">
                    Select Category <span className="text-red-500">*</span>
                    {!formData.headerCategory && (
                      <span className="text-xs text-neutral-500 ml-1">
                        (Select header category first)
                      </span>
                    )}
                  </label>
                  <select
                    id="select-category"
                    name="category"
                    value={formData.category}
                    onChange={handleChange}
                    disabled={!formData.headerCategory}
                    className={`w-full px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 ${
                      fieldErrors.category
                        ? "border-red-500 ring-2 ring-red-200 bg-red-50/20"
                        : "border-neutral-300 focus:ring-teal-500 focus:border-teal-500"
                    } ${!formData.headerCategory
                      ? "bg-neutral-100 cursor-not-allowed text-neutral-500"
                      : "bg-white"
                      }`}>
                    <option value="">
                      {formData.headerCategory
                        ? "Select Category"
                        : "Select Header Category First"}
                    </option>
                    {categories
                      .filter((cat: any) => {
                        // Filter categories by selected header category if header category is selected
                        if (formData.headerCategory) {
                          const catHeaderId =
                            typeof cat.headerCategoryId === "string"
                              ? cat.headerCategoryId
                              : cat.headerCategoryId?._id;
                          if (catHeaderId !== formData.headerCategory) return false;
                        }
                        // Enforce channel filtering in UI (defense-in-depth)
                        if (requestedChannel === "ECOMMERCE") {
                          return cat.commerceChannels?.includes("ECOMMERCE");
                        }
                        if (requestedChannel === "QUICK_COMMERCE") {
                          return cat.commerceChannels?.includes("QUICK_COMMERCE");
                        }
                        if (sellerVendorType === "HYBRID") {
                          return cat.commerceChannels?.some((c: string) => c === "QUICK_COMMERCE" || c === "ECOMMERCE");
                        }
                        return true;
                      })
                      .map((cat: any) => {
                        const channelLabel =
                          cat.commerceChannels?.length === 2
                            ? "⚡📦 (Both)"
                            : cat.commerceChannels?.includes("QUICK_COMMERCE")
                            ? "⚡ (QC Only)"
                            : cat.commerceChannels?.includes("ECOMMERCE")
                            ? "📦 (Ecom Only)"
                            : "";
                        return (
                          <option
                            key={cat._id || cat.id}
                            value={cat._id || cat.id}>
                            {cat.name} {channelLabel}
                          </option>
                        );
                      })}
                  </select>
                  {selectedCategory && (
                    <div className="mt-1.5 flex items-center gap-1.5 text-xs">
                      <span className="text-neutral-500 font-medium">Channel support:</span>
                      {selectedCategory.commerceChannels?.length === 2 ? (
                        <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-purple-100 text-purple-800">
                          ⚡📦 Both Quick Commerce & Ecommerce Permitted
                        </span>
                      ) : selectedCategory.commerceChannels?.includes("QUICK_COMMERCE") ? (
                        <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-emerald-100 text-emerald-800">
                          ⚡ Quick Commerce Only
                        </span>
                      ) : (
                        <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-blue-100 text-blue-800">
                          📦 Ecommerce Only
                        </span>
                      )}
                    </div>
                  )}
                </div>
                <div>
                  <label className="block text-sm font-medium text-neutral-700 mb-2">
                    Select SubCategory
                    {!formData.category && (
                      <span className="text-xs text-neutral-500 ml-1">
                        (Select category first)
                      </span>
                    )}
                  </label>
                  <select
                    name="subcategory"
                    value={formData.subcategory}
                    onChange={handleChange}
                    disabled={!formData.category}
                    className={`w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500 ${!formData.category
                      ? "bg-neutral-100 cursor-not-allowed text-neutral-500"
                      : "bg-white"
                      }`}>
                    <option value="">
                      {formData.category
                        ? "Select Subcategory"
                        : "Select Category First"}
                    </option>
                    {subcategories.map((sub) => (
                      <option key={sub._id} value={sub._id}>
                        {sub.subcategoryName}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-neutral-700 mb-2">
                    Select Sub-SubCategory
                    {!formData.subcategory && (
                      <span className="text-xs text-neutral-500 ml-1">
                        (Select subcategory first)
                      </span>
                    )}
                  </label>
                  <select
                    name="subSubCategory"
                    value={formData.subSubCategory}
                    onChange={handleChange}
                    disabled={!formData.subcategory}
                    className={`w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500 ${!formData.subcategory
                      ? "bg-neutral-100 cursor-not-allowed text-neutral-500"
                      : "bg-white"
                      }`}>
                    <option value="">Select Sub-SubCategory</option>
                    {subSubCategories.map((subSub) => (
                      <option key={subSub._id} value={subSub._id}>
                        {subSub.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-neutral-700 mb-2">
                    Product Publish Or Unpublish?
                  </label>
                  <select
                    name="publish"
                    value={formData.publish}
                    onChange={handleChange}
                    className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500 bg-white">
                    <option value="Yes">Yes (Published)</option>
                    <option value="No">No (Unpublished)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-neutral-700 mb-2">
                    Make Product Popular?
                  </label>
                  <select
                    name="popular"
                    value={formData.popular}
                    onChange={handleChange}
                    className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500 bg-white">
                    <option value="No">No</option>
                    <option value="Yes">Yes</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-neutral-700 mb-2">
                    Insert to Deal of the day?
                  </label>
                  <select
                    name="dealOfDay"
                    value={formData.dealOfDay}
                    onChange={handleChange}
                    className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500 bg-white">
                    <option value="No">No</option>
                    <option value="Yes">Yes</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-neutral-700 mb-2">
                    Select Brand <span className="text-xs font-normal text-neutral-500">(Optional)</span>
                  </label>
                  <select
                    name="brand"
                    value={formData.brand}
                    onChange={handleChange}
                    className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500 bg-white">
                    <option value="">
                      {brands.length > 0 ? "Select Brand" : "Select Brand (No brands available)"}
                    </option>
                    {brands.map((brand) => (
                      <option key={brand._id} value={brand._id}>
                        {brand.name}
                      </option>
                    ))}
                  </select>
                  {brands.length === 0 && (
                    <p className="mt-1 text-xs text-neutral-500">
                      No brands currently added by Admin. Brand selection is optional.
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-sm font-medium text-neutral-700 mb-2">
                    Product Barcode / EAN / UPC <span className="text-xs text-neutral-400 font-normal">(Optional)</span>
                  </label>
                  <input
                    type="text"
                    name="barcode"
                    value={formData.barcode}
                    onChange={handleChange}
                    placeholder="e.g. 8901234567890"
                    className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 font-mono text-sm"
                  />
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-neutral-700 mb-2">
                  Product Small Description
                </label>
                <textarea
                  name="smallDescription"
                  value={formData.smallDescription}
                  onChange={handleChange}
                  placeholder="Enter Product Small Description"
                  rows={4}
                  className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500 resize-none"
                />
              </div>
            </div>
          </div>

          {/* Wholesale Configuration Section */}
          <div className="bg-white rounded-lg shadow-sm border border-neutral-200 overflow-hidden">
            <div className="bg-gradient-to-r from-teal-700 to-teal-900 text-white px-4 sm:px-6 py-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-lg">🏷️</span>
                <h2 className="text-lg font-semibold">Wholesale Pricing & MOQ</h2>
              </div>
              <span className={`text-xs px-2.5 py-1 rounded-full font-medium ${formData.wholesaleEnabled === "Yes" ? "bg-teal-300 text-teal-950 font-bold" : "bg-neutral-600 text-neutral-200"}`}>
                {formData.wholesaleEnabled === "Yes" ? "Wholesale Enabled" : "Wholesale Disabled"}
              </span>
            </div>
            <div className="p-4 sm:p-6 space-y-4">
              {/* Informational Clarity Notice */}
              <div className="p-3 bg-teal-50 border border-teal-200 rounded-lg text-xs text-teal-900">
                <p className="font-semibold">Wholesale Selling Capability</p>
                <p className="text-teal-700 mt-0.5">
                  Wholesale is an optional selling capability. Your delivery method still depends on the product's commerce type.
                </p>
                {formData.productType === "ECOMMERCE" ? (
                  <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5 mt-2 font-medium">
                    📦 Wholesale Ecommerce products are shipped by courier.
                  </p>
                ) : (
                  <p className="text-xs text-teal-800 bg-teal-50 border border-teal-200 rounded-md px-2.5 py-1.5 mt-2 font-medium">
                    ⚡ Wholesale Quick Commerce products are delivered by local delivery.
                  </p>
                )}
              </div>

              {/* Status and Eligibility Warnings */}
              <div className="space-y-2">
                {user?.wholesaleEnabled === false && (
                  <div className="p-3.5 bg-amber-50 border border-amber-300 rounded-lg text-xs text-amber-900 flex items-start gap-2">
                    <span className="text-base">🔒</span>
                    <div>
                      <p className="font-bold">Wholesale selling is not enabled for your seller account.</p>
                      <p className="text-amber-800 mt-0.5">
                        Your account currently does not have wholesale capabilities active. Contact the platform administrator to request wholesale selling access.
                      </p>
                    </div>
                  </div>
                )}
                {appSettings.wholesaleSettings?.wholesaleEnabled === false && (
                  <div className="p-3 bg-neutral-100 border border-neutral-300 rounded-lg text-xs text-neutral-700 flex items-center gap-2">
                    <span>ℹ️</span>
                    <span><strong>Global Wholesale Disabled:</strong> Wholesale is currently disabled platform-wide by Admin.</span>
                  </div>
                )}
                {formData.category && selectedCategory && selectedCategory.wholesaleEnabled === false && (
                  <div className="p-3 bg-neutral-100 border border-neutral-300 rounded-lg text-xs text-neutral-700 flex items-center gap-2">
                    <span>ℹ️</span>
                    <span><strong>Category Wholesale Inactive:</strong> The category &ldquo;{selectedCategory.name}&rdquo; has wholesale disabled.</span>
                  </div>
                )}
              </div>

              {user?.wholesaleEnabled === false ? (
                <div className="p-4 bg-neutral-50 rounded-lg border border-neutral-200 text-sm text-neutral-500 italic">
                  Wholesale configuration is disabled because your seller account is not wholesale-enabled.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-neutral-700 mb-2">
                      Enable Wholesale for this Product?
                    </label>
                    <select
                      name="wholesaleEnabled"
                      value={formData.wholesaleEnabled}
                      onChange={handleChange}
                      className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 bg-white">
                      <option value="No">No (Retail Only)</option>
                      <option value="Yes">Yes (Wholesale Available)</option>
                    </select>
                  </div>

                  {formData.wholesaleEnabled === "Yes" && (
                    <>
                      <div>
                        <label className="block text-sm font-medium text-neutral-700 mb-2">
                          Wholesale Unit Price (₹) <span className="text-red-500">*</span>
                        </label>
                        <input
                          type="number"
                          min="0.01"
                          step="any"
                          name="wholesalePrice"
                          value={formData.wholesalePrice}
                          onChange={handleChange}
                          placeholder="e.g. 150"
                          required={formData.wholesaleEnabled === "Yes"}
                          className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
                        />
                        {minRetailPrice > 0 && (
                          <p className="text-xs text-neutral-500 mt-1">
                            Must be strictly less than retail price (Lowest Retail: ₹{minRetailPrice})
                          </p>
                        )}
                        {formData.wholesalePrice && minRetailPrice > 0 && parseFloat(formData.wholesalePrice) >= minRetailPrice && (
                          <p className="text-xs text-red-600 font-semibold mt-1">
                            ⚠️ Wholesale price (₹{formData.wholesalePrice}) must be strictly less than retail price (₹{minRetailPrice}).
                          </p>
                        )}
                      </div>

                      <div>
                        <label className="block text-sm font-medium text-neutral-700 mb-2">
                          Wholesale Minimum Order Qty (MOQ) <span className="text-red-500">*</span>
                        </label>
                        <input
                          type="number"
                          min="1"
                          step="1"
                          name="wholesaleMinimumQuantity"
                          value={formData.wholesaleMinimumQuantity}
                          onChange={handleChange}
                          placeholder={appSettings.wholesaleSettings?.defaultWholesaleMinimumQuantity?.toString() || "10"}
                          required={formData.wholesaleEnabled === "Yes"}
                          className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
                        />
                        <p className="text-xs text-neutral-500 mt-1">
                          Minimum units per wholesale order (Default: {appSettings.wholesaleSettings?.defaultWholesaleMinimumQuantity || 10})
                        </p>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* SEO Content Section — temporarily hidden (not yet used on storefront) */}
          <div className="hidden bg-white rounded-lg shadow-sm border border-neutral-200 overflow-hidden">
            <div className="bg-teal-600 text-white px-4 sm:px-6 py-3">
              <h2 className="text-lg font-semibold">SEO Content</h2>
            </div>
            <div className="p-4 sm:p-6 space-y-4">
              <div>
                <label className="block text-sm font-medium text-neutral-700 mb-2">
                  Title
                </label>
                <input
                  type="text"
                  name="seoTitle"
                  value={formData.seoTitle}
                  onChange={handleChange}
                  placeholder="Enter SEO Title"
                  className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-neutral-700 mb-2">
                  SEO Keywords
                </label>
                <input
                  type="text"
                  name="seoKeywords"
                  value={formData.seoKeywords}
                  onChange={handleChange}
                  placeholder="Enter SEO Keywords"
                  className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-neutral-700 mb-2">
                  SEO Image Alt Text
                </label>
                <input
                  type="text"
                  name="seoImageAlt"
                  value={formData.seoImageAlt}
                  onChange={handleChange}
                  placeholder="Enter SEO Image Alt Text"
                  className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-neutral-700 mb-2">
                  SEO Description
                </label>
                <textarea
                  name="seoDescription"
                  value={formData.seoDescription}
                  onChange={handleChange}
                  placeholder="Enter SEO Description"
                  rows={4}
                  className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500 resize-none"
                />
              </div>
            </div>
          </div>

          {/* Add Variation Section */}
          <div
            id="section-variations"
            className={`bg-white rounded-lg shadow-sm border overflow-hidden ${
              fieldErrors.variations
                ? "border-red-500 ring-2 ring-red-200"
                : "border-neutral-200"
            }`}>
            <div className="bg-teal-600 text-white px-4 sm:px-6 py-3">
              <h2 className="text-lg font-semibold">Add Variation</h2>
            </div>
            <div className="p-4 sm:p-6 space-y-4">
              {fieldErrors.variations && variations.length === 0 && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 font-medium flex items-center gap-2">
                  <span>⚠️</span>
                  <span>
                    At least one variation is required. Enter Title (e.g. 100g or Standard) and Price below, then click "Add Variation".
                  </span>
                </div>
              )}
              <div>
                <label className="block text-sm font-medium text-neutral-700 mb-2">
                  Select Product Variation Type
                </label>
                <select
                  name="variationType"
                  value={formData.variationType}
                  onChange={handleChange}
                  className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500 bg-white">
                  <option value="">Select Product Type</option>
                  <option value="Size">Size</option>
                  <option value="Weight">Weight</option>
                  <option value="Color">Color</option>
                  <option value="Pack">Pack</option>
                </select>
              </div>

              {/* Variation Form */}
              <div className="grid grid-cols-1 md:grid-cols-6 gap-4 p-4 bg-neutral-50 rounded-lg">
                <div>
                  <label className="block text-sm font-medium text-neutral-700 mb-2">
                    Title (e.g., 100g)
                  </label>
                  <input
                    type="text"
                    value={variationForm.title}
                    onChange={(e) =>
                      setVariationForm({
                        ...variationForm,
                        title: e.target.value,
                      })
                    }
                    placeholder="100g"
                    className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-neutral-700 mb-2">
                    Price *
                  </label>
                  <input
                    type="number"
                    value={variationForm.price}
                    onChange={(e) =>
                      setVariationForm({
                        ...variationForm,
                        price: e.target.value,
                      })
                    }
                    placeholder="100"
                    min="0"
                    step="0.01"
                    className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-neutral-700 mb-2">
                    Discounted Price
                  </label>
                  <input
                    type="number"
                    value={variationForm.discPrice}
                    onChange={(e) =>
                      setVariationForm({
                        ...variationForm,
                        discPrice: e.target.value,
                      })
                    }
                    placeholder="80"
                    min="0"
                    step="0.01"
                    className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-neutral-700 mb-2">
                    Stock
                  </label>
                  <input
                    type="number"
                    min="0"
                    disabled={variationForm.unlimitedStock}
                    value={variationForm.unlimitedStock ? "" : variationForm.stock}
                    onChange={(e) =>
                      setVariationForm({
                        ...variationForm,
                        stock: e.target.value,
                      })
                    }
                    placeholder={variationForm.unlimitedStock ? "Unlimited" : "0"}
                    className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 disabled:bg-neutral-100"
                  />
                  <label className="mt-1.5 flex items-center gap-1.5 text-xs font-medium text-neutral-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={variationForm.unlimitedStock}
                      onChange={(e) => setVariationForm({ ...variationForm, unlimitedStock: e.target.checked })}
                      className="h-3.5 w-3.5 accent-teal-600"
                    />
                    Unlimited stock (never goes out of stock)
                  </label>
                </div>
                <div>
                  <label className="block text-sm font-medium text-neutral-700 mb-2">
                    Barcode (Optional)
                  </label>
                  <input
                    type="text"
                    value={variationForm.barcode}
                    onChange={(e) =>
                      setVariationForm({
                        ...variationForm,
                        barcode: e.target.value,
                      })
                    }
                    placeholder="Variation Barcode"
                    className="w-full px-4 py-2 border border-neutral-300 rounded-lg font-mono text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
                  />
                </div>
                <div className="flex items-end">
                  <button
                    type="button"
                    onClick={addVariation}
                    className="w-full px-4 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-lg font-medium">
                    Add Variation
                  </button>
                </div>
              </div>

              {/* Variations List */}
              {variations.length > 0 && (
                <div className="mt-4">
                  <h3 className="text-sm font-medium text-neutral-700 mb-2">
                    Added Variations:
                  </h3>
                  <div className="space-y-2">
                    {variations.map((variation, index) => (
                      <div
                        key={index}
                        className="flex items-center justify-between p-3 bg-white border border-neutral-200 rounded-lg">
                        <div className="flex-1">
                          <span className="font-medium">{variation.title}</span>{" "}
                          - ₹{variation.price}
                          {variation.discPrice > 0 && (
                            <span className="text-green-600 ml-2">
                              (₹{variation.discPrice})
                            </span>
                          )}
                          {variation.barcode && (
                            <span className="text-neutral-500 text-xs ml-3 font-mono bg-neutral-100 px-1.5 py-0.5 rounded">
                              Barcode: {variation.barcode}
                            </span>
                          )}
                          <span className="ml-4 text-sm text-neutral-600">
                            Stock:{" "}
                            {variation.unlimitedStock
                              ? "Unlimited"
                              : variation.stock}{" "}
                            | Status: {variation.status}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => removeVariation(index)}
                          className="text-red-600 hover:text-red-700 ml-4">
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Add Other Details Section */}
          <div className="bg-white rounded-lg shadow-sm border border-neutral-200 overflow-hidden">
            <div className="bg-teal-600 text-white px-4 sm:px-6 py-3">
              <h2 className="text-lg font-semibold">Add Other Details</h2>
            </div>
            <div className="p-4 sm:p-6 space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-neutral-700 mb-2">
                    Manufacturer
                  </label>
                  <input
                    type="text"
                    name="manufacturer"
                    value={formData.manufacturer}
                    onChange={handleChange}
                    placeholder="Enter Manufacturer"
                    className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-neutral-700 mb-2">
                    Made In
                  </label>
                  <input
                    type="text"
                    name="madeIn"
                    value={formData.madeIn}
                    onChange={handleChange}
                    placeholder="Enter Made In"
                    className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-neutral-700 mb-2">
                    Select Tax
                  </label>
                  <select
                    name="tax"
                    value={formData.tax}
                    onChange={handleChange}
                    className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500 bg-white">
                    <option value="">Select Tax</option>
                    {taxes.map((tax) => (
                      <option key={tax._id} value={tax._id}>
                        {tax.name} ({tax.percentage}%)
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-neutral-700 mb-2">
                    is Returnable?
                  </label>
                  <select
                    name="isReturnable"
                    value={formData.isReturnable}
                    onChange={handleChange}
                    className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500 bg-white">
                    <option value="No">No</option>
                    <option value="Yes">Yes</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-neutral-700 mb-2">
                    Max Return Days
                  </label>
                  <input
                    type="number"
                    name="maxReturnDays"
                    value={formData.maxReturnDays}
                    onChange={handleChange}
                    placeholder="Enter Max Return Days"
                    className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-neutral-700 mb-2">
                    Food Type (Veg / Non-Veg)
                  </label>
                  <div className="flex items-center gap-2">
                    <select
                      name="foodType"
                      value={formData.foodType}
                      onChange={handleChange}
                      className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 bg-white">
                      <option value="">Not a food item (no mark)</option>
                      <option value="VEG">Veg (green mark)</option>
                      <option value="NON_VEG">Non-Veg / contains egg (red mark)</option>
                    </select>
                    <FoodTypeMark foodType={formData.foodType} size={18} />
                  </div>
                  <p className="mt-1 text-xs text-neutral-500">Shown on the product for customers. Egg counts as Non-Veg (FSSAI).</p>
                </div>
                <div>
                  <label className="block text-sm font-medium text-neutral-700 mb-2">
                    FSSAI Lic. No.
                  </label>
                  <input
                    type="text"
                    name="fssaiLicNo"
                    value={formData.fssaiLicNo}
                    onChange={handleChange}
                    placeholder="Enter FSSAI Lic. No."
                    className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-neutral-700 mb-2">
                    Total allowed quantity
                  </label>
                  <input
                    type="number"
                    name="totalAllowedQuantity"
                    value={formData.totalAllowedQuantity}
                    onChange={handleChange}
                    placeholder="Enter Total allowed quantit"
                    className="w-full px-4 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500"
                  />
                  <p className="text-xs text-neutral-500 mt-1">
                    Keep blank if no such limit
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Add Images Section */}
          <div className="bg-white rounded-lg shadow-sm border border-neutral-200 overflow-hidden">
            <div className="bg-teal-600 text-white px-4 sm:px-6 py-3">
              <h2 className="text-lg font-semibold">Add Images</h2>
            </div>
            <div className="p-4 sm:p-6 space-y-6">
              {uploadError && (
                <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg">
                  {uploadError}
                </div>
              )}
              {successMessage && (
                <div className="bg-green-50 border border-green-200 text-green-700 px-4 py-3 rounded-lg">
                  {successMessage}
                </div>
              )}
              <div>
                <label className="block text-sm font-medium text-neutral-700 mb-2">
                  Product Main Image <span className="text-red-500">*</span>
                </label>
                <label className="block border-2 border-dashed border-neutral-300 rounded-lg p-8 text-center hover:border-teal-500 transition-colors cursor-pointer">
                  {mainImagePreview ? (
                    <div className="space-y-2">
                      <img
                        src={mainImagePreview}
                        alt="Main product preview"
                        className="max-h-48 mx-auto rounded-lg object-cover"
                      />
                      <p className="text-sm text-neutral-600">
                        {mainImageFile?.name}
                      </p>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.preventDefault();
                          setMainImageFile(null);
                          setMainImagePreview("");
                          // Also drop the saved image, otherwise saving keeps the old one
                          setFormData((prev) => ({ ...prev, mainImageUrl: "" }));
                        }}
                        className="text-sm text-red-600 hover:text-red-700">
                        Remove
                      </button>
                    </div>
                  ) : (
                    <div>
                      <svg
                        width="48"
                        height="48"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className="mx-auto mb-2 text-neutral-400">
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                        <polyline points="17 8 12 3 7 8"></polyline>
                        <line x1="12" y1="3" x2="12" y2="15"></line>
                      </svg>
                      <p className="text-sm text-neutral-600 font-medium">
                        Upload Main Image
                      </p>
                      <p className="text-xs text-neutral-500 mt-1">
                        Max 50MB, JPG/PNG/WEBP
                      </p>
                    </div>
                  )}
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleMainImageChange}
                    className="hidden"
                    disabled={uploading}
                  />
                </label>
              </div>
              <div>
                <label className="block text-sm font-medium text-neutral-700 mb-2">
                  Product Gallery Images (Optional)
                </label>
                <div className="block border-2 border-dashed border-neutral-300 rounded-lg p-8 text-center bg-white">
                  {galleryImagePreviews.length > 0 ? (
                    <div className="space-y-4">
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                        {galleryImagePreviews.map((preview, index) => (
                          <div key={index} className="relative group">
                            <img
                              src={preview}
                              alt={`Gallery ${index + 1}`}
                              className="w-full h-32 object-cover rounded-lg shadow-sm"
                            />
                            <button
                              type="button"
                              onClick={() => removeGalleryImage(index)}
                              className="absolute top-1 right-1 bg-red-600 text-white rounded-full p-1.5 hover:bg-red-700 shadow-md transition-colors opacity-100 md:opacity-0 md:group-hover:opacity-100"
                              title="Remove image">
                              <svg
                                width="14"
                                height="14"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2.5"
                                strokeLinecap="round"
                                strokeLinejoin="round">
                                <line x1="18" y1="6" x2="6" y2="18"></line>
                                <line x1="6" y1="6" x2="18" y2="18"></line>
                              </svg>
                            </button>
                          </div>
                        ))}
                        {/* Visual "Add More" Placeholder - Acts as Label for Input */}
                        <label
                          htmlFor="gallery-image-upload"
                          className="w-full h-32 border-2 border-dashed border-neutral-300 rounded-lg flex flex-col items-center justify-center text-neutral-400 hover:text-teal-600 hover:border-teal-500 hover:bg-teal-50 transition-all bg-neutral-50 cursor-pointer">
                          <svg
                            width="32"
                            height="32"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            className="mb-1">
                            <line x1="12" y1="5" x2="12" y2="19"></line>
                            <line x1="5" y1="12" x2="19" y2="12"></line>
                          </svg>
                          <span className="text-xs font-semibold">Add Image</span>
                        </label>
                      </div>
                      <p className="text-sm text-neutral-600">
                        {galleryImagePreviews.length} of {MAX_GALLERY_IMAGES} images
                      </p>
                    </div>
                  ) : (
                    <label
                      htmlFor="gallery-image-upload"
                      className="cursor-pointer block w-full h-full">
                      <div className="flex flex-col items-center justify-center">
                        <svg
                          width="48"
                          height="48"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          className="mx-auto mb-2 text-neutral-400">
                          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                          <polyline points="17 8 12 3 7 8"></polyline>
                          <line x1="12" y1="3" x2="12" y2="15"></line>
                        </svg>
                        <p className="text-sm text-neutral-600 font-medium">
                          Upload Other Product Images Here
                        </p>
                        <p className="text-xs text-neutral-500 mt-1">
                          Max 50MB per image, up to 10 images
                        </p>
                      </div>
                    </label>
                  )}
                  <input
                    id="gallery-image-upload"
                    type="file"
                    accept="image/*"
                    multiple
                    onChange={handleGalleryImagesChange}
                    className="hidden"
                    disabled={uploading}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Shop by Store option removed: a product marked "store only" disappears from every normal page. */}

          {/* Submit Button */}
          <div className="pb-6">
            {uploadError && (
              <div
                id="bottom-submit-error"
                className="mb-4 bg-red-50 border-2 border-red-400 text-red-900 px-4 py-3.5 rounded-xl shadow-lg flex items-start gap-3">
                <div className="text-red-600 font-bold text-xl mt-0.5">⚠️</div>
                <div className="flex-1">
                  <h4 className="font-bold text-sm text-red-950 uppercase tracking-wide">
                    Cannot Add Product
                  </h4>
                  <p className="text-sm font-medium mt-0.5 text-red-800 leading-relaxed">
                    {uploadError}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setUploadError("")}
                  className="text-red-400 hover:text-red-700 font-bold text-xl px-1">
                  &times;
                </button>
              </div>
            )}
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={uploading}
                className={`px-8 py-3 rounded-lg font-medium text-lg transition-colors shadow-sm ${uploading
                  ? "bg-neutral-400 cursor-not-allowed text-white"
                  : "bg-teal-600 hover:bg-teal-700 text-white"
                  }`}>
                {uploading
                  ? "Processing..."
                  : id
                    ? "Update Product"
                    : "Add Product"}
              </button>
            </div>
          </div>
        </form>
      </div >
    </div >
  );
}

