import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { useToast } from '../../../context/ToastContext';
import {
  getSellerWalletBalance,
  getSellerWalletTransactions,
  requestSellerWithdrawal,
  getSellerWithdrawals,
  getSellerCommissions,
} from '../../../services/api/sellerWalletService';
import { getSellerProfile } from '../../../services/api/auth/sellerAuthService';

type Tab = 'transactions' | 'withdrawals' | 'commissions';

export default function SellerWallet() {
  const { showToast } = useToast();
  const [activeTab, setActiveTab] = useState<Tab>('transactions');
  const [onHoldBalance, setOnHoldBalance] = useState(0);
  // B-5 buckets from /seller/wallet-new/balance
  const [pendingEarnings, setPendingEarnings] = useState(0);
  const [pendingWithdrawal, setPendingWithdrawal] = useState(0);
  const [withdrawableBalance, setWithdrawableBalance] = useState(0);
  const [totalWithdrawn, setTotalWithdrawn] = useState(0);
  const [transactions, setTransactions] = useState<any[]>([]);
  const [txPage, setTxPage] = useState(1);
  const [txTotalPages, setTxTotalPages] = useState(1);
  const [txTotal, setTxTotal] = useState(0);
  const [withdrawals, setWithdrawals] = useState<any[]>([]);
  const [commissions, setCommissions] = useState<any>({ commissions: [], total: 0, paid: 0, pending: 0 });
  const [loading, setLoading] = useState(true);
  const [showWithdrawModal, setShowWithdrawModal] = useState(false);
  const [withdrawAmount, setWithdrawAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'Bank Transfer' | 'UPI'>('Bank Transfer');
  const [sellerProfile, setSellerProfile] = useState<any>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    fetchWalletData(1);
  }, []);

  const fetchWalletData = async (targetTxPage: number = txPage) => {
    try {
      setLoading(true);
      const [balanceRes, transactionsRes, withdrawalsRes, commissionsRes, profileRes] = await Promise.all([
        getSellerWalletBalance(),
        getSellerWalletTransactions(targetTxPage, 20),
        getSellerWithdrawals(),
        getSellerCommissions(),
        getSellerProfile().catch(() => null),
      ]);

      if (balanceRes.success) {
        setOnHoldBalance(balanceRes.data.onHoldBalance || 0);
        setPendingEarnings(balanceRes.data.pendingEarnings || 0);
        setPendingWithdrawal(balanceRes.data.pendingWithdrawal || 0);
        setWithdrawableBalance(balanceRes.data.withdrawableBalance ?? balanceRes.data.balance ?? 0);
        setTotalWithdrawn(balanceRes.data.totalWithdrawn || 0);
      }
      if (transactionsRes.success) {
        setTransactions(transactionsRes.data.transactions || []);
        setTxPage(transactionsRes.data.pagination?.page || targetTxPage);
        setTxTotalPages(Math.max(1, transactionsRes.data.pagination?.pages || 1));
        setTxTotal(transactionsRes.data.pagination?.total || 0);
      }
      if (withdrawalsRes.success) setWithdrawals(withdrawalsRes.data || []);
      if (commissionsRes.success && commissionsRes.data) setCommissions(commissionsRes.data);
      if (profileRes?.success) setSellerProfile(profileRes.data);
    } catch (error: any) {
      showToast(error.response?.data?.message || 'Failed to load wallet data', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleWithdrawRequest = async () => {
    try {
      const amount = parseFloat(withdrawAmount);
      if (isNaN(amount) || amount <= 0) {
        showToast('Please enter a valid amount', 'error');
        return;
      }

      if (amount > withdrawableBalance) {
        showToast('Insufficient balance', 'error');
        return;
      }

      setIsSubmitting(true);
      const response = await requestSellerWithdrawal(amount, paymentMethod);
      if (response.success) {
        showToast('Withdrawal request submitted successfully', 'success');
        setShowWithdrawModal(false);
        setWithdrawAmount('');
        fetchWalletData();
      }
    } catch (error: any) {
      showToast(error.response?.data?.message || 'Failed to request withdrawal', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-gray-50">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-500"></div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 pb-20">
      {/* Header */}
      <div className="bg-white border-b sticky top-0 z-10">
        <div className="px-4 py-3">
          <h1 className="text-xl font-bold text-gray-900">Wallet</h1>
        </div>
      </div>

      {/* Balance Card */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="m-4 bg-gradient-to-r from-blue-500 to-blue-600 rounded-2xl p-6 text-white shadow-lg"
      >
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div>
            <p className="text-sm opacity-90 mb-1">Available to withdraw</p>
            <h1 className="text-4xl font-bold mb-2">₹{withdrawableBalance.toFixed(2)}</h1>
            <div className="flex flex-wrap gap-2 text-xs">
              <span className="bg-white/20 px-3 py-1 rounded-full backdrop-blur-sm">
                Pending (awaiting payment/cash): <span className="font-semibold">₹{pendingEarnings.toFixed(2)}</span>
              </span>
              <span className="bg-white/20 px-3 py-1 rounded-full backdrop-blur-sm">
                Locked (return window): <span className="font-semibold">₹{onHoldBalance.toFixed(2)}</span>
              </span>
              {pendingWithdrawal > 0 && (
                <span className="bg-white/20 px-3 py-1 rounded-full backdrop-blur-sm">
                  In withdrawal: <span className="font-semibold">₹{pendingWithdrawal.toFixed(2)}</span>
                </span>
              )}
              <span className="bg-white/20 px-3 py-1 rounded-full backdrop-blur-sm">
                Withdrawn: <span className="font-semibold">₹{totalWithdrawn.toFixed(2)}</span>
              </span>
            </div>
          </div>
          <button
            onClick={() => setShowWithdrawModal(true)}
            className="bg-white text-blue-600 px-6 py-2.5 rounded-lg font-semibold hover:bg-blue-50 transition-all shadow-md self-stretch sm:self-auto text-center"
          >
            Request Withdrawal
          </button>
        </div>
      </motion.div>


      {/* Tabs */}
      <div className="bg-white mx-4 rounded-xl shadow-sm overflow-hidden">
        <div className="flex border-b">
          <button
            onClick={() => setActiveTab('transactions')}
            className={`flex-1 py-3 text-sm font-semibold transition-colors ${activeTab === 'transactions'
              ? 'text-blue-600 border-b-2 border-blue-600'
              : 'text-gray-600'
              }`}
          >
            Transactions
          </button>
          <button
            onClick={() => setActiveTab('withdrawals')}
            className={`flex-1 py-3 text-sm font-semibold transition-colors ${activeTab === 'withdrawals'
              ? 'text-blue-600 border-b-2 border-blue-600'
              : 'text-gray-600'
              }`}
          >
            Withdrawals
          </button>
          <button
            onClick={() => setActiveTab('commissions')}
            className={`flex-1 py-3 text-sm font-semibold transition-colors ${activeTab === 'commissions'
              ? 'text-blue-600 border-b-2 border-blue-600'
              : 'text-gray-600'
              }`}
          >
            Commissions
          </button>
        </div>

        <div className="p-4">
          {/* Transactions Tab */}
          {activeTab === 'transactions' && (
            <div className="space-y-3">
              {(() => {
                // Combine ledger transactions with pending/held commissions on page 1
                const pendingHeldCommissions = txPage === 1
                  ? (commissions?.commissions || [])
                      .filter((c: any) => c.status === 'Pending' || c.status === 'OnHold')
                      .map((c: any) => ({
                        _id: c.id || c._id,
                        description: `Order #${c.orderNumber || c.orderId?.substring(0, 8) || 'Unknown'} (${c.status === 'OnHold' ? 'Locked' : 'Pending'})`,
                        amount: Number(c.orderAmount || 0) - Number(c.amount || 0),
                        type: 'Credit',
                        createdAt: c.createdAt,
                        status: c.status,
                        source: 'commission',
                      }))
                  : [];
                const allItems = [
                  ...transactions.map((t: any) => ({ ...t, source: 'transaction' })),
                  ...pendingHeldCommissions,
                ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

                if (allItems.length === 0) {
                  return <p className="text-center text-gray-500 py-8">No transactions yet</p>;
                }

                return (
                  <>
                    {allItems.map((item: any) => (
                      <div key={item._id} className="flex justify-between items-start p-3 bg-gray-50 rounded-lg">
                        <div className="flex-1">
                          <div className="flex items-center gap-2">
                            <p className="font-medium text-gray-900">{item.description}</p>
                            {(item.status === 'Pending' || item.status === 'OnHold') && (
                              <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                                item.status === 'OnHold'
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-orange-100 text-orange-700'
                              }`}>
                                {item.status === 'OnHold' ? 'Locked' : 'Pending'}
                              </span>
                            )}
                            {item.status === 'Completed' && (
                              <span className="bg-green-100 text-green-700 text-xs px-2 py-0.5 rounded-full font-medium">
                                Success
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-gray-500 mt-1">
                            {new Date(item.createdAt).toLocaleDateString('en-IN', {
                              day: 'numeric',
                              month: 'short',
                              year: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </p>
                        </div>
                        <p className={`font-bold text-lg ${item.type === 'Credit' ? 'text-green-600' : 'text-red-600'} ${item.status === 'Pending' ? 'opacity-60' : ''}`}>
                          {item.type === 'Credit' ? '+' : '-'}₹{Number(item.amount ?? 0).toFixed(2)}
                        </p>
                      </div>
                    ))}
                    {txTotalPages > 1 && (
                      <div className="pt-3 mt-2 border-t border-gray-200 flex items-center justify-between text-xs text-gray-600">
                        <span>Page {txPage} of {txTotalPages} ({txTotal} ledger entries)</span>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            disabled={txPage <= 1}
                            onClick={() => fetchWalletData(Math.max(1, txPage - 1))}
                            className="px-3 py-1 border border-gray-300 rounded disabled:opacity-50 hover:bg-gray-50"
                          >
                            Previous
                          </button>
                          <button
                            type="button"
                            disabled={txPage >= txTotalPages}
                            onClick={() => fetchWalletData(Math.min(txTotalPages, txPage + 1))}
                            className="px-3 py-1 border border-gray-300 rounded disabled:opacity-50 hover:bg-gray-50"
                          >
                            Next
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                );
              })()}
            </div>
          )}

          {/* Withdrawals Tab */}
          {activeTab === 'withdrawals' && (
            <div className="space-y-3">
              {withdrawals.length === 0 ? (
                <p className="text-center text-gray-500 py-8">No withdrawal requests yet</p>
              ) : (
                withdrawals.map((withdrawal: any) => (
                  <div key={withdrawal._id} className="p-3 bg-gray-50 rounded-lg">
                    <div className="flex justify-between items-start mb-2">
                      <div>
                        <p className="font-bold text-gray-900">₹{Number(withdrawal.amount ?? 0).toFixed(2)}</p>
                        <p className="text-xs text-gray-600">{withdrawal.paymentMethod}</p>
                        {withdrawal.paymentMethod === 'UPI' && (
                          <p className="text-xs font-mono text-blue-600 font-medium mt-0.5">
                            {withdrawal.accountDetails || withdrawal.upiId || 'N/A'}
                          </p>
                        )}
                      </div>
                      <span
                        className={`px-2 py-1 rounded-full text-xs font-semibold ${withdrawal.status === 'Completed'
                          ? 'bg-green-100 text-green-700'
                          : withdrawal.status === 'Approved'
                            ? 'bg-blue-100 text-blue-700'
                            : withdrawal.status === 'Rejected'
                              ? 'bg-red-100 text-red-700'
                              : 'bg-yellow-100 text-yellow-700'
                          }`}
                      >
                        {withdrawal.status}
                      </span>
                    </div>
                    <p className="text-xs text-gray-500">
                      {new Date(withdrawal.createdAt).toLocaleDateString('en-IN', {
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                      })}
                    </p>
                    {withdrawal.remarks && (
                      <p className="text-xs text-gray-600 mt-2 italic">{withdrawal.remarks}</p>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {/* Commissions Tab */}
          {activeTab === 'commissions' && (
            <div className="space-y-3">
              {!commissions?.commissions?.length ? (
                <p className="text-center text-gray-500 py-8">No commissions yet</p>
              ) : (
                commissions.commissions.map((comm: any) => (
                  <div key={comm.id} className="p-3 bg-gray-50 rounded-lg">
                    <div className="flex justify-between items-start mb-2">
                      <div>
                        <p className="font-medium text-gray-900">Order Commission</p>
                        <p className="text-xs text-gray-600">
                          Rate: {comm.rate}% · Fee: ₹{Number(comm.amount || 0).toFixed(2)}
                        </p>
                      </div>
                      <div className="text-right">
                        {/* Seller's net earning = order amount − platform commission (same figure the wallet is credited) */}
                        <p className={`font-bold ${comm.status === 'Cancelled' ? 'text-gray-400 line-through' : 'text-green-600'}`}>
                          ₹{(Number(comm.orderAmount || 0) - Number(comm.amount || 0)).toFixed(2)}
                        </p>
                        <span className="text-[10px] font-semibold text-gray-500">
                          {comm.status === 'Paid' ? 'Settled' : comm.status === 'OnHold' ? 'On Hold (Return Window)' : comm.status === 'Pending' ? 'Pending' : comm.status}
                        </span>
                      </div>
                    </div>
                    <div className="flex justify-between text-xs text-gray-500">
                      <span>Order Amount: ₹{Number(comm.orderAmount || 0).toFixed(2)}</span>
                      <span>{new Date(comm.createdAt).toLocaleDateString('en-IN')}</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>

      {/* Withdrawal Modal */}
      {
        showWithdrawModal && (
          <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              className="bg-white rounded-2xl p-6 max-w-md w-full"
            >
              <h2 className="text-2xl font-bold mb-4">Request Withdrawal</h2>
              <div className="mb-4">
                <label className="block text-sm font-medium text-gray-700 mb-2">Amount</label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500">₹</span>
                  <input
                    type="number"
                    value={withdrawAmount}
                    onChange={(e) => setWithdrawAmount(e.target.value)}
                    className="w-full border border-gray-300 rounded-lg pl-8 pr-4 py-2.5 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                    placeholder="Enter amount"
                    min="0"
                    step="0.01"
                  />
                </div>
                <p className="text-xs text-gray-500 mt-1">Available: ₹{withdrawableBalance.toFixed(2)}</p>
              </div>
              <div className="mb-6">
                <label className="block text-sm font-medium text-gray-700 mb-2">Payment Method</label>
                <select
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value as any)}
                  className="w-full border border-gray-300 rounded-lg px-4 py-2.5 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                >
                  <option value="Bank Transfer">Bank Transfer</option>
                  <option value="UPI">UPI</option>
                </select>
              </div>

              {paymentMethod === 'Bank Transfer' && (
                sellerProfile?.accountNumber && (sellerProfile?.ifsc || sellerProfile?.ifscCode) && sellerProfile?.bankName ? (
                  <div className="mb-6 p-3.5 bg-blue-50 border border-blue-100 rounded-xl text-sm">
                    <p className="text-xs text-blue-700 font-semibold uppercase tracking-wider mb-1">Withdrawal will be sent to:</p>
                    <p className="font-semibold text-blue-950">{sellerProfile.bankName || 'Bank Account'}</p>
                    <p className="font-mono text-xs text-blue-900">
                      A/C: ••••{String(sellerProfile.accountNumber).slice(-4)} · IFSC: {sellerProfile.ifsc || sellerProfile.ifscCode}
                    </p>
                  </div>
                ) : (
                  <div className="mb-6 p-3.5 bg-amber-50 border border-amber-200 rounded-xl text-sm">
                    <p className="font-bold text-amber-900 mb-1">Bank Details Missing</p>
                    <p className="text-xs text-amber-800 mb-2">Please add your Bank Name, Account Number &amp; IFSC in Account Settings before requesting a Bank Transfer withdrawal.</p>
                    <Link
                      to="/seller/account-settings"
                      className="inline-flex items-center gap-1 text-xs font-bold text-blue-600 hover:text-blue-800 hover:underline"
                    >
                      Go to Account Settings &rarr;
                    </Link>
                  </div>
                )
              )}

              {paymentMethod === 'UPI' && (
                sellerProfile?.upiId ? (
                  <div className="mb-6 p-3.5 bg-blue-50 border border-blue-100 rounded-xl text-sm">
                    <p className="text-xs text-blue-700 font-semibold uppercase tracking-wider mb-1">Withdrawal will be sent to:</p>
                    <p className="font-mono font-semibold text-blue-950">{sellerProfile.upiId}</p>
                  </div>
                ) : (
                  <div className="mb-6 p-3.5 bg-amber-50 border border-amber-200 rounded-xl text-sm">
                    <p className="font-bold text-amber-900 mb-1">UPI ID Missing</p>
                    <p className="text-xs text-amber-800 mb-2">Please add your UPI ID in Account Settings before requesting a UPI withdrawal.</p>
                    <Link
                      to="/seller/account-settings"
                      className="inline-flex items-center gap-1 text-xs font-bold text-blue-600 hover:text-blue-800 hover:underline"
                    >
                      Go to Account Settings &rarr;
                    </Link>
                  </div>
                )
              )}
              <div className="flex gap-3">
                <button
                  onClick={() => {
                    setShowWithdrawModal(false);
                    setWithdrawAmount('');
                  }}
                  className="flex-1 border border-gray-300 rounded-lg py-2.5 font-semibold hover:bg-gray-50 transition"
                  disabled={isSubmitting}
                >
                  Cancel
                </button>
                <button
                  onClick={handleWithdrawRequest}
                  className="flex-1 bg-blue-600 text-white rounded-lg py-2.5 font-semibold hover:bg-blue-700 transition disabled:opacity-50"
                  disabled={
                    isSubmitting ||
                    (paymentMethod === 'UPI' && !sellerProfile?.upiId) ||
                    (paymentMethod === 'Bank Transfer' && (!sellerProfile?.accountNumber || !(sellerProfile?.ifsc || sellerProfile?.ifscCode)))
                  }
                >
                  {isSubmitting ? 'Submitting...' : 'Submit Request'}
                </button>
              </div>
            </motion.div>
          </div>
        )
      }
    </div >
  );
}
