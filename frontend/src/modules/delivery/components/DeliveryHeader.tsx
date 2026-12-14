import { useDeliveryStatus } from '../context/DeliveryStatusContext';
import { useDeliveryUser } from '../context/DeliveryUserContext';
import { useLanguage } from '../../../context/LanguageContext';
import LanguageSelector from '../../../components/LanguageSelector';
import deliveryLogo from '@assets/delivery_logo.jpg';

interface DeliveryHeaderProps {
  userName?: string;
}

export default function DeliveryHeader({ userName }: DeliveryHeaderProps) {
  const { isOnline, toggleStatus, isUpdatingStatus, goOnlineError, clearGoOnlineError } = useDeliveryStatus();
  const { userName: contextUserName } = useDeliveryUser();
  const { t } = useLanguage();
  const displayName = userName || contextUserName;

  return (
    <div className="bg-white shadow-sm app-safe-area-top">
      {/* Offline Banner */}
      {!isOnline && (
        <div className="px-4 py-2 bg-neutral-500 text-white text-xs font-medium text-center">
          {t("delivery.offDuty", "Offline")}
        </div>
      )}
      
      {/* Header Content */}
      <div className="px-4 py-3">
        {/* App Title and Language Selector */}
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2.5">
            <img
              src={deliveryLogo}
              alt="Olovely Delivery"
              className="w-8 h-8 rounded-lg object-contain shadow-xs border border-neutral-100"
            />
            <h1 className={`text-xl font-bold transition-colors ${
              isOnline ? 'text-green-600' : 'text-neutral-500'
            }`}>
              Olovely Delivery
            </h1>
          </div>
          <LanguageSelector variant="dropdown" />
        </div>
        
        {/* User Info Bar */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            {/* Profile Icon */}
            <div className={`w-10 h-10 rounded-full flex items-center justify-center transition-colors ${
              isOnline ? 'bg-green-600' : 'bg-neutral-400'
            }`}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                <circle cx="12" cy="8" r="4" stroke="white" strokeWidth="2" fill="none"/>
                <path d="M4 20c0-4 3.5-7 8-7s8 3 8 7" stroke="white" strokeWidth="2" strokeLinecap="round" fill="none"/>
              </svg>
            </div>
            <div className="flex flex-col">
              <span className="text-neutral-700 text-sm">{t("common.welcome", "Hello")}</span>
              <span className="text-neutral-900 text-xs font-medium">{displayName}</span>
            </div>
          </div>
          
          {/* Toggle Switch */}
          <button
            onClick={() => void toggleStatus()}
            disabled={isUpdatingStatus}
            aria-label={isOnline ? 'Go Offline' : 'Go Online'}
            aria-pressed={isOnline}
            className={`relative w-12 h-6 rounded-full transition-colors ${
              isOnline ? 'bg-green-600' : 'bg-neutral-300'
            } disabled:opacity-60 disabled:cursor-wait`}
          >
            <div
              className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full transition-transform ${
                isOnline ? 'translate-x-6' : 'translate-x-0'
              }`}
            />
          </button>
        </div>
        {goOnlineError && !isOnline && (
          <div
            role="alert"
            className="mt-3 p-2 bg-red-50 border border-red-100 rounded text-xs text-red-600 flex items-start gap-2"
          >
            <span className="flex-1">{goOnlineError}</span>
            <button
              type="button"
              onClick={clearGoOnlineError}
              aria-label="Dismiss"
              className="text-red-400 hover:text-red-600 font-bold leading-none"
            >
              ×
            </button>
          </div>
        )}
      </div>
    </div>
  );
}




