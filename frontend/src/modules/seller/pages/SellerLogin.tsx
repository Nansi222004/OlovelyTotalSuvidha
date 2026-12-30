import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { sendOTP, verifyOTP } from '../../../services/api/auth/sellerAuthService';
import OTPInput from '../../../components/OTPInput';
import { useOtpSendGuard } from '../../../hooks/useOtpSendGuard';
import { useAuth } from '../../../context/AuthContext';
import sellerLogo from '@assets/seller_logo.jpg';

export default function SellerLogin() {
  const navigate = useNavigate();
  const location = useLocation();
  const { login } = useAuth();
  const [mobileNumber, setMobileNumber] = useState('');
  const [showOTP, setShowOTP] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const mobileInputRef = useRef<HTMLInputElement>(null);
  const otpGuard = useOtpSendGuard();

  useEffect(() => {
    const input = mobileInputRef.current;
    const activeElement = document.activeElement;
    if (input && (!activeElement || activeElement === document.body)) {
      input.focus({ preventScroll: true });
    }
  }, []);

  // One request at a time + resend countdown, so a double tap or impatient "Resend" cannot
  // send 2–3 OTPs (the backend also refuses a new SMS inside its cooldown).
  const handleMobileLogin = async () => {
    if (mobileNumber.length !== 10) return;

    setError('');

    try {
      const response = await otpGuard.send(() => sendOTP(mobileNumber));
      if (!response) return; // blocked: a send is in flight or the countdown is running
      if (response.success) {
        // Only show OTP screen on success
        setShowOTP(true);
        setError(''); // Clear any previous errors
      } else {
        // If not successful, show error and stay on page
        setError(response.message || 'Failed to send OTP. Please try again.');
      }
    } catch (err: any) {
      // On error, show error message and stay on the same page
      setError(err.response?.data?.message || 'Failed to send OTP. Please try again.');
    }
  };

  const handleOTPComplete = async (otp: string) => {
    setLoading(true);
    setError('');

    try {
      const response = await verifyOTP(mobileNumber, otp);
      if (response.success && response.data) {
        // Update auth context with seller data
        login(response.data.token, {
          id: response.data.user.id,
          name: response.data.user.sellerName,
          email: response.data.user.email,
          phone: response.data.user.mobile,
          userType: 'Seller',
          storeName: response.data.user.storeName,
          status: response.data.user.status,
          address: response.data.user.address,
          city: response.data.user.city,
          vendorType: response.data.user.vendorType,
          shippingConfig: response.data.user.shippingConfig,
          wholesaleEnabled: response.data.user.wholesaleEnabled,
        });
        const from = (location.state as any)?.from?.pathname || (location.state as any)?.from || '/seller';
        navigate(from, { replace: true });
      } else {
        // If response is not successful, show error and stay on page
        setError(response.message || 'Login failed. Please try again.');
        setLoading(false);
      }
    } catch (err: any) {
      // On error, show error message and stay on the same page
      setError(err.response?.data?.message || 'Invalid OTP. Please try again.');
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen min-h-[100dvh] bg-gradient-to-br from-teal-50 to-green-50 flex flex-col items-center justify-center px-4 py-8 seller-app-root app-login-shell">
      {/* Back Button */}
      <button
        onClick={() => navigate(-1)}
        className="absolute top-4 left-4 z-10 w-10 h-10 rounded-full bg-white shadow-md flex items-center justify-center hover:bg-neutral-50 transition-colors app-login-back-button"
        aria-label="Back"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M15 18L9 12L15 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {/* Login Card */}
      <div className="w-full max-w-md bg-white rounded-2xl shadow-xl overflow-hidden">
        {/* Header Section */}
        <div className="px-6 py-4 text-center border-b border-green-700 bg-white">
          <div className="mb-2">
            <img
              src={sellerLogo}
              alt="Olovely Total Suvidha"
              className="h-24 w-auto max-w-xs mx-auto object-contain"
            />
          </div>
          <h1 className="text-2xl font-bold text-neutral-900 mb-1">Seller Login</h1>
          <p className="text-neutral-600 text-sm">Access your Olovely seller dashboard</p>
        </div>

        {/* Login Form */}
        <div className="p-6 space-y-4">
          {!showOTP ? (
            /* Mobile Login Form */
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-neutral-700 mb-2">
                  Mobile Number
                </label>
                <div className="flex items-center bg-white border border-neutral-300 rounded-lg overflow-hidden focus-within:border-teal-500 focus-within:ring-2 focus-within:ring-teal-200 transition-all">
                  <div className="px-3 py-2.5 text-sm font-medium text-neutral-600 border-r border-neutral-300 bg-neutral-50">
                    +91
                  </div>
                  <input
                    ref={mobileInputRef}
                    type="tel"
                    value={mobileNumber}
                    onChange={(e) => setMobileNumber(e.target.value.replace(/\D/g, '').slice(0, 10))}
                    placeholder="Enter mobile number"
                    className="flex-1 px-3 py-2.5 text-sm placeholder:text-neutral-400 focus:outline-none"
                    maxLength={10}
                    disabled={loading}
                  />
                </div>
              </div>

              {error && (
                <div className="text-sm text-red-600 bg-red-50 p-2 rounded">
                  {error}
                </div>
              )}

              <button
                onClick={handleMobileLogin}
                disabled={mobileNumber.length !== 10 || loading || otpGuard.sending}
                className={`w-full py-2.5 rounded-lg font-semibold text-sm transition-colors ${mobileNumber.length === 10 && !loading && !otpGuard.sending
                  ? 'bg-teal-600 text-white hover:bg-teal-700 shadow-md'
                  : 'bg-neutral-300 text-neutral-500 cursor-not-allowed'
                  }`}
              >
                {otpGuard.sending ? 'Sending...' : 'Continue'}
              </button>
            </div>
          ) : (
            /* OTP Verification Form */
            <div className="space-y-4">
              <div className="text-center">
                <p className="text-sm text-neutral-600 mb-2">
                  Enter the 4-digit OTP sent to
                </p>
                <p className="text-sm font-semibold text-neutral-800">+91 {mobileNumber}</p>
              </div>

              <OTPInput onComplete={handleOTPComplete} disabled={loading} />

              {error && (
                <div className="text-sm text-red-600 bg-red-50 p-2 rounded text-center">
                  {error}
                </div>
              )}

              <div className="flex gap-2">
                <button
                  onClick={() => {
                    setShowOTP(false);
                    setError('');
                    otpGuard.reset();
                  }}
                  disabled={loading || otpGuard.sending}
                  className="flex-1 py-2.5 rounded-lg font-semibold text-sm bg-neutral-100 text-neutral-700 hover:bg-neutral-200 transition-colors border border-neutral-300"
                >
                  Change Number
                </button>
                <button
                  onClick={async () => {
                    setError('');
                    try {
                      const response = await otpGuard.send(() => sendOTP(mobileNumber));
                      if (!response) return;
                      if (response.success) {
                        // OTP resent successfully, clear any previous errors
                        setError('');
                      } else {
                        // Show error but stay on page
                        setError(response.message || 'Failed to resend OTP. Please try again.');
                      }
                    } catch (err: any) {
                      // Show error but stay on page
                      setError(err.response?.data?.message || 'Failed to resend OTP. Please try again.');
                    }
                  }}
                  disabled={loading || !otpGuard.canResend}
                  className="flex-1 py-2.5 rounded-lg font-semibold text-sm bg-teal-600 text-white hover:bg-teal-700 transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {otpGuard.sending
                    ? 'Sending...'
                    : otpGuard.secondsLeft > 0
                      ? `Resend in ${otpGuard.secondsLeft}s`
                      : 'Resend OTP'}
                </button>
              </div>
            </div>
          )}





          {/* Sign Up Link */}
          <div className="text-center pt-4 border-t border-neutral-200">
            <p className="text-sm text-neutral-600">
              Don't have a seller account?{' '}
              <button
                onClick={() => navigate('/seller/signup')}
                className="text-teal-600 hover:text-teal-700 font-semibold"
              >
                Sign Up
              </button>
            </p>
          </div>
        </div>
      </div>

      {/* Footer Text */}
      <p className="mt-6 text-xs text-neutral-500 text-center max-w-md">
        By continuing, you agree to Olovely's{' '}
        <Link to="/seller/policy" className="underline hover:text-teal-700">Terms of Service</Link>{' '}and{' '}
        <Link to="/seller/privacy-policy" className="underline hover:text-teal-700">Privacy Policy</Link>
      </p>
    </div>
  );
}


