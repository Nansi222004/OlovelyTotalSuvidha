import { useState, useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  getProducts,
  deleteProduct,
  Product,
  ProductVariation,
} from "../../../services/api/productService";
import {
  getCategories,
  Category as apiCategory,
} from "../../../services/api/categoryService";
import { useAuth } from "../../../context/AuthContext";
import { useSellerChannel } from "../../../context/SellerChannelContext";
import { useToast } from "../../../context/ToastContext";
import StarRating from "../../../components/ui/StarRating";
import { isUnlimitedStock } from "../../../utils/stockDisplay";

// ... (interfaces remain same)

export default function SellerProductList() {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>("");
  const [searchTerm, setSearchTerm] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("All Products");
  const [stockFilter, setStockFilter] = useState("All Products");
  const [rowsPerPage, setRowsPerPage] = useState(10);
  const [currentPage, setCurrentPage] = useState(1);
  const [expandedProducts, setExpandedProducts] = useState<Set<string>>(
    new Set()
  );
  const [sortColumn, setSortColumn] = useState<string | null>(null);
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("asc");
  const [totalPages, setTotalPages] = useState(1);
  const [paginationInfo, setPaginationInfo] = useState<{
    page: number;
    limit: number;
    total: number;
    pages: number;
  } | null>(null);
  const [allCategories, setAllCategories] = useState<apiCategory[]>([]);
  const { user } = useAuth();
  const { activeChannel } = useSellerChannel();

  // Reset pagination and category filter when active channel switches
  useEffect(() => {
    setCurrentPage(1);
    setCategoryFilter("");
  }, [activeChannel]);

  // Fetch categories filtered by active channel
  useEffect(() => {
    const fetchCats = async () => {
      try {
        const params: any = {};
        if (activeChannel) {
          params.channel = activeChannel;
        }
        const response = await getCategories(params);
        if (response.success && response.data) {
          setAllCategories(response.data);
        }
      } catch (err) {
        console.error("Failed to fetch categories:", err);
      }
    };
    fetchCats();
  }, [activeChannel]);

  const buildQueryParams = (pageNum: number, pageLimit: number) => {
    const serverSortMap: Record<string, string> = {
      productName: "productName",
      price: "price",
      discPrice: "discPrice",
      stock: "stock",
      createdAt: "createdAt",
    };
    const params: any = {
      page: pageNum,
      limit: pageLimit,
      sortBy: (sortColumn && serverSortMap[sortColumn]) || "createdAt",
      sortOrder: sortDirection,
    };

    if (searchTerm) params.search = searchTerm;
    if (categoryFilter) params.category = categoryFilter;
    if (statusFilter === "Published") params.status = "published";
    else if (statusFilter === "Unpublished") params.status = "unpublished";
    if (stockFilter === "In Stock") params.stock = "inStock";
    else if (stockFilter === "Out of Stock") params.stock = "outOfStock";
    else if (stockFilter === "Low on Stock") params.stock = "lowStock";
    if (activeChannel) params.channel = activeChannel;
    return params;
  };

  // Fetch products
  const fetchProducts = async () => {
    setLoading(true);
    setError("");
    try {
      const params = buildQueryParams(currentPage, rowsPerPage);

      const response = await getProducts(params);
      if (response.success && response.data) {
        setProducts(response.data);
        // Extract pagination info if available
        if (response.pagination) {
          setTotalPages(response.pagination.pages);
          setPaginationInfo(response.pagination);
        } else {
          // Fallback: calculate pages from data length if pagination not available
          setTotalPages(Math.ceil(response.data.length / rowsPerPage));
          setPaginationInfo(null);
        }
      } else {
        setError(response.message || "Failed to fetch products");
      }
    } catch (err: any) {
      setError(
        err.response?.data?.message || err.message || "Failed to fetch products"
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchProducts();
  }, [
    currentPage,
    rowsPerPage,
    searchTerm,
    categoryFilter,
    statusFilter,
    stockFilter,
    sortColumn,
    sortDirection,
    activeChannel,
  ]);

  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [productToDelete, setProductToDelete] = useState<string | null>(null);

  const handleDeleteClick = (productId: string) => {
    setProductToDelete(productId);
    setDeleteModalOpen(true);
  };

  const confirmDelete = async () => {
    if (!productToDelete) return;

    try {
      const response = await deleteProduct(productToDelete);
      if (
        response.success ||
        response.message === "Product deleted successfully"
      ) {
        fetchProducts();
        setDeleteModalOpen(false);
        setProductToDelete(null);
      } else {
        showToast(response.message || "Failed to delete product", "error");
        setDeleteModalOpen(false);
        setProductToDelete(null);
      }
    } catch (error: any) {
      console.error("Error deleting product:", error);
      showToast(error?.response?.data?.message || error?.message || "Failed to delete product", "error");
      setDeleteModalOpen(false);
      setProductToDelete(null);
    }
  };

  const handleEdit = (productId: string) => {
    navigate(`/seller/product/edit/${productId}`);
  };

  const copyToClipboard = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    showToast(`${label} copied to clipboard`, "success");
  };

  // ... (rest of logic: flatten, filter, sort)

  // Flatten products with variations for display
  // Handle products with no variations by creating a default variation entry
  const allVariations = products.flatMap((product) => {
    // If product has no variations, create a default one
    if (!product.variations || product.variations.length === 0) {
      return [{
        variationId: `${product._id}-default`,
        productName: product.productName,
        sellerName: user?.storeName || "",
        productImage:
          product.mainImage ||
          product.mainImageUrl ||
          "/assets/product-placeholder.jpg",
        brandName: (product.brand as any)?.name || "-",
        category: (product.category as any)?.name || "-",
        subCategory: (product.subcategory as any)?.name || "-",
        price: (product as any).price || 0,
        discPrice: (product as any).discPrice || 0,
        variation: "Default",
        stock: (product as any).stock ?? 0,
        isPopular: product.popular,
        productId: product._id,
        rating: product.rating || 0,
        reviewsCount: product.reviewsCount || 0,
      }];
    }
    // If product has variations, map them
    return product.variations.map((variation, index) => ({
      variationId: variation._id || `${product._id}-${index}`,
      productName: product.productName,
      sellerName: user?.storeName || "",
      productImage:
        product.mainImage ||
        product.mainImageUrl ||
        "/assets/product-placeholder.jpg",
      brandName: (product.brand as any)?.name || "-",
      category: (product.category as any)?.name || "-",
      subCategory: (product.subcategory as any)?.name || "-",
      price: variation.price,
      discPrice: variation.discPrice,
      variation:
        variation.title || variation.value || variation.name || "Default",
      stock: variation.stock !== undefined ? variation.stock : ((product as any).stock ?? 0),
      unlimitedStock: Boolean((variation as any).unlimitedStock || (product as any).unlimitedStock),
      isPopular: product.popular,
      productId: product._id,
      rating: product.rating || 0,
      reviewsCount: product.reviewsCount || 0,
    }));
  });

  // Filter variations
  // Since we are using server-side filtering (triggered by useEffect dependencies), 
  // the 'products' array is already filtered by the backend.
  // Defense-in-depth: ensure variations strictly match activeChannel if defined on product
  let filteredVariations = allVariations;
  if (activeChannel) {
    filteredVariations = filteredVariations.filter((v: any) => {
      const parentProd = products.find((p) => p._id === v.productId);
      if (parentProd && parentProd.productType) {
        return parentProd.productType === activeChannel || (parentProd.productType as any) === "BOTH";
      }
      return true;
    });
  }

  // Sort variations
  if (sortColumn) {
    filteredVariations.sort((a, b) => {
      let aVal: any = a[sortColumn as keyof typeof a];
      let bVal: any = b[sortColumn as keyof typeof b];
      if (typeof aVal === "string" || typeof bVal === "string") {
        aVal = String(aVal ?? "").toLowerCase();
        bVal = String(bVal ?? "").toLowerCase();
      }
      if (sortColumn === "stock") {
        aVal = Number(a.stock ?? 0);
        bVal = Number(b.stock ?? 0);
      }
      if (sortDirection === "asc") {
        return aVal > bVal ? 1 : -1;
      } else {
        return aVal < bVal ? 1 : -1;
      }
    });
  }

  // When backend returns pagination metadata, use server-side paging directly so all variations
  // of the products returned on the current page are rendered without extra slicing.
  const useServerPagination = paginationInfo !== null;
  const displayTotalPages = useServerPagination
    ? Math.max(1, totalPages)
    : Math.max(1, Math.ceil(filteredVariations.length / rowsPerPage));

  // Calculate start and end indices for display (product-based when server paginated)
  const startIndex = useServerPagination
    ? paginationInfo!.total === 0
      ? 0
      : (paginationInfo!.page - 1) * paginationInfo!.limit
    : (currentPage - 1) * rowsPerPage;
  const endIndex = useServerPagination
    ? Math.min(paginationInfo!.page * paginationInfo!.limit, paginationInfo!.total)
    : Math.min(currentPage * rowsPerPage, filteredVariations.length);

  // Only slice client-side if server pagination metadata is absent
  const displayedVariations = useServerPagination
    ? filteredVariations
    : filteredVariations.slice(startIndex, endIndex);

  const handleSort = (column: string) => {
    if (sortColumn === column) {
      setSortDirection(sortDirection === "asc" ? "desc" : "asc");
    } else {
      setSortColumn(column);
      setSortDirection("asc");
    }
    setCurrentPage(1);
  };

  const toggleProduct = (productId: string) => {
    setExpandedProducts((prev) => {
      const newSet = new Set(prev);
      if (newSet.has(productId)) {
        newSet.delete(productId);
      } else {
        newSet.add(productId);
      }
      return newSet;
    });
  };

  const SortIcon = ({ column }: { column: string }) => (
    <span className="text-neutral-300 text-[10px]">
      {sortColumn === column ? (sortDirection === "asc" ? "↑" : "↓") : "⇅"}
    </span>
  );

  // Get unique categories for filter
  const categories = allCategories.map((cat) => cat.name);

  return (
    <div className="flex flex-col h-full">
      {/* Page Header */}
      <div className="flex justify-between items-center mb-6">
        <h1 className="text-2xl font-semibold text-neutral-800">
          Product List
        </h1>
        <div className="text-sm text-blue-500">
          <Link to="/seller" className="cursor-pointer hover:underline">Home</Link>{" "}
          <span className="text-neutral-400">/</span>{" "}
          <span className="text-neutral-600">Product List</span>
        </div>
      </div>

      {/* Content Card */}
      <div className="bg-white rounded-lg shadow-sm border border-neutral-200 flex-1 flex flex-col">
        <div className="p-4 border-b border-neutral-100 font-medium text-neutral-700 flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <span>View Product List</span>
            {activeChannel === "QUICK_COMMERCE" && (
              <span className="text-xs font-bold px-2 py-0.5 rounded-full border bg-emerald-50 text-emerald-700 border-emerald-200">
                ⚡ Quick Commerce
              </span>
            )}
            {activeChannel === "ECOMMERCE" && (
              <span className="text-xs font-bold px-2 py-0.5 rounded-full border bg-blue-50 text-blue-700 border-blue-200">
                📦 Ecommerce
              </span>
            )}
          </div>
          <button
            onClick={() => navigate("/seller/product/add")}
            className="px-3 py-1.5 bg-teal-600 hover:bg-teal-700 text-white rounded text-xs sm:text-sm font-semibold transition-colors flex items-center gap-1.5"
          >
            <span>+</span> Add New Product
          </button>
        </div>

        {/* Filters and Controls */}
        <div className="p-4 flex flex-col sm:flex-row flex-wrap gap-4 items-start sm:items-center justify-between border-b border-neutral-100">
          <div className="flex flex-wrap gap-3">
            <div>
              <label className="block text-xs text-neutral-600 mb-1">
                Filter By Category
              </label>
              <select
                value={categoryFilter}
                onChange={(e) => {
                  setCategoryFilter(e.target.value);
                  setCurrentPage(1);
                }}
                className="bg-white border border-neutral-300 rounded py-1.5 px-3 text-sm focus:ring-1 focus:ring-teal-500 focus:outline-none cursor-pointer">
                <option value="">All Category</option>
                {allCategories.map((cat) => (
                  <option key={cat._id} value={cat._id}>
                    {cat.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-neutral-600 mb-1">
                Filter by Status
              </label>
              <select
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setCurrentPage(1);
                }}
                className="bg-white border border-neutral-300 rounded py-1.5 px-3 text-sm focus:ring-1 focus:ring-teal-500 focus:outline-none cursor-pointer">
                <option value="All Products">All Products</option>
                <option value="Published">Published</option>
                <option value="Unpublished">Unpublished</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-neutral-600 mb-1">
                Filter by Stock
              </label>
              <select
                value={stockFilter}
                onChange={(e) => {
                  setStockFilter(e.target.value);
                  setCurrentPage(1);
                }}
                className="bg-white border border-neutral-300 rounded py-1.5 px-3 text-sm focus:ring-1 focus:ring-teal-500 focus:outline-none cursor-pointer">
                <option value="All Products">All Products</option>
                <option value="In Stock">In Stock</option>
                <option value="Out of Stock">Out of Stock</option>
                <option value="Low on Stock">Low on Stock</option>
              </select>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-2">
              <span className="text-sm text-neutral-600">Show</span>
              <select
                value={rowsPerPage}
                onChange={(e) => {
                  setRowsPerPage(Number(e.target.value));
                  setCurrentPage(1);
                }}
                className="bg-white border border-neutral-300 rounded py-1.5 px-3 text-sm focus:ring-1 focus:ring-teal-500 focus:outline-none cursor-pointer">
                <option value={10}>10</option>
                <option value={20}>20</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
            </div>
            <button
              onClick={async () => {
                try {
                  const res = await getProducts(buildQueryParams(1, 10000));
                  const exportList = (res.success && res.data ? res.data : products).flatMap((product) => {
                    if (!product.variations || product.variations.length === 0) {
                      return [{
                        productId: product._id,
                        variationId: `${product._id}-default`,
                        productName: product.productName,
                        sellerName: user?.storeName || "",
                        brandName: (product.brand as any)?.name || "-",
                        category: (product.category as any)?.name || "-",
                        price: (product as any).price || 0,
                        discPrice: (product as any).discPrice || 0,
                        variation: "Default",
                        stock: (product as any).stock ?? 0,
                      }];
                    }
                    return product.variations.map((v, idx) => ({
                      productId: product._id,
                      variationId: v._id || `${product._id}-${idx}`,
                      productName: product.productName,
                      sellerName: user?.storeName || "",
                      brandName: (product.brand as any)?.name || "-",
                      category: (product.category as any)?.name || "-",
                      price: v.price,
                      discPrice: v.discPrice,
                      variation: v.title || v.value || v.name || "Default",
                      stock: (v as any).unlimitedStock ? "Unlimited" : (v.stock !== undefined ? v.stock : ((product as any).stock ?? 0)),
                    }));
                  });
                  const headers = [
                    "Product Id",
                    "Variation Id",
                    "Product Name",
                    "Seller Name",
                    "Brand Name",
                    "Category",
                    "Price",
                    "Disc Price",
                    "Variation",
                    "Stock",
                  ];
                  const csvContent = [
                    headers.join(","),
                    ...exportList.map((v) =>
                      [
                        v.productId,
                        v.variationId,
                        `"${String(v.productName || "").replace(/"/g, '""')}"`,
                        `"${String(v.sellerName || "").replace(/"/g, '""')}"`,
                        `"${String(v.brandName || "").replace(/"/g, '""')}"`,
                        `"${String(v.category || "").replace(/"/g, '""')}"`,
                        v.price,
                        v.discPrice,
                        `"${String(v.variation || "").replace(/"/g, '""')}"`,
                        v.stock,
                      ].join(",")
                    ),
                  ].join("\n");
                  const blob = new Blob([csvContent], {
                    type: "text/csv;charset=utf-8;",
                  });
                  const link = document.createElement("a");
                  const url = URL.createObjectURL(blob);
                  link.setAttribute("href", url);
                  link.setAttribute(
                    "download",
                    `products_${new Date().toISOString().split("T")[0]}.csv`
                  );
                  link.style.visibility = "hidden";
                  document.body.appendChild(link);
                  link.click();
                  document.body.removeChild(link);
                } catch {
                  showToast("Failed to export products", "error");
                }
              }}
              className="bg-teal-600 hover:bg-teal-700 text-white px-3 py-1.5 rounded text-sm font-medium flex items-center gap-1 transition-colors">
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                <polyline points="7 10 12 15 17 10"></polyline>
                <line x1="12" y1="15" x2="12" y2="3"></line>
              </svg>
              Export
              <svg
                width="10"
                height="10"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="ml-1">
                <polyline points="6 9 12 15 18 9"></polyline>
              </svg>
            </button>
            <div className="relative">
              <span className="absolute left-2 top-1/2 -translate-y-1/2 text-neutral-400 text-xs">
                Search:
              </span>
              <input
                type="text"
                className="pl-14 pr-3 py-1.5 bg-neutral-100 border-none rounded text-sm focus:ring-1 focus:ring-teal-500 w-48"
                value={searchTerm}
                onChange={(e) => {
                  setSearchTerm(e.target.value);
                  setCurrentPage(1);
                }}
                placeholder=""
              />
            </div>
          </div>
        </div>

        {/* Loading State */}
        {loading && (
          <div className="p-8 text-center text-neutral-400">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-teal-600 mx-auto mb-2"></div>
            Loading products...
          </div>
        )}

        {/* Error State */}
        {error && !loading && (
          <div className="p-8 text-center text-red-600">
            <p>{error}</p>
            <button
              onClick={fetchProducts}
              className="mt-4 px-4 py-2 bg-teal-600 text-white rounded hover:bg-teal-700">
              Retry
            </button>
          </div>
        )}

        {/* Table */}
        {!loading && !error && (
          <div className="overflow-x-auto flex-1">
            <table className="w-full text-left border-collapse border border-neutral-200">
              <thead>
                <tr className="bg-neutral-50 text-xs font-bold text-neutral-800">
                  <th className="p-4 w-16 border border-neutral-200">
                    <div className="flex items-center justify-between">
                      Product Id
                    </div>
                  </th>
                  <th
                    className="p-4 border border-neutral-200 cursor-pointer hover:bg-neutral-100 transition-colors"
                    onClick={() => handleSort("variationId")}>
                    <div className="flex items-center justify-between">
                      Variation Id <SortIcon column="variationId" />
                    </div>
                  </th>
                  <th
                    className="p-4 border border-neutral-200 cursor-pointer hover:bg-neutral-100 transition-colors"
                    onClick={() => handleSort("productName")}>
                    <div className="flex items-center justify-between">
                      Product Name <SortIcon column="productName" />
                    </div>
                  </th>
                  <th className="p-4 border border-neutral-200">
                    <div className="flex items-center justify-between">
                      Rating
                    </div>
                  </th>
                  <th
                    className="p-4 border border-neutral-200 cursor-pointer hover:bg-neutral-100 transition-colors"
                    onClick={() => handleSort("sellerName")}>
                    <div className="flex items-center justify-between">
                      Seller Name <SortIcon column="sellerName" />
                    </div>
                  </th>
                  <th className="p-4 border border-neutral-200">
                    <div className="flex items-center justify-between">
                      product Image
                    </div>
                  </th>
                  <th
                    className="p-4 border border-neutral-200 cursor-pointer hover:bg-neutral-100 transition-colors"
                    onClick={() => handleSort("brandName")}>
                    <div className="flex items-center justify-between">
                      Brand Name <SortIcon column="brandName" />
                    </div>
                  </th>
                  <th
                    className="p-4 border border-neutral-200 cursor-pointer hover:bg-neutral-100 transition-colors"
                    onClick={() => handleSort("category")}>
                    <div className="flex items-center justify-between">
                      Category <SortIcon column="category" />
                    </div>
                  </th>
                  <th
                    className="p-4 border border-neutral-200 cursor-pointer hover:bg-neutral-100 transition-colors"
                    onClick={() => handleSort("subCategory")}>
                    <div className="flex items-center justify-between">
                      SubCategory <SortIcon column="subCategory" />
                    </div>
                  </th>
                  <th
                    className="p-4 border border-neutral-200 cursor-pointer hover:bg-neutral-100 transition-colors"
                    onClick={() => handleSort("price")}>
                    <div className="flex items-center justify-between">
                      Price <SortIcon column="price" />
                    </div>
                  </th>
                  <th
                    className="p-4 border border-neutral-200 cursor-pointer hover:bg-neutral-100 transition-colors"
                    onClick={() => handleSort("discPrice")}>
                    <div className="flex items-center justify-between">
                      Disc Price <SortIcon column="discPrice" />
                    </div>
                  </th>
                  <th
                    className="p-3 border border-neutral-200 cursor-pointer hover:bg-neutral-100 transition-colors whitespace-nowrap"
                    onClick={() => handleSort("variation")}>
                    <div className="flex items-center justify-between">
                      Variation <SortIcon column="variation" />
                    </div>
                  </th>
                  <th
                    className="p-3 border border-neutral-200 cursor-pointer hover:bg-neutral-100 transition-colors whitespace-nowrap"
                    onClick={() => handleSort("stock")}>
                    <div className="flex items-center justify-between">
                      Stock <SortIcon column="stock" />
                    </div>
                  </th>
                  <th className="p-3 border border-neutral-200 whitespace-nowrap text-center">
                    Action
                  </th>
                </tr>
              </thead>
              <tbody>
                {displayedVariations.map((variation, index) => {
                  const isFirstVariation =
                    index === 0 ||
                    displayedVariations[index - 1].productId !==
                    variation.productId;
                  const product = products.find(
                    (p) => p._id === variation.productId
                  );
                  const hasMultipleVariations =
                    product && (product.variations?.length ?? 0) > 1;
                  const isExpanded = expandedProducts.has(variation.productId);
                  if (!isFirstVariation && hasMultipleVariations && !isExpanded) {
                    return null;
                  }

                  return (
                    <tr
                      key={`${variation.productId}-${variation.variationId}`}
                      className="hover:bg-neutral-50 transition-colors text-xs text-neutral-700">
                      <td className="p-3 align-middle border border-neutral-200 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          {isFirstVariation && hasMultipleVariations && (
                            <button
                              onClick={() => toggleProduct(variation.productId)}
                              className="text-blue-600 hover:text-blue-700">
                              <svg
                                width="14"
                                height="14"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                                strokeLinecap="round"
                                strokeLinejoin="round">
                                {isExpanded ? (
                                  <polyline points="6 9 12 15 18 9"></polyline>
                                ) : (
                                  <polyline points="9 18 15 12 9 6"></polyline>
                                )}
                              </svg>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => copyToClipboard(variation.productId, "Product ID")}
                            className="inline-flex items-center gap-1 font-mono text-[11px] text-neutral-600 bg-neutral-100 hover:bg-neutral-200 px-1.5 py-0.5 rounded border border-neutral-200 transition-colors"
                            title={`Click to copy: ${variation.productId}`}>
                            <span>...{variation.productId.slice(-6)}</span>
                          </button>
                        </div>
                      </td>
                      <td className="p-3 align-middle border border-neutral-200 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => copyToClipboard(variation.variationId, "Variation ID")}
                          className="inline-flex items-center gap-1 font-mono text-[11px] text-neutral-600 bg-neutral-100 hover:bg-neutral-200 px-1.5 py-0.5 rounded border border-neutral-200 transition-colors"
                          title={`Click to copy: ${variation.variationId}`}>
                          <span>...{variation.variationId.slice(-6)}</span>
                        </button>
                      </td>
                      <td className="p-4 align-middle border border-neutral-200">
                        <div className="flex flex-col gap-1">
                          <span className="font-medium text-neutral-900">{variation.productName}</span>
                          {(product as any)?.productType === "ECOMMERCE" ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 w-fit">
                              📦 Ecommerce
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 w-fit">
                              ⚡ Quick Commerce
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="p-4 align-middle border border-neutral-200">
                        {(variation.rating > 0 || variation.reviewsCount > 0) ? (
                          <StarRating
                            rating={variation.rating}
                            reviewCount={variation.reviewsCount}
                            size="sm"
                          />
                        ) : (
                          <span className="text-xs text-neutral-400">—</span>
                        )}
                      </td>
                      <td className="p-4 align-middle border border-neutral-200">
                        {variation.sellerName}
                      </td>
                      <td className="p-4 border border-neutral-200">
                        <div className="w-16 h-12 bg-white border border-neutral-200 rounded p-1 flex items-center justify-center mx-auto">
                          <img
                            src={variation.productImage}
                            alt={variation.productName}
                            className="max-w-full max-h-full object-contain"
                            onError={(e) => {
                              (e.target as HTMLImageElement).src =
                                "https://placehold.co/60x40?text=Img";
                            }}
                          />
                        </div>
                      </td>
                      <td className="p-4 align-middle border border-neutral-200">
                        {variation.brandName || "-"}
                      </td>
                      <td className="p-4 align-middle border border-neutral-200">
                        {variation.category}
                      </td>
                      <td className="p-4 align-middle border border-neutral-200">
                        {variation.subCategory}
                      </td>
                      <td className="p-4 align-middle border border-neutral-200">
                        ₹{Number(variation.price ?? 0).toFixed(2)}
                      </td>
                      <td className="p-4 align-middle border border-neutral-200">
                        {variation.discPrice > 0
                          ? `₹${variation.discPrice.toFixed(2)}`
                          : "-"}
                      </td>
                      <td className="p-3 align-middle border border-neutral-200 whitespace-nowrap">
                        {variation.variation}
                      </td>
                      <td className="p-3 align-middle border border-neutral-200 whitespace-nowrap">
                        <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                          variation.stock === 0
                            ? "bg-red-50 text-red-700 border border-red-200"
                            : variation.stock < 10
                              ? "bg-amber-50 text-amber-700 border border-amber-200"
                              : "bg-emerald-50 text-emerald-700 border border-emerald-200"
                        }`}>
                          {isUnlimitedStock(variation.stock) || (variation as any).unlimitedStock ? "Unlimited" : variation.stock === 0 ? "0 (Out of stock)" : variation.stock < 10 ? `${variation.stock} (Low)` : variation.stock}
                        </span>
                      </td>
                      <td className="p-3 align-middle border border-neutral-200 whitespace-nowrap">
                        <div className="flex items-center justify-center gap-2">
                          <button
                            onClick={() => handleEdit(variation.productId)}
                            className="p-1.5 text-blue-600 hover:bg-blue-50 rounded transition-colors"
                            title="Edit Product">
                            <svg
                              width="16"
                              height="16"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                              strokeLinejoin="round">
                              <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"></path>
                            </svg>
                          </button>
                          <button
                            onClick={() => handleDeleteClick(variation.productId)}
                            className="p-1.5 text-red-600 hover:bg-red-50 rounded transition-colors"
                            title="Delete Product">
                            <svg
                              width="16"
                              height="16"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                              strokeLinejoin="round">
                              <polyline points="3 6 5 6 21 6"></polyline>
                              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                              <line x1="10" y1="11" x2="10" y2="17"></line>
                              <line x1="14" y1="11" x2="14" y2="17"></line>
                            </svg>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {displayedVariations.length === 0 && (
                  <tr>
                    <td
                      colSpan={14}
                      className="p-8 text-center text-neutral-400 border border-neutral-200">
                      No products found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination Footer */}
        {!loading && !error && (
          <div className="px-4 sm:px-6 py-3 border-t border-neutral-200 flex flex-col sm:flex-row items-center justify-between gap-3 sm:gap-0">
            <div className="text-xs sm:text-sm text-neutral-700">
              {useServerPagination && paginationInfo ? (
                <>
                  Showing {paginationInfo.total === 0 ? 0 : startIndex + 1} to {endIndex} of {paginationInfo.total} products ({filteredVariations.length} variation rows shown)
                </>
              ) : (
                <>
                  Showing {filteredVariations.length === 0 ? 0 : startIndex + 1} to {endIndex} of {filteredVariations.length} entries
                </>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setCurrentPage((prev) => Math.max(1, prev - 1))}
                disabled={currentPage === 1}
                className={`min-w-[36px] h-[36px] flex items-center justify-center border border-teal-600 rounded transition-colors ${currentPage === 1
                  ? "text-neutral-300 border-neutral-200 cursor-not-allowed"
                  : "text-teal-600 hover:bg-teal-50"
                  }`}
                aria-label="Previous page">
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  xmlns="http://www.w3.org/2000/svg">
                  <path
                    d="M15 18L9 12L15 6"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
              <div className="flex gap-2">
                {(() => {
                  const pages = [];
                  const maxVisiblePages = 5;

                  if (displayTotalPages <= maxVisiblePages) {
                    for (let i = 1; i <= displayTotalPages; i++) {
                      pages.push(i);
                    }
                  } else {
                    if (currentPage <= 3) {
                      for (let i = 1; i <= 4; i++) pages.push(i);
                      pages.push("...");
                      pages.push(displayTotalPages);
                    } else if (currentPage >= displayTotalPages - 2) {
                      pages.push(1);
                      pages.push("...");
                      for (let i = displayTotalPages - 3; i <= displayTotalPages; i++) pages.push(i);
                    } else {
                      pages.push(1);
                      pages.push("...");
                      pages.push(currentPage - 1);
                      pages.push(currentPage);
                      pages.push(currentPage + 1);
                      pages.push("...");
                      pages.push(displayTotalPages);
                    }
                  }

                  return pages.map((page, idx) => {
                    if (page === "...") {
                      return (
                        <span key={`ellipsis-${idx}`} className="flex items-end justify-center px-1 text-neutral-400">
                          ...
                        </span>
                      );
                    }

                    return (
                      <button
                        key={page}
                        onClick={() => setCurrentPage(Number(page))}
                        className={`min-w-[36px] h-[36px] flex items-center justify-center border rounded text-sm font-medium transition-colors ${currentPage === page
                          ? "bg-teal-600 border-teal-600 text-white"
                          : "border-teal-600 text-teal-600 hover:bg-teal-50"
                          }`}>
                        {page}
                      </button>
                    );
                  });
                })()}
              </div>
              <button
                onClick={() =>
                  setCurrentPage((prev) => Math.min(displayTotalPages, prev + 1))
                }
                disabled={currentPage === displayTotalPages}
                className={`min-w-[36px] h-[36px] flex items-center justify-center border border-teal-600 rounded transition-colors ${currentPage === displayTotalPages
                  ? "text-neutral-300 border-neutral-200 cursor-not-allowed"
                  : "text-teal-600 hover:bg-teal-50"
                  }`}
                aria-label="Next page">
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  xmlns="http://www.w3.org/2000/svg">
                  <path
                    d="M9 18L15 12L9 6"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Delete Confirmation Modal */}
      {deleteModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50 backdrop-blur-sm">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-md mx-4 overflow-hidden transform transition-all scale-100 opacity-100">
            <div className="p-6 text-center">
              <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
                <svg
                  width="32"
                  height="32"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="text-red-600">
                  <path d="M3 6h18"></path>
                  <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"></path>
                  <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"></path>
                  <line x1="10" y1="11" x2="10" y2="17"></line>
                  <line x1="14" y1="11" x2="14" y2="17"></line>
                </svg>
              </div>
              <h3 className="text-xl font-bold text-neutral-900 mb-2">
                Delete Product?
              </h3>
              <p className="text-neutral-600 mb-6">
                Are you sure you want to delete this product? This action cannot be
                undone.
              </p>
              <div className="flex gap-3 justify-center">
                <button
                  onClick={() => setDeleteModalOpen(false)}
                  className="px-5 py-2.5 rounded-lg border border-neutral-300 text-neutral-700 font-medium hover:bg-neutral-50 transition-colors">
                  Cancel
                </button>
                <button
                  onClick={confirmDelete}
                  className="px-5 py-2.5 rounded-lg bg-red-600 text-white font-medium hover:bg-red-700 transition-colors shadow-sm">
                  Delete Product
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
