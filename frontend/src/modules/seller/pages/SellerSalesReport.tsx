import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { getSalesReport, SalesReport } from '../../../services/api/reportService';
import { useSellerChannel } from '../../../context/SellerChannelContext';

export default function SellerSalesReport() {
    const { activeChannel } = useSellerChannel();
    const [reports, setReports] = useState<SalesReport[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [fromDate, setFromDate] = useState('');
    const [toDate, setToDate] = useState('');
    const [searchTerm, setSearchTerm] = useState('');
    const [rowsPerPage, setRowsPerPage] = useState(10);
    const [currentPage, setCurrentPage] = useState(1);
    const [sortColumn, setSortColumn] = useState<string>('createdAt');
    const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
    const [pagination, setPagination] = useState({
        total: 0,
        pages: 0
    });

    const fetchReports = useCallback(async () => {
        try {
            setLoading(true);
            setError(null);
            const response = await getSalesReport({
                fromDate,
                toDate,
                search: searchTerm,
                ...(activeChannel ? { channel: activeChannel } : {}),
                page: currentPage,
                limit: rowsPerPage,
                sortBy: sortColumn,
                sortOrder: sortDirection,
            });

            if (response.success) {
                setReports(Array.isArray(response.data) ? response.data : []);
                setPagination({
                    total: response.pagination?.total ?? 0,
                    pages: response.pagination?.pages ?? 1
                });
            } else {
                setError(response.message || 'Failed to fetch sales reports');
            }
        } catch (err: any) {
            setError(err.response?.data?.message || 'Error loading sales reports');
        } finally {
            setLoading(false);
        }
    }, [activeChannel, fromDate, toDate, searchTerm, currentPage, rowsPerPage, sortColumn, sortDirection]);

    useEffect(() => {
        const timeoutId = setTimeout(() => {
            fetchReports();
        }, 500); // Debounce search

        return () => clearTimeout(timeoutId);
    }, [fetchReports]);

    useEffect(() => {
        setCurrentPage(1);
    }, [activeChannel, fromDate, toDate, searchTerm]);

    const reportColumnMap: Record<string, string> = {
        orderId: 'orderId',
        orderItemId: '_id',
        product: 'productName',
        variant: 'variantTitle',
        total: 'total',
        date: 'createdAt',
    };

    const handleSort = (column: string) => {
        const backendColumn = reportColumnMap[column] || column;

        if (sortColumn === backendColumn) {
            setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
        } else {
            setSortColumn(backendColumn);
            setSortDirection('asc');
        }
        setCurrentPage(1);
    };


    const SortIcon = ({ column }: { column: string }) => {
        const mapped = reportColumnMap[column] || column;
        return (
            <span className="text-neutral-300 text-[10px]">
                {sortColumn === mapped ? (sortDirection === 'asc' ? '↑' : '↓') : '⇅'}
            </span>
        );
    };

    const handleClearDates = () => {
        setFromDate('');
        setToDate('');
    };

    return (
        <div className="flex flex-col h-full min-h-screen bg-neutral-50">
            {/* Top Navigation/Header */}
            <div className="bg-white border-b border-neutral-200 px-4 sm:px-6 py-4">
                <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                    <h1 className="text-2xl font-semibold text-neutral-900">Sales Report</h1>
                    <div className="flex items-center gap-2 text-sm">
                        <Link to="/seller" className="text-blue-600 hover:text-blue-700">
                            Home
                        </Link>
                        <span className="text-neutral-400">/</span>
                        <span className="text-neutral-900">Sales Report</span>
                    </div>
                </div>
            </div>

            {/* Content Card */}
            <div className="flex-1 p-4 sm:p-6">
                <div className="bg-white rounded-lg shadow-sm border border-neutral-200 flex flex-col">
                    {/* Section Header */}
                    <div className="bg-teal-600 text-white px-4 sm:px-6 py-3 rounded-t-lg">
                        <h2 className="text-lg sm:text-xl font-semibold">View Sales Report</h2>
                    </div>

                    {/* Controls Panel */}
                    <div className="p-4 flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4 border-b border-neutral-100">
                        {/* Left Side: Date Range Filter */}
                        <div className="flex flex-wrap items-center gap-2">
                            <label className="text-sm text-neutral-600 whitespace-nowrap">From:</label>
                            <input
                                type="date"
                                value={fromDate}
                                onChange={(e) => setFromDate(e.target.value)}
                                className="px-2.5 py-2 bg-white border border-neutral-300 rounded text-sm focus:ring-1 focus:ring-teal-500 focus:outline-none"
                            />
                            <label className="text-sm text-neutral-600 whitespace-nowrap">To:</label>
                            <input
                                type="date"
                                value={toDate}
                                onChange={(e) => setToDate(e.target.value)}
                                className="px-2.5 py-2 bg-white border border-neutral-300 rounded text-sm focus:ring-1 focus:ring-teal-500 focus:outline-none"
                            />
                            <button
                                onClick={handleClearDates}
                                className="px-3 py-2 bg-neutral-700 hover:bg-neutral-800 text-white text-sm rounded transition-colors"
                            >
                                Clear
                            </button>
                        </div>

                        {/* Right Side: Per Page, Export, Search */}
                        <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3">
                            {/* Per Page */}
                            <div className="flex items-center gap-2">
                                <span className="text-sm text-neutral-600">Per Page:</span>
                                <select
                                    value={rowsPerPage}
                                    onChange={(e) => {
                                        setRowsPerPage(Number(e.target.value));
                                        setCurrentPage(1);
                                    }}
                                    className="bg-white border border-neutral-300 rounded py-1.5 px-3 text-sm focus:ring-1 focus:ring-teal-500 focus:outline-none cursor-pointer"
                                >
                                    <option value={10}>10</option>
                                    <option value={20}>20</option>
                                    <option value={50}>50</option>
                                    <option value={100}>100</option>
                                </select>
                            </div>

                            {/* Export Button */}
                            <button
                                onClick={async () => {
                                    try {
                                        const res = await getSalesReport({
                                            fromDate,
                                            toDate,
                                            search: searchTerm,
                                            ...(activeChannel ? { channel: activeChannel } : {}),
                                            page: 1,
                                            limit: 1000,
                                            sortBy: sortColumn,
                                            sortOrder: sortDirection,
                                        });
                                        const exportRows = res.success && Array.isArray(res.data) ? res.data : reports;
                                        const headers = ['Order Id', 'Order Item Id', 'Product', 'Variant', 'Total', 'Date'];
                                        const csvContent = [
                                            headers.join(','),
                                            ...exportRows.map(report => [
                                                report.orderId,
                                                report.orderItemId,
                                                `"${String(report.product || '').replace(/"/g, '""')}"`,
                                                `"${String(report.variant || '').replace(/"/g, '""')}"`,
                                                report.total,
                                                report.date
                                            ].join(','))
                                        ].join('\n');
                                        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
                                        const link = document.createElement('a');
                                        const url = URL.createObjectURL(blob);
                                        link.setAttribute('href', url);
                                        link.setAttribute('download', `sales_report_${new Date().toISOString().split('T')[0]}.csv`);
                                        link.style.visibility = 'hidden';
                                        document.body.appendChild(link);
                                        link.click();
                                        document.body.removeChild(link);
                                        URL.revokeObjectURL(url);
                                    } catch {
                                        setError('Failed to export sales report');
                                    }
                                }}
                                className="bg-green-600 hover:bg-green-700 text-white px-3 py-1.5 rounded text-sm font-medium flex items-center gap-1 transition-colors"
                            >
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                                    <polyline points="7 10 12 15 17 10"></polyline>
                                    <line x1="12" y1="15" x2="12" y2="3"></line>
                                </svg>
                                Export
                                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="ml-1">
                                    <polyline points="6 9 12 15 18 9"></polyline>
                                </svg>
                            </button>

                            {/* Search */}
                            <div className="relative">
                                <span className="absolute left-2 top-1/2 -translate-y-1/2 text-neutral-400 text-xs">Search:</span>
                                <input
                                    type="text"
                                    className="pl-14 pr-3 py-1.5 bg-neutral-100 border-none rounded text-sm focus:ring-1 focus:ring-teal-500 w-full sm:w-48"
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

                    {/* Table */}
                    <div className="overflow-x-auto min-h-[400px]">
                        {loading ? (
                            <div className="flex items-center justify-center p-20">
                                <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-teal-600"></div>
                            </div>
                        ) : error ? (
                            <div className="p-8 text-center text-red-500">{error}</div>
                        ) : (
                            <table className="w-full text-left border-collapse border border-neutral-200">
                                <thead>
                                    <tr className="bg-neutral-50 text-xs font-bold text-neutral-800">
                                        <th
                                            className="p-4 border border-neutral-200 cursor-pointer hover:bg-neutral-100 transition-colors"
                                            onClick={() => handleSort('orderId')}
                                        >
                                            <div className="flex items-center gap-1">
                                                Order Id
                                                <SortIcon column="orderId" />
                                            </div>
                                        </th>
                                        <th
                                            className="p-4 border border-neutral-200 cursor-pointer hover:bg-neutral-100 transition-colors"
                                            onClick={() => handleSort('orderItemId')}
                                        >
                                            <div className="flex items-center gap-1">
                                                Order Item Id
                                                <SortIcon column="orderItemId" />
                                            </div>
                                        </th>
                                        <th
                                            className="p-4 border border-neutral-200 cursor-pointer hover:bg-neutral-100 transition-colors"
                                            onClick={() => handleSort('product')}
                                        >
                                            <div className="flex items-center gap-1">
                                                Product
                                                <SortIcon column="product" />
                                            </div>
                                        </th>
                                        <th
                                            className="p-4 border border-neutral-200 cursor-pointer hover:bg-neutral-100 transition-colors"
                                            onClick={() => handleSort('variant')}
                                        >
                                            <div className="flex items-center gap-1">
                                                Variant
                                                <SortIcon column="variant" />
                                            </div>
                                        </th>
                                        <th
                                            className="p-4 border border-neutral-200 cursor-pointer hover:bg-neutral-100 transition-colors"
                                            onClick={() => handleSort('total')}
                                        >
                                            <div className="flex items-center gap-1">
                                                Total
                                                <SortIcon column="total" />
                                            </div>
                                        </th>
                                        <th
                                            className="p-4 border border-neutral-200 cursor-pointer hover:bg-neutral-100 transition-colors"
                                            onClick={() => handleSort('date')}
                                        >
                                            <div className="flex items-center gap-1">
                                                Date
                                                <SortIcon column="date" />
                                            </div>
                                        </th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {reports.length === 0 ? (
                                        <tr>
                                            <td colSpan={6} className="p-8 text-center text-neutral-500">
                                                No data available in table
                                            </td>
                                        </tr>
                                    ) : (
                                        reports.map((report, index) => (
                                            <tr key={index} className="hover:bg-neutral-50">
                                                <td className="p-4 border border-neutral-200 text-sm">
                                                    <span className="text-blue-600 hover:text-blue-700 font-medium">
                                                        {report.orderId}
                                                    </span>
                                                </td>
                                                <td className="p-4 border border-neutral-200 text-sm text-neutral-900">{report.orderItemId}</td>
                                                <td className="p-4 border border-neutral-200 text-sm text-neutral-900">{report.product}</td>
                                                <td className="p-4 border border-neutral-200 text-sm text-neutral-900">{report.variant}</td>
                                                <td className="p-4 border border-neutral-200 text-sm text-neutral-900">{Number(report.total ?? 0).toFixed(2)}</td>
                                                <td className="p-4 border border-neutral-200 text-sm text-neutral-900">{report.date}</td>
                                            </tr>
                                        ))
                                    )}
                                </tbody>
                            </table>
                        )}
                    </div>

                    {/* Pagination Footer */}
                    <div className="p-4 border-t border-neutral-100 flex flex-col sm:flex-row justify-between items-center gap-4">
                        <div className="text-sm text-neutral-600">
                            Showing {reports.length === 0 ? 0 : (currentPage - 1) * rowsPerPage + 1} to {Math.min(currentPage * rowsPerPage, pagination.total)} of {pagination.total} entries
                        </div>
                        <div className="flex items-center gap-2">
                            <button
                                onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
                                disabled={currentPage === 1 || pagination.pages === 0}
                                className="w-8 h-8 flex items-center justify-center border border-teal-300 rounded hover:bg-teal-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                            >
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <polyline points="15 18 9 12 15 6"></polyline>
                                </svg>
                            </button>
                            {pagination.pages > 0 && (() => {
                                const totalP = pagination.pages;
                                const startP = Math.max(1, Math.min(currentPage - 2, totalP - 4));
                                const endP = Math.min(totalP, startP + 4);
                                return Array.from({ length: endP - startP + 1 }, (_, i) => startP + i).map(pageNum => (
                                    <button
                                        key={pageNum}
                                        onClick={() => setCurrentPage(pageNum)}
                                        className={`w-8 h-8 flex items-center justify-center border rounded transition-colors ${currentPage === pageNum
                                                ? 'border-teal-600 bg-teal-600 text-white'
                                                : 'border-teal-300 hover:bg-teal-50 text-neutral-900'
                                            }`}
                                    >
                                        {pageNum}
                                    </button>
                                ));
                            })()}
                            <button
                                onClick={() => setCurrentPage(prev => Math.min(pagination.pages, prev + 1))}
                                disabled={currentPage === pagination.pages || pagination.pages === 0}
                                className="w-8 h-8 flex items-center justify-center border border-teal-300 rounded hover:bg-teal-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                            >
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <polyline points="9 18 15 12 9 6"></polyline>
                                </svg>
                            </button>
                        </div>
                    </div>
                </div>
            </div>

            {/* Footer */}
            <footer className="px-4 sm:px-6 py-4 text-center bg-white border-t border-neutral-200">
                <p className="text-xs sm:text-sm text-neutral-600">
                    Copyright © 2025. Developed By{' '}
                    <span className="font-semibold text-teal-600">Olovely Total Suvidha</span>
                </p>
            </footer>
        </div>
    );
}


