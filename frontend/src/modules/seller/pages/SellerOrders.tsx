import { useState, useEffect } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  getOrders,
  Order,
  GetOrdersParams,
  SellerOrdersStats,
} from '../../../services/api/orderService';
import { useSellerChannel } from '../../../context/SellerChannelContext';
import SellerRiderTrackingModal from '../components/SellerRiderTrackingModal';


type SortField = 'orderId' | 'deliveryDate' | 'orderDate' | 'status' | 'amount';
type SortDirection = 'asc' | 'desc';

export interface OrderFulfillmentInfo {
  isMixed: boolean;
  isPureQc: boolean;
  isPureEcommerce: boolean;
  qcItemCount: number;
  ecomItemCount: number;
  qcStatus?: string;
  ecomStatus?: string;
}

export function getOrderFulfillment(order: Order): OrderFulfillmentInfo {
  if (order.fulfillmentSummary) {
    const fs = order.fulfillmentSummary;
    return {
      isMixed: Boolean(fs.isMixed),
      isPureQc: !fs.isMixed && (Boolean(fs.hasQuickCommerce) || fs.type === 'QUICK_COMMERCE'),
      isPureEcommerce: !fs.isMixed && (Boolean(fs.hasEcommerce) || fs.type === 'ECOMMERCE'),
      qcItemCount: fs.quickCommerceItemCount || 0,
      ecomItemCount: fs.ecommerceItemCount || 0,
      qcStatus: fs.qcStatus,
      ecomStatus: fs.ecomStatus,
    };
  }

  const groups = order.fulfillmentGroups || [];
  const qcGroup = groups.find((g: any) => g.fulfillmentType === 'LOCAL_DELIVERY');
  const ecomGroup = groups.find((g: any) => g.fulfillmentType === 'COURIER_SHIPPING');

  const hasQc = Boolean(qcGroup) || (groups.length === 0 && order.orderType === 'QUICK_COMMERCE');
  const hasEcom = Boolean(ecomGroup) || (groups.length === 0 && order.orderType === 'ECOMMERCE');

  // Explicit group classification - never classify as mixed unless seller actually has both QC and Ecommerce items
  const isMixed = hasQc && hasEcom;
  const isPureQc = hasQc && !hasEcom;
  const isPureEcommerce = hasEcom && !hasQc;

  const qcItemCount = qcGroup?.items?.length || (isPureQc ? 1 : 0);
  const ecomItemCount = ecomGroup?.items?.length || (isPureEcommerce ? 1 : 0);

  return {
    isMixed,
    isPureQc,
    isPureEcommerce,
    qcItemCount,
    ecomItemCount,
    qcStatus: qcGroup?.status,
    ecomStatus: ecomGroup?.status,
  };
}

