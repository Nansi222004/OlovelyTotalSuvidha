import { createContext, useCallback, useContext, useState, ReactNode, useEffect, useRef } from 'react';
import { updateStatus, getDeliveryProfile, updateGeneralLocation, getSellersInRadius } from '../../../services/api/delivery/deliveryService';
import { getAuthToken } from '../../../services/api/config';

interface SellerInRange {
  _id: string;
  storeName: string;
  address: string;
  serviceRadiusKm: number;
  distanceFromDeliveryBoy: number;
}

interface DeliveryStatusContextType {
  isOnline: boolean;
  isStatusLoading: boolean;
  isUpdatingStatus: boolean;
  setIsOnline: (status: boolean) => Promise<void>;
  toggleStatus: () => Promise<void>;
  currentLocation: { latitude: number; longitude: number } | null;
  sellersInRangeCount: number;
  sellersInRange: SellerInRange[];
  locationError: string | null;
  isLoadingSellers: boolean;
  goOnlineError: string | null;
  clearGoOnlineError: () => void;
}

const getPosition = (highAccuracy: boolean) =>
  new Promise<GeolocationPosition>((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: highAccuracy,
      maximumAge: 30000,
      timeout: 15000,
    });
  });

async function getCurrentPositionOnce(): Promise<{ latitude: number; longitude: number }> {
  if (!navigator.geolocation) {
    throw new Error("UNSUPPORTED");
  }
  let position: GeolocationPosition;
  try {
    position = await getPosition(true);
  } catch (error) {
    const code = (error as GeolocationPositionError)?.code;
    // 1 = PERMISSION_DENIED: retrying with low accuracy cannot help.
    if (code === 1) throw error;
    position = await getPosition(false);
  }
  return { latitude: position.coords.latitude, longitude: position.coords.longitude };
}

function describeGoOnlineLocationError(error: unknown): string {
  if (error instanceof Error && error.message === "UNSUPPORTED") {
    return "This device does not support location. Location is required to go online.";
  }
  switch ((error as GeolocationPositionError)?.code) {
    case 1:
      return "Turn on location to go online. Allow location permission for this app in your phone settings, then try again.";
    case 2:
      return "Couldn't find your location. Turn on GPS/location and try again to go online.";
    case 3:
      return "Getting your location took too long. Move to an open area or check GPS, then try again to go online.";
    default:
      return "Turn on location to go online.";
  }
}

const DeliveryStatusContext = createContext<DeliveryStatusContextType | undefined>(undefined);

