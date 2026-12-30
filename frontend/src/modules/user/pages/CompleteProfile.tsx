import React, { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../../../context/AuthContext";
import { useLanguage } from "../../../context/LanguageContext";
import { getProfile, updateProfile } from "../../../services/api/customerService";
import { addAddress, getAddresses } from "../../../services/api/customerAddressService";
import { parseGoogleGeocodeResult } from "../../../utils/addressUtils";
import userLogo from "@assets/user_logo.jpg";

const ADDRESS_TYPES: Array<"Home" | "Work" | "Hotel" | "Other"> = ["Home", "Work", "Hotel", "Other"];

export default function CompleteProfile() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user, updateUser, logout } = useAuth();
  const { t } = useLanguage();

  const initialName =
    user?.name && user.name.trim().toLowerCase() !== "user" ? user.name.trim() : "";
  const initialEmail =
    user?.email && !user.email.toLowerCase().endsWith("@olovely.temp") ? user.email.trim() : "";

  const [fullName, setFullName] = useState(initialName);
  const [email, setEmail] = useState(initialEmail);
  const [address, setAddress] = useState("");
  const [landmark, setLandmark] = useState("");
  const [city, setCity] = useState("");
  const [stateName, setStateName] = useState("");
  const [pincode, setPincode] = useState("");
  const [addressType, setAddressType] = useState<"Home" | "Work" | "Hotel" | "Other">("Home");
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [checkingExisting, setCheckingExisting] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const from = (location.state as any)?.from || "/";

  // If the customer already has a real name and a saved address, skip straight to destination
  useEffect(() => {
    let alive = true;
    const verifyStatus = async () => {
      try {
        const [profileRes, addrRes] = await Promise.all([getProfile(), getAddresses()]);
        if (!alive) return;
        const p = profileRes?.data;
        const addresses = Array.isArray(addrRes?.data) ? addrRes.data : addrRes?.data ? [addrRes.data] : [];
        const hasRealName = Boolean(p?.name && p.name.trim().toLowerCase() !== "user");
        const hasAddr = addresses.length > 0;

        if (hasRealName && !fullName) setFullName(p!.name.trim());
        if (p?.email && !p.email.toLowerCase().endsWith("@olovely.temp") && !email) {
          setEmail(p.email.trim());
        }

        if (hasRealName && hasAddr) {
          if (user) {
            updateUser({
              ...user,
              name: p!.name,
              email: p!.email,
              profileCompleted: true,
              hasAddress: true,
            });
          }
          navigate(from, { replace: true });
          return;
        }
      } catch {
        // Stay on form if check fails
      } finally {
        if (alive) setCheckingExisting(false);
      }
    };
    verifyStatus();
    return () => {
      alive = false;
    };
  }, []);

  const handleUseCurrentLocation = () => {
    if (!navigator.geolocation) {
      setError("Location is not supported on this device.");
      return;
    }
    setLocating(true);
    setError("");
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        setCoords({ lat, lng });

        const applyParsedAddress = (parsed: {
          street?: string;
          formattedAddress?: string;
          city?: string;
          state?: string;
          pincode?: string;
          landmark?: string;
        }) => {
          const streetLine = (parsed.street || parsed.formattedAddress || "").trim();
          if (streetLine) setAddress(streetLine);
          if (parsed.city) setCity(parsed.city.trim());
          if (parsed.state) setStateName(parsed.state.trim());
          if (parsed.pincode) {
            const digits = parsed.pincode.replace(/\D/g, "").slice(0, 6);
            if (digits) setPincode(digits);
          }
          if (parsed.landmark && !landmark.trim()) {
            setLandmark(parsed.landmark.trim());
          }
        };

        try {
          let filled = false;
          if (window.google?.maps?.Geocoder) {
            const geocoder = new window.google.maps.Geocoder();
            const googleResult = await new Promise<google.maps.GeocoderResult | null>((resolve) => {
              geocoder.geocode({ location: { lat, lng } }, (results, status) => {
                if (status === "OK" && results && results[0]) resolve(results[0]);
                else resolve(null);
              });
            });
            if (googleResult) {
              applyParsedAddress(parseGoogleGeocodeResult(googleResult));
              filled = true;
            }
          }

          if (!filled) {
            const res = await fetch(
              `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1&accept-language=en`,
            );
            if (res.ok) {
              const data = await res.json();
              const addr = data.address || {};
              const streetParts = [
                addr.house_number,
                addr.road || addr.residential || addr.pedestrian,
                addr.suburb || addr.neighbourhood || addr.locality,
              ].filter(Boolean);
              applyParsedAddress({
                street: streetParts.length > 0 ? streetParts.join(", ") : data.display_name || "",
                city: addr.city || addr.town || addr.village || addr.county || addr.state_district || "",
                state: addr.state || "",
                pincode: addr.postcode || "",
              });
            }
          }
        } catch {
          // GPS pin is still saved even if reverse geocoding fails
        } finally {
          setLocating(false);
        }
      },
      () => {
        setError("Could not fetch GPS location. Please enter your address below.");
        setLocating(false);
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");

    const trimmedName = fullName.trim();
    const trimmedEmail = email.trim();
    const trimmedAddress = address.trim();
    const trimmedCity = city.trim();
    const trimmedState = stateName.trim();
    const trimmedPincode = pincode.trim();

    if (!trimmedName || trimmedName.length < 2 || trimmedName.toLowerCase() === "user") {
      setError("Please enter your full name.");
      return;
    }
    if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setError("Please enter a valid email address.");
      return;
    }
    if (!trimmedAddress || trimmedAddress.length < 5) {
      setError("Please enter your complete house/street address.");
      return;
    }
    if (!trimmedCity) {
      setError("Please enter your city.");
      return;
    }
    if (!/^[0-9]{6}$/.test(trimmedPincode)) {
      setError("Please enter a valid 6-digit pincode.");
      return;
    }

    setSubmitting(true);
    try {
      const profilePayload: { name: string; email?: string } = { name: trimmedName };
      if (trimmedEmail) profilePayload.email = trimmedEmail;

      const profileRes = await updateProfile(profilePayload);
      if (!profileRes?.success) {
        throw new Error(profileRes?.message || "Failed to save profile details");
      }

      const phone = user?.phone || profileRes.data?.phone || "";
      const commaIdx = trimmedAddress.indexOf(",");
      const flatPart = commaIdx > 0 ? trimmedAddress.slice(0, commaIdx).trim() : trimmedAddress;
      const streetPart =
        commaIdx > 0 && trimmedAddress.slice(commaIdx + 1).trim()
          ? trimmedAddress.slice(commaIdx + 1).trim()
          : trimmedCity || trimmedAddress;
      const addrRes = await addAddress({
        fullName: trimmedName,
        phone,
        address: trimmedAddress,
        flat: flatPart,
        street: streetPart,
        landmark: landmark.trim() || undefined,
        city: trimmedCity,
        state: trimmedState || undefined,
        pincode: trimmedPincode,
        type: addressType,
        isDefault: true,
        ...(coords ? { latitude: coords.lat, longitude: coords.lng } : {}),
      });
      if (!addrRes?.success) {
        throw new Error(addrRes?.message || "Failed to save delivery address");
      }

      if (user) {
        updateUser({
          ...user,
          name: trimmedName,
          email: trimmedEmail || user.email,
          profileCompleted: true,
          hasAddress: true,
        });
      }

      navigate(from, { replace: true });
    } catch (err: any) {
      setError(err?.response?.data?.message || err?.message || "Could not save your details. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  if (checkingExisting) {
    return (
      <div className="min-h-[100dvh] w-full bg-white flex flex-col items-center justify-center px-4">
        <div className="animate-spin rounded-full h-10 w-10 border-3 border-emerald-600 border-t-transparent mb-3" />
        <p className="text-sm text-slate-500 font-medium">Checking your account details...</p>
      </div>
    );
  }

  return (
    <div
      className="min-h-[100dvh] w-full bg-white flex flex-col items-center relative overflow-x-hidden overflow-y-auto px-4 py-6 sm:px-6 sm:py-8 customer-app-root"
      style={{
        paddingTop: "calc(1.25rem + var(--app-sat))",
        paddingBottom: "calc(1.5rem + var(--app-sab))",
      }}
    >
      <div className="fixed -top-24 left-1/2 -translate-x-1/2 w-full max-w-lg h-72 bg-gradient-to-b from-emerald-100/70 via-teal-50/40 to-transparent pointer-events-none -z-10 blur-2xl" />

      <div className="w-full max-w-md mx-auto my-auto z-10">
        <div className="flex items-center justify-between mb-3">
          <button
            type="button"
            onClick={() => navigate("/language-selection", { replace: true, state: { from } })}
            className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200/80 flex items-center justify-center transition-all active:scale-95 shadow-xs cursor-pointer"
            aria-label="Go back"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path d="M15 18L9 12L15 6" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button
            type="button"
            onClick={() => {
              logout();
              navigate("/login", { replace: true });
            }}
            className="text-xs font-semibold text-slate-500 hover:text-slate-800 px-3 py-1.5 rounded-full bg-slate-100 hover:bg-slate-200 transition-colors cursor-pointer"
          >
            Change Number
          </button>
        </div>

        <div className="flex flex-col items-center text-center mb-5">
          <div className="mb-3 p-2 bg-white/90 rounded-2xl shadow-xs border border-slate-100">
            <img src={userLogo} alt="Olovely Total Suvidha" className="w-28 h-auto max-h-10 object-contain" />
          </div>
          <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight">
            {t("onboarding.title", "Complete Your Details")}
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            {t("onboarding.subtitle", "Fill in your name & delivery address once so you can order smoothly")}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="bg-white border border-slate-200 rounded-2xl shadow-sm p-4 sm:p-5 space-y-4">
          {error && (
            <div className="bg-red-50 border border-red-200 text-red-700 text-xs sm:text-sm px-3.5 py-2.5 rounded-xl">
              {error}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Full Name <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Enter your full name"
              className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Email <span className="text-slate-400 font-normal">(Optional)</span>
            </label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
            />
          </div>

          <div className="pt-2 border-t border-slate-100">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold uppercase tracking-wide text-slate-600">
                Delivery Address
              </span>
              <button
                type="button"
                onClick={handleUseCurrentLocation}
                disabled={locating}
                className="text-xs font-semibold text-emerald-700 hover:text-emerald-800 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-lg cursor-pointer"
              >
                {locating ? "Locating..." : coords ? "GPS Pin Saved ✓" : "Use Current GPS"}
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  House No., Building, Street / Area <span className="text-red-500">*</span>
                </label>
                <textarea
                  rows={2}
                  required
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="e.g. House 12, Shanti Nagar, Near Main Market"
                  className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none resize-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Landmark <span className="text-slate-400 font-normal">(Optional)</span>
                </label>
                <input
                  type="text"
                  value={landmark}
                  onChange={(e) => setLandmark(e.target.value)}
                  placeholder="Near temple, school, etc."
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    City <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    placeholder="City"
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Pincode <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    required
                    value={pincode}
                    onChange={(e) => setPincode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    placeholder="6-digit pincode"
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  State <span className="text-slate-400 font-normal">(Optional)</span>
                </label>
                <input
                  type="text"
                  value={stateName}
                  onChange={(e) => setStateName(e.target.value)}
                  placeholder="State"
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Address Type</label>
                <div className="grid grid-cols-4 gap-2">
                  {ADDRESS_TYPES.map((typeOption) => (
                    <button
                      key={typeOption}
                      type="button"
                      onClick={() => setAddressType(typeOption)}
                      className={`py-2 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                        addressType === typeOption
                          ? "bg-emerald-600 text-white border-emerald-600"
                          : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                      }`}
                    >
                      {typeOption}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-400 text-white font-bold text-sm shadow-sm transition-colors cursor-pointer"
          >
            {submitting ? "Saving Details..." : "Save & Start Shopping"}
          </button>
        </form>
      </div>
    </div>
  );
}
