import { useEffect, useRef, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { sendOTP, verifyOTP } from '../../services/api/auth/customerAuthService';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import OTPInput from '../../components/OTPInput';
import { useOtpSendGuard } from '../../hooks/useOtpSendGuard';
import userLogo from '@assets/user_logo.jpg';

export default function Login() {
  const navigate = useNavigate();
  const location = useLocation();
  const { login } = useAuth();
  const { setLanguage } = useLanguage();
  const [mobileNumber, setMobileNumber] = useState('');
  const [showOTP, setShowOTP] = useState(false);
  const [sessionId, setSessionId] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const mobileInputRef = useRef<HTMLInputElement>(null);
  const otpGuard = useOtpSendGuard();
  const [sessionNotice] = useState<string | null>(() => {
    if (typeof sessionStorage !== 'undefined') {
      const notice = sessionStorage.getItem('customer_session_notice');
      if (notice) {
        sessionStorage.removeItem('customer_session_notice');
        return notice;
      }
    }
    return (location.state as any)?.sessionExpiredMessage || null;
  });

  useEffect(() => {
    const input = mobileInputRef.current;
    const activeElement = document.activeElement;
    if (input && (!activeElement || activeElement === document.body)) {
      input.focus({ preventScroll: true });
    }
  }, []);

  // Double taps and impatient "Resend" no longer send 2–3 OTPs: one request at a time, then a
  // resend countdown (the backend also refuses a new SMS inside its cooldown).
  const handleContinue = async () => {
    if (mobileNumber.length !== 10) return;
    setError('');
    try {
      const response = await otpGuard.send(() => sendOTP(mobileNumber));
      if (!response) return; // blocked: a send is in flight or the countdown is running
      if (response.sessionId) {
        setSessionId(response.sessionId);
      }
      setShowOTP(true);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Failed to send OTP. Please try again.');
    }
  };

  const handleOTPComplete = async (otp: string) => {
    setLoading(true);
    setError('');

    try {
      const response = await verifyOTP(mobileNumber, otp, sessionId);
      if (response.success && response.data) {
        const userData = {
          id: response.data.user.id,
          name: response.data.user.name,
          phone: response.data.user.phone,
          email: response.data.user.email,
          walletAmount: response.data.user.walletAmount,
          refCode: response.data.user.refCode,
          status: response.data.user.status,
          preferredLanguage: response.data.user.preferredLanguage,
          profileCompleted: response.data.profileCompleted ?? response.data.user.profileCompleted,
          hasAddress: response.data.hasAddress ?? response.data.user.hasAddress,
        };

        // Update auth context with user data
        login(response.data.token, userData);

        const languageSelected = response.data.languageSelected;
        const userLang = response.data.user.preferredLanguage;
        const profileCompleted = response.data.profileCompleted ?? response.data.user.profileCompleted ?? true;
        const from = (location.state as any)?.from;

        if (!(languageSelected && userLang)) {
          navigate('/language-selection', { replace: true, state: from ? { from } : undefined });
        } else if (!profileCompleted) {
          setLanguage(userLang);
          navigate('/complete-profile', { replace: true, state: from ? { from } : undefined });
        } else {
          setLanguage(userLang);
          navigate(from || '/', { replace: true });
        }
      }
    } catch (err: any) {
      setError(err.response?.data?.message || 'Invalid OTP. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="min-h-screen min-h-[100dvh] w-full flex flex-col justify-between relative overflow-x-hidden overflow-y-auto px-4 py-4 sm:px-6 sm:py-6 select-none bg-white customer-app-root app-login-shell"
      style={{
        width: '100%',
        boxSizing: 'border-box',
        backgroundColor: '#FFFFFF',
      }}
    >
      {/* Subtle Soft Background Ambient Gradient Accents */}
      <div
        className="absolute -top-24 -right-24 w-80 h-80 rounded-full pointer-events-none opacity-40 blur-3xl"
        style={{ background: '#EFF6FF' }}
      />
      <div
        className="absolute top-1/3 -left-20 w-72 h-72 rounded-full pointer-events-none opacity-40 blur-3xl"
        style={{ background: '#F0FDF4' }}
      />
      <div
        className="absolute -bottom-10 right-4 w-72 h-72 rounded-full pointer-events-none opacity-40 blur-3xl"
        style={{ background: '#FEF3C7' }}
      />

      {/* Top Bar / Clean Circular Back Button */}
      <div className="w-full max-w-sm sm:max-w-md mx-auto flex items-center justify-between relative z-10 pt-1 pb-2">
        <button
          onClick={() => navigate(-1)}
          className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200/80 flex items-center justify-center transition-all active:scale-95 shadow-xs cursor-pointer"
          aria-label="Go back"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M15 18L9 12L15 6" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>

      {/* Center Unified Content Container (Brand Header + Auth Card) */}
      <div className="w-full max-w-sm sm:max-w-md mx-auto flex flex-col items-center justify-center my-auto py-2 relative z-10">
        {/* Compact Olovely Branding Section */}
        <div className="flex flex-col items-center justify-center text-center mb-4 sm:mb-5">
          {/* Logo */}
          <div className="mb-2.5 transition-transform duration-200 hover:scale-[1.02]">
            <img
              src={userLogo}
              alt="Olovely Total Suvidha"
              className="w-32 sm:w-36 h-auto max-h-14 object-contain mx-auto"
            />
          </div>

          {/* Brand Tagline & Delivery Highlights */}
          <div className="space-y-0.5">
            <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight">
              India's Total Suvidha
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 font-medium tracking-wide">
              Fast grocery & daily essentials delivery
            </p>

            {/* Quick Feature Badges (Lightweight Tinted Pills on White) */}
            <div className="flex items-center justify-center gap-2 pt-2.5">
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200/80 shadow-2xs">
                ⚡ Superfast
              </span>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200/80 shadow-2xs">
                ₹ Best Prices
              </span>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-blue-50 text-blue-800 border border-blue-200/80 shadow-2xs">
                ✓ All Essentials
              </span>
            </div>
          </div>
        </div>

        {/* Clean Modern Authentication Card */}
        <div
          className="w-full bg-white rounded-3xl p-5 sm:p-6 shadow-xl shadow-slate-200/80 border border-slate-100 relative z-10 transition-all"
        >
          {!showOTP ? (
            <>
              {/* Form Header */}
              <div className="mb-4 text-center">
                <h2 className="text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight">
                  Log in
                </h2>
                <p className="text-xs sm:text-sm text-slate-500 font-normal mt-1">
                  Enter your mobile number to continue
                </p>
              </div>

              {/* Mobile Number Input */}
              <div className="w-full mb-3.5">
                <div className="flex items-center h-12 bg-slate-50 border border-slate-200 rounded-xl overflow-hidden focus-within:bg-white focus-within:border-blue-600 focus-within:ring-2 focus-within:ring-blue-600/15 transition-all shadow-xs">
                  {/* Country Code Block */}
                  <div className="w-[74px] h-full bg-slate-100/90 border-r border-slate-200/90 text-sm font-bold text-slate-700 flex items-center justify-center gap-1 select-none">
                    <span>🇮🇳</span>
                    <span>+91</span>
                  </div>
                  {/* Phone Input Field */}
                  <input
                    ref={mobileInputRef}
                    type="tel"
                    value={mobileNumber}
                    onChange={(e) => setMobileNumber(e.target.value.replace(/\D/g, '').slice(0, 10))}
                    placeholder="Enter mobile number"
                    className="flex-1 h-full px-3.5 text-sm sm:text-base font-semibold text-slate-900 placeholder:text-slate-400 placeholder:font-normal focus:outline-none bg-transparent"
                    maxLength={10}
                    disabled={loading}
                    id="customer-mobile-input"
                  />
                </div>
              </div>

              {/* Session Invalidation Notice (e.g. Deleted Customer / Expired Session) */}
              {sessionNotice && !error && (
                <div className="w-full mb-3 text-xs sm:text-sm font-medium text-amber-800 bg-amber-50 border border-amber-200/80 p-3 rounded-xl text-center flex items-center justify-center gap-2">
                  <svg className="w-4 h-4 text-amber-600 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                  </svg>
                  <span>{sessionNotice}</span>
                </div>
              )}

              {/* Error Message */}
              {error && (
                <div className="w-full mb-3 text-xs font-medium text-red-600 bg-red-50 border border-red-200/80 p-2.5 rounded-xl text-center">
                  {error}
                </div>
              )}

              {/* Prominent Full-Width Continue CTA */}
              <div className="w-full mb-2">
                <button
                  onClick={handleContinue}
                  disabled={mobileNumber.length !== 10 || loading || otpGuard.sending}
                  id="customer-login-continue-btn"
                  className={`w-full h-12 rounded-xl font-semibold text-sm tracking-wide transition-all shadow-md active:scale-[0.99] flex items-center justify-center ${
                    mobileNumber.length === 10 && !loading && !otpGuard.sending
                      ? 'bg-gradient-to-r from-blue-700 via-blue-600 to-teal-600 hover:from-blue-800 hover:to-teal-700 text-white shadow-blue-900/20 cursor-pointer'
                      : 'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed shadow-none'
                  }`}
                >
                  {otpGuard.sending ? (
                    <span className="inline-flex items-center gap-2 text-white">
                      <svg className="animate-spin h-4 w-4 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                      </svg>
                      Sending OTP...
                    </span>
                  ) : (
                    'Continue'
                  )}
                </button>
              </div>
            </>
          ) : (
            <>
              {/* OTP Verification Header */}
              <div className="w-full mb-4 text-center">
                <h2 className="text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight">
                  Verify Mobile Number
                </h2>
                <p className="text-xs sm:text-sm text-slate-500 font-normal mt-1">
                  Enter the 4-digit code sent to{' '}
                  <span className="font-bold text-blue-700">+91 {mobileNumber}</span>
                </p>
              </div>

              {/* OTP Input Fields */}
              <div className="w-full mb-4 flex justify-center">
                <OTPInput onComplete={handleOTPComplete} disabled={loading} />
              </div>

              {/* Error Message */}
              {error && (
                <div className="w-full mb-3 text-xs font-medium text-red-600 bg-red-50 border border-red-200/80 p-2.5 rounded-xl text-center">
                  {error}
                </div>
              )}

              {/* OTP Action Buttons */}
              <div className="w-full mb-2 flex gap-2.5">
                <button
                  onClick={() => {
                    setShowOTP(false);
                    setError('');
                    otpGuard.reset();
                  }}
                  disabled={loading || otpGuard.sending}
                  className="flex-1 h-10 rounded-xl font-semibold text-xs bg-slate-100 text-slate-700 hover:bg-slate-200 active:scale-95 transition-all border border-slate-200 cursor-pointer flex items-center justify-center"
                >
                  Change Number
                </button>
                <button
                  onClick={handleContinue}
                  disabled={loading || !otpGuard.canResend}
                  className="flex-1 h-10 rounded-xl font-semibold text-xs bg-blue-50 text-blue-700 border border-blue-200/80 hover:bg-blue-100 active:scale-95 transition-all cursor-pointer flex items-center justify-center disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {otpGuard.sending
                    ? 'Sending...'
                    : otpGuard.secondsLeft > 0
                      ? `Resend in ${otpGuard.secondsLeft}s`
                      : 'Resend OTP'}
                </button>
              </div>
            </>
          )}

          {/* Legal / Trust Copy */}
          <p className="text-[11px] text-slate-400 text-center leading-relaxed mt-4 pt-3 border-t border-slate-100">
            By continuing, you agree to Olovely Total Suvidha's{' '}
            <span
              onClick={() => navigate('/privacy-policy')}
              className="text-blue-700 font-medium hover:underline cursor-pointer"
            >
              Terms of Service
            </span> &{' '}
            <span
              onClick={() => navigate('/privacy-policy')}
              className="text-blue-700 font-medium hover:underline cursor-pointer"
            >
              Privacy Policy
            </span>.
          </p>
        </div>
      </div>

      {/* Bottom Spacer for Perfect Vertical Alignment */}
      <div className="w-full max-w-sm sm:max-w-md mx-auto h-2" />
    </div>
  );
}