export function DeliveryStatusProvider({ children }: { children: ReactNode }) {
  const [isOnline, setIsOnlineLocal] = useState(false);
  const [isStatusLoading, setIsStatusLoading] = useState(true);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
  const [currentLocation, setCurrentLocation] = useState<{ latitude: number; longitude: number } | null>(null);
  const [sellersInRangeCount, setSellersInRangeCount] = useState(0);
  const [sellersInRange, setSellersInRange] = useState<SellerInRange[]>([]);
  const [isLoadingSellers, setIsLoadingSellers] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [goOnlineError, setGoOnlineError] = useState<string | null>(null);
  const watchIdRef = useRef<number | null>(null);
  const lastUpdateTimeRef = useRef<number>(0);
  const statusUpdateInFlightRef = useRef(false);
  const usingLowAccuracyRef = useRef(false);

  const fetchStatus = useCallback(async (showLoading = false) => {
    if (showLoading) setIsStatusLoading(true);
    try {
      const token = getAuthToken('delivery');
      if (!token) return;
      const profile = await getDeliveryProfile();
      setIsOnlineLocal(profile?.isOnline === true);
      if (typeof profile?.settings?.location === 'boolean') {
        setLocationSettingEnabled(profile.settings.location);
      }
    } catch (error) {
      // Keep the last known state on transient profile/network failures. A failed
      // refresh must never be interpreted as an intentional Go Offline action.
      console.error("Failed to fetch delivery availability", error);
    } finally {
      if (showLoading) setIsStatusLoading(false);
    }
  }, []);

  // Restore the persisted backend state on app entry and when an iOS/PWA tab
  // returns to the foreground. Socket presence is intentionally not involved.
  useEffect(() => {
    void fetchStatus(true);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && !statusUpdateInFlightRef.current) {
        void fetchStatus();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [fetchStatus]);

  // Cleanup location tracking and state on delivery logout
  useEffect(() => {
    const handleDeliveryLoggedOut = () => {
      setIsOnlineLocal(false);
      stopTracking();
      setCurrentLocation(null);
      setSellersInRange([]);
      setSellersInRangeCount(0);
      setLocationError(null);
    };

    window.addEventListener('olovely:delivery-logged-out', handleDeliveryLoggedOut);
    return () => {
      window.removeEventListener('olovely:delivery-logged-out', handleDeliveryLoggedOut);
    };
  }, []);

  const [locationSettingEnabled, setLocationSettingEnabled] = useState<boolean>(true);

  useEffect(() => {
    const handleSettingsUpdate = (e: Event) => {
      const detail = (e as CustomEvent<{ location?: boolean }>).detail;
      if (typeof detail?.location === 'boolean') {
        setLocationSettingEnabled(detail.location);
      }
    };
    window.addEventListener('olovely:delivery-settings-updated', handleSettingsUpdate);
    return () => {
      window.removeEventListener('olovely:delivery-settings-updated', handleSettingsUpdate);
    };
  }, []);

  // Location Tracking Logic
  useEffect(() => {
    if (isOnline && locationSettingEnabled) {
      startTracking();
    } else {
      stopTracking();
    }

    return () => stopTracking();
  }, [isOnline, locationSettingEnabled]);

  const startTracking = (highAccuracy = true) => {
    if (!navigator.geolocation) {
      setLocationError("Geolocation is not supported by your browser");
      return;
    }

    stopTracking();
    usingLowAccuracyRef.current = !highAccuracy;
    setLocationError(null);
    watchIdRef.current = navigator.geolocation.watchPosition(
      handleLocationUpdate,
      handleLocationError,
      {
        enableHighAccuracy: highAccuracy,
        maximumAge: highAccuracy ? 10000 : 30000,
        timeout: 15000,
      }
    );
  };

  const stopTracking = () => {
    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
  };

  const handleLocationUpdate = async (position: GeolocationPosition) => {
    const { latitude, longitude } = position.coords;
    setCurrentLocation({ latitude, longitude });
    setLocationError(null);

    // Battery optimization: only update backend every 30 seconds
    const now = Date.now();
    if (now - lastUpdateTimeRef.current > 30000) {
      lastUpdateTimeRef.current = now;
      try {
        // Update general location in backend
        await updateGeneralLocation(latitude, longitude);

        // Get sellers in radius
        setIsLoadingSellers(true);
        const data = await getSellersInRadius(latitude, longitude);
        setSellersInRangeCount(data.count || 0);
        setSellersInRange(data.sellers || []);
      } catch (error) {
        console.error("Failed to update location or fetch sellers in radius", error);
      } finally {
        setIsLoadingSellers(false);
      }
    }
  };

  const handleLocationError = (error: GeolocationPositionError) => {
    if (
      (error.code === error.POSITION_UNAVAILABLE || error.code === error.TIMEOUT) &&
      !usingLowAccuracyRef.current
    ) {
      startTracking(false);
      return;
    }

    let message = "An unknown error occurred with location services";
    switch (error.code) {
      case error.PERMISSION_DENIED:
        message = "Location permission denied. Please enable it in settings.";
        break;
      case error.POSITION_UNAVAILABLE:
        message = "Location information is unavailable.";
        break;
      case error.TIMEOUT:
        message = "The request to get user location timed out.";
        break;
    }
    setLocationError(message);
    console.error("Location error:", error);
  };

  const setIsOnline = async (status: boolean) => {
    if (isStatusLoading || statusUpdateInFlightRef.current || status === isOnline) return;

    statusUpdateInFlightRef.current = true;
    setIsUpdatingStatus(true);
    setGoOnlineError(null);
    try {
      // A rider without a known location can never be matched to a store, so
      // going online requires a location fix first.
      let fix: { latitude: number; longitude: number } | null = null;
      if (status) {
        try {
          fix = await getCurrentPositionOnce();
        } catch (error) {
          setGoOnlineError(describeGoOnlineLocationError(error));
          return;
        }
      }

      const response = await updateStatus(status);
      // The API response is authoritative; do not force the UI to the requested
      // value if the server persisted something different.
      const nowOnline = response?.data?.isOnline === true;
      setIsOnlineLocal(nowOnline);

      if (nowOnline && fix) {
        // Save the location right away so stores can assign orders immediately,
        // instead of waiting for the first watchPosition update.
        setCurrentLocation(fix);
        lastUpdateTimeRef.current = Date.now();
        try {
          await updateGeneralLocation(fix.latitude, fix.longitude);
          const sellersData = await getSellersInRadius(fix.latitude, fix.longitude);
          setSellersInRangeCount(sellersData.count);
          setSellersInRange(sellersData.sellers);
        } catch (error) {
          lastUpdateTimeRef.current = 0;
          console.error("Failed to save location after going online", error);
        }
      }
    } catch (error: any) {
      console.error("Failed to update status", error);
      setGoOnlineError(error?.response?.data?.message || error?.message || "Failed to update online status. Please try again.");
      await fetchStatus();
    } finally {
      statusUpdateInFlightRef.current = false;
      setIsUpdatingStatus(false);
    }
  };

  const toggleStatus = async () => {
    await setIsOnline(!isOnline);
  };

  return (
    <DeliveryStatusContext.Provider value={{
      isOnline,
      isStatusLoading,
      isUpdatingStatus,
      setIsOnline,
      toggleStatus,
      currentLocation,
      sellersInRangeCount,
      sellersInRange,
      locationError,
      isLoadingSellers,
      goOnlineError,
      clearGoOnlineError: () => setGoOnlineError(null)
    }}>
      {children}
    </DeliveryStatusContext.Provider>
  );
}

export function useDeliveryStatus() {
  const context = useContext(DeliveryStatusContext);
  if (context === undefined) {
    return {
      isOnline: false,
      isStatusLoading: true,
      isUpdatingStatus: false,
      setIsOnline: async () => {},
      toggleStatus: async () => {},
      currentLocation: null,
      sellersInRangeCount: 0,
      sellersInRange: [],
      locationError: null,
      isLoadingSellers: false,
      goOnlineError: null,
      clearGoOnlineError: () => {},
    };
  }
  return context;
}