export default function SellerOrders() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { activeChannel } = useSellerChannel();
  const initialStatus = searchParams.get('status') || 'All Status';
  const [orders, setOrders] = useState<Order[]>([]);
  const [stats, setStats] = useState<SellerOrdersStats | null>(null);
  const [paginationTotal, setPaginationTotal] = useState<number>(0);
  const [paginationPages, setPaginationPages] = useState<number>(1);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string>('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [status, setStatus] = useState(initialStatus);
  const [paymentStatus, setPaymentStatus] = useState('All');
  const [paymentMethod, setPaymentMethod] = useState('All');
  const [entriesPerPage, setEntriesPerPage] = useState('10');
  const [searchQuery, setSearchQuery] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [sortField, setSortField] = useState<SortField | null>(null);
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc');
  const [trackingOrderId, setTrackingOrderId] = useState<string | null>(null);

  const buildFilterParams = (pageNum: number, pageLimit: number): GetOrdersParams => {
    const params: GetOrdersParams = {
      page: pageNum,
      limit: pageLimit,
      sortBy: sortField || 'orderDate',
      sortOrder: sortDirection,
    };

    if (dateFrom) {
      params.dateFrom = dateFrom;
    }
    if (dateTo) {
      params.dateTo = dateTo;
    }

    if (status !== 'All Status') {
      params.status = status;
    }

    if (paymentStatus !== 'All') {
      params.paymentStatus = paymentStatus;
    }

    if (paymentMethod !== 'All') {
      params.paymentMethod = paymentMethod;
    }

    if (searchQuery) {
      params.search = searchQuery;
    }

    if (activeChannel) {
      params.channel = activeChannel;
    }

    return params;
  };

  useEffect(() => {
    const urlStatus = searchParams.get('status');
    if (urlStatus) {
      setStatus(urlStatus);
      setCurrentPage(1);
    }
  }, [searchParams]);

  useEffect(() => {
    setCurrentPage(1);
  }, [activeChannel]);

  // Fetch orders from API
  useEffect(() => {
    const fetchOrders = async () => {
      setLoading(true);
      setError('');
      try {
        const params = buildFilterParams(currentPage, parseInt(entriesPerPage, 10) || 10);
        const response = await getOrders(params);
        if (response.success && response.data) {
          setOrders(response.data);
          setStats(response.stats || null);
          setPaginationTotal(response.pagination?.total ?? response.data.length);
          setPaginationPages(Math.max(1, response.pagination?.pages ?? 1));
        } else {
          setError(response.message || 'Failed to fetch orders');
        }
      } catch (err: any) {
        setError(err.response?.data?.message || err.message || 'Failed to fetch orders');
      } finally {
        setLoading(false);
      }
    };

    fetchOrders();
  }, [dateFrom, dateTo, status, paymentStatus, paymentMethod, entriesPerPage, searchQuery, currentPage, sortField, sortDirection, activeChannel]);

  const handleClearDate = () => {
    setDateFrom('');
    setDateTo('');
    setCurrentPage(1);
  };

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortDirection('asc');
    }
    setCurrentPage(1);
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const response = await getOrders(buildFilterParams(1, 10000));
      const exportRows = response.success && response.data ? response.data : orders;
      const headers = [
        'Order ID',
        'Customer',
        'Delivery Date',
        'Order Date',
        'Fulfillment',
        'Status',
        'Payment Method',
        'Payment Status',
        'Amount',
      ];
      const csvContent = [
        headers.join(','),
        ...exportRows.map(order => {
          const f = getOrderFulfillment(order);
          const fType = f.isMixed ? 'Mixed' : f.isPureQc ? 'Quick Commerce' : 'Ecommerce';
          return [
            order.orderId,
            `"${(order.customerName || '').replace(/"/g, '""')}"`,
            order.deliveryDate,
            order.orderDate,
            fType,
            order.status,
            order.paymentMethod || 'COD',
            order.paymentStatus || 'Pending',
            order.amount,
          ].join(',');
        }),
      ].join('\n');

      // Create blob and download
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const link = document.createElement('a');
      const url = URL.createObjectURL(blob);
      link.setAttribute('href', url);
      link.setAttribute('download', `orders_${new Date().toISOString().split('T')[0]}.csv`);
      link.style.visibility = 'hidden';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  };

  // Server-side pagination backed by response.pagination
  const entriesPerPageNum = parseInt(entriesPerPage, 10) || 10;
  const totalEntries = paginationTotal;
  const totalPages = paginationPages;
  const startIndex = (currentPage - 1) * entriesPerPageNum;
  const paginatedOrders = orders;

  const handlePreviousPage = () => {
    setCurrentPage(prev => Math.max(1, prev - 1));
  };

  const handleNextPage = () => {
    setCurrentPage(prev => Math.min(totalPages, prev + 1));
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'Pending':
      case 'Received':
        return 'bg-yellow-100 text-yellow-800';
      case 'Accepted':
        return 'bg-blue-100 text-blue-800';
      case 'Processed':
        return 'bg-indigo-100 text-indigo-800';
      case 'Shipped':
      case 'On the way':
      case 'Out for Delivery':
        return 'bg-purple-100 text-purple-800';
      case 'Delivered':
        return 'bg-green-100 text-green-800';
      case 'Cancelled':
      case 'Rejected':
        return 'bg-red-100 text-red-800';
      case 'Returned':
        return 'bg-amber-100 text-amber-800';
      default:
        return 'bg-neutral-100 text-neutral-800';
    }
  };

  const getPaymentStatusColor = (pStatus?: string) => {
    switch (pStatus) {
      case 'Paid':
        return 'bg-emerald-50 text-emerald-700 border-emerald-200';
      case 'Failed':
        return 'bg-red-50 text-red-700 border-red-200';
      case 'Refunded':
        return 'bg-purple-50 text-purple-700 border-purple-200';
      default:
        return 'bg-amber-50 text-amber-700 border-amber-200';
    }
  };

  const quickStatusTabs = [
    'All Status',
    'Received',
    'Accepted',
    'Processed',
    'Shipped',
    'On the way',
    'Out for Delivery',
    'Delivered',
    'Cancelled',
    'Rejected',
    'Returned',
  ];

  return (
    <div className="space-y-4 sm:space-y-6 -mx-3 sm:-mx-4 md:-mx-6 -mt-3 sm:-mt-4 md:-mt-6">
      {/* Header Section */}
      <div className="bg-white border-b border-neutral-200 px-3 sm:px-4 md:px-6 py-3 sm:py-4">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 sm:gap-0">
          {/* Page Title */}
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-xl sm:text-2xl font-bold text-neutral-900">
              Orders
            </h1>
            <span className="text-xs font-semibold px-2.5 py-1 rounded-full border bg-neutral-50 text-neutral-700 border-neutral-200">
              {activeChannel === 'QUICK_COMMERCE'
                ? '⚡ Orders relevant to Quick Commerce'
                : activeChannel === 'ECOMMERCE'
                ? '📦 Orders relevant to Ecommerce'
                : 'All Orders'}
            </span>
          </div>

          {/* Breadcrumb */}
          <div className="flex items-center gap-2 text-xs sm:text-sm">
            <Link to="/seller" className="text-blue-600 hover:text-blue-700">
              Home
            </Link>
            <span className="text-neutral-500">/</span>
            <span className="text-neutral-700">Orders List</span>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="px-3 sm:px-4 md:px-6 space-y-4">
        {/* KPI Summary Cards */}
        {stats && (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
            <div className="bg-white rounded-lg border border-neutral-200 p-3.5 shadow-2xs">
              <div className="text-xs font-medium text-neutral-500">Total Orders</div>
              <div className="mt-1 text-xl font-bold text-neutral-900">{stats.totalCount}</div>
              <div className="mt-0.5 text-[11px] text-neutral-500">Across selected channel</div>
            </div>
            <div className="bg-white rounded-lg border border-amber-200 p-3.5 shadow-2xs">
              <div className="text-xs font-medium text-amber-700">Needs Action</div>
              <div className="mt-1 text-xl font-bold text-amber-900">{stats.pendingCount}</div>
              <div className="mt-0.5 text-[11px] text-amber-600">Received / Pending</div>
            </div>
            <div className="bg-white rounded-lg border border-blue-200 p-3.5 shadow-2xs">
              <div className="text-xs font-medium text-blue-700">In Progress</div>
              <div className="mt-1 text-xl font-bold text-blue-900">{stats.activeCount}</div>
              <div className="mt-0.5 text-[11px] text-blue-600">Accepted, Shipped &amp; Out for Delivery</div>
            </div>
            <div className="bg-white rounded-lg border border-emerald-200 p-3.5 shadow-2xs">
              <div className="text-xs font-medium text-emerald-700">Delivered &amp; Revenue</div>
              <div className="mt-1 text-xl font-bold text-emerald-900">
                ₹{Number(stats.totalRevenue || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </div>
              <div className="mt-0.5 text-[11px] text-emerald-700">{stats.deliveredCount} delivered</div>
            </div>
          </div>
        )}

        {/* White Card Container */}
        <div className="bg-white rounded-lg shadow-sm border border-neutral-200 overflow-hidden">
          {/* Green Banner */}
          <div className="bg-green-600 text-white px-4 sm:px-6 py-2 sm:py-3 rounded-t-lg flex items-center justify-between">
            <h2 className="text-base sm:text-lg font-semibold">
              {activeChannel === 'QUICK_COMMERCE'
                ? 'Orders relevant to Quick Commerce'
                : activeChannel === 'ECOMMERCE'
                ? 'Orders relevant to Ecommerce'
                : 'View Order List'}
            </h2>
          </div>

          {/* Filter and Action Bar */}
          <div className="px-3 sm:px-4 md:px-6 py-3 sm:py-4 border-b border-neutral-200">
            <div className="flex flex-col sm:flex-row flex-wrap items-start sm:items-center gap-3 sm:gap-4">
              {/* Date Range Filter */}
              <div className="flex flex-col sm:flex-row items-start sm:items-center gap-2 w-full sm:w-auto">
                <label className="text-xs sm:text-sm font-medium text-neutral-700 whitespace-nowrap">
                  Order Date
                </label>
                <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                  <input
                    type="date"
                    value={dateFrom}
                    onChange={(e) => {
                      setDateFrom(e.target.value);
                      setCurrentPage(1);
                    }}
                    aria-label="From order date"
                    className="px-2.5 py-1.5 bg-neutral-50 border border-neutral-300 rounded text-xs sm:text-sm text-neutral-700 focus:outline-none focus:ring-1 focus:ring-green-500"
                  />
                  <span className="text-xs text-neutral-400">to</span>
                  <input
                    type="date"
                    value={dateTo}
                    onChange={(e) => {
                      setDateTo(e.target.value);
                      setCurrentPage(1);
                    }}
                    aria-label="To order date"
                    className="px-2.5 py-1.5 bg-neutral-50 border border-neutral-300 rounded text-xs sm:text-sm text-neutral-700 focus:outline-none focus:ring-1 focus:ring-green-500"
                  />
                  {(dateFrom || dateTo) && (
                    <button
                      onClick={handleClearDate}
                      className="px-2 py-1 text-xs font-medium text-neutral-700 bg-neutral-200 hover:bg-neutral-300 rounded transition-colors flex-shrink-0"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              {/* Status Filter */}
              <div className="flex flex-col sm:flex-row items-start sm:items-center gap-2 w-full sm:w-auto">
                <label className="text-xs sm:text-sm font-medium text-neutral-700 whitespace-nowrap">
                  Status
                </label>
                <select
                  value={status}
                  onChange={(e) => {
                    setStatus(e.target.value);
                    setCurrentPage(1);
                  }}
                  className="w-full sm:w-auto px-3 py-2 border border-neutral-300 rounded text-xs sm:text-sm text-neutral-900 bg-white focus:outline-none focus:ring-1 focus:ring-green-500 focus:border-green-500"
                >
                  {quickStatusTabs.map((opt) => (
                    <option key={opt} value={opt}>{opt}</option>
                  ))}
                </select>
              </div>

              {/* Filter by Payment Status */}
              <div className="flex flex-col sm:flex-row items-start sm:items-center gap-2 w-full sm:w-auto">
                <label className="text-xs sm:text-sm font-medium text-neutral-700 whitespace-nowrap">
                  Payment
                </label>
                <select
                  value={paymentStatus}
                  onChange={(e) => {
                    setPaymentStatus(e.target.value);
                    setCurrentPage(1);
                  }}
                  className="w-full sm:w-auto px-3 py-2 border border-neutral-300 rounded text-xs sm:text-sm text-neutral-900 bg-white focus:outline-none focus:ring-1 focus:ring-green-500 focus:border-green-500"
                >
                  <option value="All">All Payment Status</option>
                  <option value="Paid">Paid</option>
                  <option value="Pending">Pending</option>
                  <option value="Failed">Failed</option>
                  <option value="Refunded">Refunded</option>
                </select>
              </div>

              {/* Filter by Payment Method */}
              <div className="flex flex-col sm:flex-row items-start sm:items-center gap-2 w-full sm:w-auto">
                <label className="text-xs sm:text-sm font-medium text-neutral-700 whitespace-nowrap">
                  Method
                </label>
                <select
                  value={paymentMethod}
                  onChange={(e) => {
                    setPaymentMethod(e.target.value);
                    setCurrentPage(1);
                  }}
                  className="w-full sm:w-auto px-3 py-2 border border-neutral-300 rounded text-xs sm:text-sm text-neutral-900 bg-white focus:outline-none focus:ring-1 focus:ring-green-500 focus:border-green-500"
                >
                  <option value="All">All Methods</option>
                  <option value="COD">COD</option>
                  <option value="Online">Online</option>
                </select>
              </div>

              {/* Entries Per Page */}
              <div className="flex flex-col sm:flex-row items-start sm:items-center gap-2 w-full sm:w-auto">
                <select
                  value={entriesPerPage}
                  onChange={(e) => {
                    setEntriesPerPage(e.target.value);
                    setCurrentPage(1);
                  }}
                  className="w-full sm:w-auto px-3 py-2 border border-neutral-300 rounded text-xs sm:text-sm text-neutral-900 bg-white focus:outline-none focus:ring-1 focus:ring-green-500 focus:border-green-500"
                >
                  <option>10</option>
                  <option>25</option>
                  <option>50</option>
                  <option>100</option>
                </select>
              </div>

              {/* Search Bar */}
              <div className="flex flex-col sm:flex-row items-start sm:items-center gap-2 w-full sm:w-auto sm:flex-1">
                <label className="text-xs sm:text-sm font-medium text-neutral-700 whitespace-nowrap">
                  Search:
                </label>
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setCurrentPage(1);
                  }}
                  className="flex-1 w-full sm:w-auto px-3 py-2 border border-neutral-300 rounded text-xs sm:text-sm text-neutral-900 bg-white focus:outline-none focus:ring-1 focus:ring-green-500 focus:border-green-500"
                  placeholder="Search by Order ID, Customer, Phone, or AWB"
                />
              </div>

              {/* Export Button */}
              <div className="flex items-center gap-2 w-full sm:w-auto sm:ml-auto">
                <button
                  onClick={handleExport}
                  disabled={exporting}
                  className="flex items-center justify-center gap-2 bg-green-600 hover:bg-green-700 disabled:opacity-60 text-white px-3 sm:px-4 py-2 rounded text-xs sm:text-sm font-medium transition-colors w-full sm:w-auto"
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    xmlns="http://www.w3.org/2000/svg"
                    className="flex-shrink-0"
                  >
                    <path
                      d="M21 15V19C21 20.1046 20.1046 21 19 21H5C3.89543 21 3 20.1046 3 19V15M7 10L12 15M12 15L17 10M12 15V3"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <span className="hidden sm:inline">{exporting ? 'Exporting...' : 'Export CSV'}</span>
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    xmlns="http://www.w3.org/2000/svg"
                    className="hidden sm:block flex-shrink-0"
                  >
                    <path
                      d="M6 9L12 15L18 9"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
              </div>
            </div>

            {/* Quick Status Tabs */}
            <div className="flex flex-wrap gap-1.5 mt-3 pt-3 border-t border-neutral-100">
              {quickStatusTabs.map((tab) => {
                const active = status === tab;
                return (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => {
                      setStatus(tab);
                      setCurrentPage(1);
                    }}
                    className={`px-2.5 py-1 rounded-full text-xs font-medium border transition-colors ${
                      active
                        ? 'bg-green-600 text-white border-green-600'
                        : 'bg-neutral-50 text-neutral-700 border-neutral-200 hover:bg-neutral-100'
                    }`}
                  >
                    {tab}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Loading and Error States */}
          {loading && (
            <div className="flex items-center justify-center p-8">
              <div className="text-neutral-500">Loading orders...</div>
            </div>
          )}
          {error && !loading && (
            <div className="p-4 bg-red-50 border border-red-200 text-red-700 rounded-lg m-4">
              {error}
            </div>
          )}

          {/* Table */}
          {!loading && !error && (
            <div className="overflow-x-auto -mx-3 sm:-mx-4 md:-mx-6 px-3 sm:px-4 md:px-6">
              <table className="w-full min-w-[600px]">
                <thead className="bg-neutral-50 border-b border-neutral-200">
                  <tr>
                    <th className="px-3 sm:px-4 md:px-6 py-2 sm:py-3 text-left text-xs font-semibold text-neutral-700 uppercase tracking-wider">
                      <button
                        onClick={() => handleSort('orderId')}
                        className="flex items-center gap-2 hover:text-neutral-900 transition-colors"
                      >
                        O. Id
                        <svg
                          width="12"
                          height="12"
                          viewBox="0 0 24 24"
                          fill="none"
                          xmlns="http://www.w3.org/2000/svg"
                          className={`cursor-pointer ${sortField === 'orderId' ? 'text-green-600' : 'text-neutral-400'
                            }`}
                        >
                          <path
                            d={sortField === 'orderId' && sortDirection === 'asc'
                              ? "M7 14L12 9L17 14"
                              : sortField === 'orderId' && sortDirection === 'desc'
                                ? "M7 10L12 15L17 10"
                                : "M7 10L12 5L17 10M7 14L12 19L17 14"}
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </button>
                    </th>
                    <th className="px-3 sm:px-4 md:px-6 py-2 sm:py-3 text-left text-xs font-semibold text-neutral-700 uppercase tracking-wider">
                      Customer
                    </th>
                    <th className="px-3 sm:px-4 md:px-6 py-2 sm:py-3 text-left text-xs font-semibold text-neutral-700 uppercase tracking-wider">
                      <button
                        onClick={() => handleSort('deliveryDate')}
                        className="flex items-center gap-2 hover:text-neutral-900 transition-colors"
                      >
                        D. Date
                        <svg
                          width="12"
                          height="12"
                          viewBox="0 0 24 24"
                          fill="none"
                          xmlns="http://www.w3.org/2000/svg"
                          className={`cursor-pointer ${sortField === 'deliveryDate' ? 'text-green-600' : 'text-neutral-400'
                            }`}
                        >
                          <path
                            d={sortField === 'deliveryDate' && sortDirection === 'asc'
                              ? "M7 14L12 9L17 14"
                              : sortField === 'deliveryDate' && sortDirection === 'desc'
                                ? "M7 10L12 15L17 10"
                                : "M7 10L12 5L17 10M7 14L12 19L17 14"}
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </button>
                    </th>
                    <th className="px-3 sm:px-4 md:px-6 py-2 sm:py-3 text-left text-xs font-semibold text-neutral-700 uppercase tracking-wider">
                      <button
                        onClick={() => handleSort('orderDate')}
                        className="flex items-center gap-2 hover:text-neutral-900 transition-colors"
                      >
                        O. Date
                        <svg
                          width="12"
                          height="12"
                          viewBox="0 0 24 24"
                          fill="none"
                          xmlns="http://www.w3.org/2000/svg"
                          className={`cursor-pointer ${sortField === 'orderDate' ? 'text-green-600' : 'text-neutral-400'
                            }`}
                        >
                          <path
                            d={sortField === 'orderDate' && sortDirection === 'asc'
                              ? "M7 14L12 9L17 14"
                              : sortField === 'orderDate' && sortDirection === 'desc'
                                ? "M7 10L12 15L17 10"
                                : "M7 10L12 5L17 10M7 14L12 19L17 14"}
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </button>
                    </th>
                    <th className="px-3 sm:px-4 md:px-6 py-2 sm:py-3 text-left text-xs font-semibold text-neutral-700 uppercase tracking-wider">
                      Fulfillment
                    </th>
                    <th className="px-3 sm:px-4 md:px-6 py-2 sm:py-3 text-left text-xs font-semibold text-neutral-700 uppercase tracking-wider">
                      <button
                        onClick={() => handleSort('status')}
                        className="flex items-center gap-2 hover:text-neutral-900 transition-colors"
                      >
                        Status
                        <svg
                          width="12"
                          height="12"
                          viewBox="0 0 24 24"
                          fill="none"
                          xmlns="http://www.w3.org/2000/svg"
                          className={`cursor-pointer ${sortField === 'status' ? 'text-green-600' : 'text-neutral-400'
                            }`}
                        >
                          <path
                            d={sortField === 'status' && sortDirection === 'asc'
                              ? "M7 14L12 9L17 14"
                              : sortField === 'status' && sortDirection === 'desc'
                                ? "M7 10L12 15L17 10"
                                : "M7 10L12 5L17 10M7 14L12 19L17 14"}
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </button>
                    </th>
                    <th className="px-3 sm:px-4 md:px-6 py-2 sm:py-3 text-left text-xs font-semibold text-neutral-700 uppercase tracking-wider">
                      <button
                        onClick={() => handleSort('amount')}
                        className="flex items-center gap-2 hover:text-neutral-900 transition-colors"
                      >
                        Amount
                        <svg
                          width="12"
                          height="12"
                          viewBox="0 0 24 24"
                          fill="none"
                          xmlns="http://www.w3.org/2000/svg"
                          className={`cursor-pointer ${sortField === 'amount' ? 'text-green-600' : 'text-neutral-400'
                            }`}
                        >
                          <path
                            d={sortField === 'amount' && sortDirection === 'asc'
                              ? "M7 14L12 9L17 14"
                              : sortField === 'amount' && sortDirection === 'desc'
                                ? "M7 10L12 15L17 10"
                                : "M7 10L12 5L17 10M7 14L12 19L17 14"}
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </button>
                    </th>
                    <th className="px-3 sm:px-4 md:px-6 py-2 sm:py-3 text-left text-xs font-semibold text-neutral-700 uppercase tracking-wider">
                      Payment
                    </th>
                    <th className="px-3 sm:px-4 md:px-6 py-2 sm:py-3 text-left text-xs font-semibold text-neutral-700 uppercase tracking-wider">
                      Action
                    </th>
                  </tr>
                </thead>
                <tbody className="bg-white divide-y divide-neutral-200">
                  {paginatedOrders.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-3 sm:px-4 md:px-6 py-8 sm:py-12 text-center text-xs sm:text-sm text-neutral-500">
                        No data available in table
                      </td>
                    </tr>
                  ) : (
                    paginatedOrders.map((order) => {
                      const fulfillment = getOrderFulfillment(order);
                      const courierGroup = (order.fulfillmentGroups || []).find(
                        (g: any) => g.fulfillmentType === 'COURIER_SHIPPING' || g.fulfillmentType === 'THIRD_PARTY_API'
                      );
                      const awb = courierGroup?.shippingDetails?.awbNumber || (order.trackingNumber && !order.trackingNumber.startsWith('SR-PENDING-') ? order.trackingNumber : '');
                      const trackingUrl = courierGroup?.shippingDetails?.trackingUrl || (awb && !String(awb).startsWith('SR-PENDING-') ? `https://shiprocket.co/tracking/${awb}` : '');
                      const carrierStatus = courierGroup?.thirdPartyOrderDetails?.status;
                      const hasTrackableRider = Boolean(
                        (fulfillment.isPureQc || fulfillment.isMixed) &&
                        order.deliveryBoyName &&
                        order.deliveryBoyName !== 'Self Assign' &&
                        !['Delivered', 'Cancelled', 'Rejected', 'Returned'].includes(order.status)
                      );
                      return (
                        <tr key={order.id} className="hover:bg-neutral-50 transition-colors">
                          <td className="px-3 sm:px-4 md:px-6 py-3 text-xs sm:text-sm text-neutral-900 font-medium">
                            {order.orderId}
                          </td>
                          <td className="px-3 sm:px-4 md:px-6 py-3 text-xs sm:text-sm text-neutral-900">
                            <div className="font-medium">{order.customerName}</div>
                            <div className="text-[10px] text-teal-600 font-bold">{order.customerPhone}</div>
                          </td>
                          <td className="px-3 sm:px-4 md:px-6 py-3 text-xs sm:text-sm text-neutral-700">
                            {order.status === 'Delivered' ? order.deliveryDate : '-'}
                          </td>
                          <td className="px-3 sm:px-4 md:px-6 py-3 text-xs sm:text-sm text-neutral-700">
                            {order.orderDate}
                          </td>
                          <td className="px-3 sm:px-4 md:px-6 py-3 text-xs sm:text-sm">
                            {fulfillment.isMixed ? (
                              <div className="flex flex-col items-start gap-1">
                                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-xs font-bold bg-amber-50 text-amber-900 border border-amber-300">
                                  <span>🟡</span>
                                  <span>Mixed</span>
                                </span>
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-neutral-600 font-medium">
                                  <span className="text-emerald-700 font-semibold flex items-center gap-0.5">
                                    ⚡ QC: {fulfillment.qcItemCount} {fulfillment.qcItemCount === 1 ? 'item' : 'items'}
                                  </span>
                                  <span className="text-neutral-300">•</span>
                                  <span className="text-blue-700 font-semibold flex items-center gap-0.5">
                                    📦 Ecom: {fulfillment.ecomItemCount} {fulfillment.ecomItemCount === 1 ? 'item' : 'items'}
                                  </span>
                                </div>
                              </div>
                            ) : fulfillment.isPureQc ? (
                              <div className="flex flex-col items-start gap-1">
                                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-xs font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200">
                                  <span>🟢</span>
                                  <span>⚡ Quick Commerce</span>
                                </span>
                                <span className="text-[11px] text-neutral-500 font-medium">
                                  Local Delivery
                                </span>
                              </div>
                            ) : (
                              <div className="flex flex-col items-start gap-1">
                                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-xs font-semibold bg-blue-50 text-blue-800 border border-blue-200">
                                  <span>🔵</span>
                                  <span>📦 Ecommerce</span>
                                </span>
                                <span className="text-[11px] text-neutral-500 font-medium">
                                  Courier Shipping
                                </span>
                              </div>
                            )}
                            {awb && !String(awb).startsWith('SR-PENDING-') && (
                              <a
                                href={trackingUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="mt-1 inline-block font-mono text-[11px] text-blue-700 hover:underline"
                              >
                                AWB: {awb}
                              </a>
                            )}
                            {carrierStatus && (
                              <div className="text-[10px] text-neutral-500">Courier: {carrierStatus}</div>
                            )}
                          </td>
                          <td className="px-3 sm:px-4 md:px-6 py-3">
                            {fulfillment.isMixed && (fulfillment.qcStatus || fulfillment.ecomStatus) ? (
                              <div className="flex flex-col items-start gap-1">
                                <span className={`inline-flex px-2 py-0.5 text-xs font-medium rounded-full ${getStatusColor(order.status)}`}>
                                  {order.status}
                                </span>
                                <div className="text-[10px] text-neutral-500 font-medium space-y-0.5">
                                  {fulfillment.qcStatus && (
                                    <div>
                                      <span className="text-emerald-700 font-semibold">QC:</span> {fulfillment.qcStatus}
                                    </div>
                                  )}
                                  {fulfillment.ecomStatus && (
                                    <div>
                                      <span className="text-blue-700 font-semibold">Ecom:</span> {fulfillment.ecomStatus}
                                    </div>
                                  )}
                                </div>
                              </div>
                            ) : (
                              <span className={`inline-flex px-2 py-1 text-xs font-medium rounded-full ${getStatusColor(order.status)}`}>
                                {order.status}
                              </span>
                            )}
                          </td>
                          <td className="px-3 sm:px-4 md:px-6 py-3 text-xs sm:text-sm text-neutral-900 font-medium">
                            ₹{Number(order.amount ?? 0).toFixed(2)}
                          </td>
                          <td className="px-3 sm:px-4 md:px-6 py-3 text-xs sm:text-sm text-neutral-600 capitalize">
                            <div className="font-medium text-neutral-800">{order.paymentMethod || 'COD'}</div>
                            {order.paymentStatus && (
                              <span className={`inline-block mt-0.5 px-1.5 py-0.5 rounded border text-[10px] font-semibold ${getPaymentStatusColor(order.paymentStatus)}`}>
                                {order.paymentStatus}
                              </span>
                            )}
                          </td>
                          <td className="px-3 sm:px-4 md:px-6 py-3">
                            <div className="flex items-center gap-2">
                              {hasTrackableRider && (
                                <button
                                  type="button"
                                  onClick={() => setTrackingOrderId(order.id)}
                                  className="px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold cursor-pointer"
                                  title="Track rider live"
                                >
                                  🛵 Track
                                </button>
                              )}
                              <button
                                onClick={() => navigate(`/seller/orders/${order.id}`)}
                                className="text-green-600 hover:text-green-700 text-xs sm:text-sm font-medium transition-colors"
                              >
                                View
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* Pagination */}
          <div className="px-3 sm:px-4 md:px-6 py-3 sm:py-4 border-t border-neutral-200 flex flex-col sm:flex-row items-center justify-between gap-3 sm:gap-0">
            <div className="text-xs sm:text-sm text-neutral-700">
              Showing {totalEntries === 0 ? 0 : startIndex + 1} to {startIndex + orders.length} of {totalEntries} entries
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={handlePreviousPage}
                disabled={currentPage === 1}
                className={`p-2 border border-neutral-300 rounded transition-colors ${currentPage === 1
                  ? 'text-neutral-400 cursor-not-allowed bg-neutral-50'
                  : 'text-neutral-700 hover:bg-neutral-50'
                  }`}
                aria-label="Previous page"
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  xmlns="http://www.w3.org/2000/svg"
                >
                  <path
                    d="M15 18L9 12L15 6"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
              <button
                onClick={handleNextPage}
                disabled={currentPage >= totalPages}
                className={`p-2 border border-neutral-300 rounded transition-colors ${currentPage >= totalPages
                  ? 'text-neutral-400 cursor-not-allowed bg-neutral-50'
                  : 'text-neutral-700 hover:bg-neutral-50'
                  }`}
                aria-label="Next page"
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  xmlns="http://www.w3.org/2000/svg"
                >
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
        </div>
      </div>

      {/* Footer */}
      <footer className="px-3 sm:px-4 md:px-6 text-center py-4 sm:py-6">
        <p className="text-xs sm:text-sm text-neutral-600">
          Copyright © 2025. Developed By{' '}
          <Link to="/seller" className="text-blue-600 hover:text-blue-700">
            Olovely Total Suvidha
          </Link>
        </p>
      </footer>
      {trackingOrderId && (
        <SellerRiderTrackingModal orderId={trackingOrderId} onClose={() => setTrackingOrderId(null)} />
      )}
    </div>
  );
}


