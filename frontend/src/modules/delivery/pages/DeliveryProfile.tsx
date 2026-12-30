import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import DeliveryHeader from '../components/DeliveryHeader';
import { useDeliveryUser } from '../context/DeliveryUserContext';
import { useDeliveryStatus } from '../context/DeliveryStatusContext';
import { getDeliveryProfile, updateProfile } from '../../../services/api/delivery/deliveryService';
import { useToast } from '../../../context/ToastContext';
import { useLanguage } from '../../../context/LanguageContext';
import { getCurrentLocationAddress, reverseGeocodeCoordinates } from '../../../utils/currentLocationAddress';

export default function DeliveryProfile() {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const { t } = useLanguage();
  const [isEditing, setIsEditing] = useState(false);
  const [locating, setLocating] = useState(false);
  const { userName, setUserName } = useDeliveryUser();
  const { currentLocation } = useDeliveryStatus();

  const [profileData, setProfileData] = useState({
    name: '',
    phone: '',
    email: '',
    address: '',
    vehicleNumber: '',
    vehicleType: 'Bike',
    joinDate: '',
    totalDeliveries: 0,
    rating: 0,
    accountName: '',
    bankName: '',
    accountNumber: '',
    ifscCode: '',
    upiId: '',
  });

  const [fetchError, setFetchError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // Fetch profile data on mount
  const fetchProfile = async () => {
    try {
      setFetchError(null);
      const data = await getDeliveryProfile();
      setProfileData({
        name: data.name || '',
        phone: data.mobile || '',
        email: data.email || '',
        address: data.address || '',
        vehicleNumber: data.vehicleNumber || '',
        vehicleType: data.vehicleType || 'Bike',
        joinDate: new Date(data.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }),
        totalDeliveries: data.totalDeliveredCount || 0,
        rating: typeof data.rating === 'number' ? data.rating : 0,
        accountName: data.accountName || '',
        bankName: data.bankName || '',
        accountNumber: data.accountNumber || '',
        ifscCode: data.ifscCode || '',
        upiId: data.upiId || '',
      });
      setUserName(data.name);
    } catch (error: unknown) {
      console.error("Failed to fetch profile", error);
      const msg = error instanceof Error ? error.message : "Failed to load profile";
      setFetchError(msg);
      showToast("Failed to load profile. Please retry.", "error");
    }
  };

  useEffect(() => {
    fetchProfile();
  }, [setUserName]);

  const handleEdit = () => {
    setIsEditing(true);
  };

  const handleCancel = () => {
    setIsEditing(false);
    // Re-fetch saved profile to discard unsaved edits
    getDeliveryProfile().then((data) => {
      if (data) {
        setProfileData((prev) => ({
          ...prev,
          name: data.name || "",
          phone: data.mobile || "",
          email: data.email || "",
          address: data.address || "",
          vehicleNumber: data.vehicleNumber || "",
          vehicleType: data.vehicleType || "Bike",
          accountName: data.accountName || "",
          bankName: data.bankName || "",
          accountNumber: data.accountNumber || "",
          ifscCode: data.ifscCode || "",
          upiId: data.upiId || "",
        }));
      }
    }).catch(() => {});
  };

  const handleSave = async () => {
    if (isSaving) return;
    if (!profileData.name.trim()) {
      showToast("Name is required", "error");
      return;
    }
    if (profileData.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profileData.email.trim())) {
      showToast("Please enter a valid email address", "error");
      return;
    }
    if (profileData.upiId.trim() && !/^[\w.\-]{2,}@[a-zA-Z]{2,}$/.test(profileData.upiId.trim())) {
      showToast("Please enter a valid UPI ID (e.g. name@upi)", "error");
      return;
    }

    setIsSaving(true);
    try {
      await updateProfile({
        name: profileData.name.trim(),
        email: profileData.email.trim(),
        address: profileData.address.trim(),
        vehicleNumber: profileData.vehicleNumber.trim(),
        vehicleType: profileData.vehicleType,
        accountName: profileData.accountName.trim(),
        bankName: profileData.bankName.trim(),
        accountNumber: profileData.accountNumber.trim(),
        ifscCode: profileData.ifscCode.trim(),
        upiId: profileData.upiId.trim(),
      });
      setUserName(profileData.name.trim());
      setIsEditing(false);
      showToast("Profile updated successfully", "success");
    } catch (error: unknown) {
      console.error("Failed to update profile", error);
      const msg = error instanceof Error ? error.message : "Failed to update profile";
      showToast(msg, "error");
    } finally {
      setIsSaving(false);
    }
  };


  const handleUseCurrentLocation = async () => {
    setLocating(true);
    try {
      let loc;
      try {
        loc = await getCurrentLocationAddress();
      } catch (gpsError: any) {
        const isPermissionDenied = /permission denied/i.test(gpsError?.message || '');
        // When DeliveryStatusContext already holds an active fix from watchPosition,
        // reuse it instead of failing if a competing getCurrentPosition call times out.
        if (!isPermissionDenied && currentLocation?.latitude && currentLocation?.longitude) {
          loc = await reverseGeocodeCoordinates(currentLocation.latitude, currentLocation.longitude);
        } else {
          throw gpsError;
        }
      }
      if (!loc.address) {
        showToast("Got your location but couldn't find the address. Please type it.", "error");
        return;
      }
      setProfileData((prev) => ({ ...prev, address: loc.address }));
    } catch (error: any) {
      showToast(error?.message || "Could not get your current location", "error");
    } finally {
      setLocating(false);
    }
  };

  const handleInputChange = (field: string, value: string) => {
    setProfileData((prev) => ({
      ...prev,
      [field]: value,
    }));
  };

  return (
    <div className="min-h-screen bg-neutral-100 pb-20">
      <DeliveryHeader />
      <div className="px-4 py-4">
        <div className="flex items-center mb-4">
          <button
            onClick={() => navigate(-1)}
            className="mr-3 p-2 hover:bg-neutral-200 rounded-full transition-colors"
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path
                d="M15 18L9 12L15 6"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          <h2 className="text-neutral-900 text-xl font-semibold">{t("delivery.profile", "Profile")}</h2>
        </div>

        {/* Profile Card */}
        <div className="bg-white rounded-xl p-6 shadow-sm border border-neutral-200 mb-4">
          <div className="flex flex-col items-center mb-6">
            <div className="w-24 h-24 rounded-full bg-gradient-to-br from-orange-400 to-orange-600 flex items-center justify-center mb-4">
              <span className="text-white text-3xl font-bold">
                {(profileData.name || 'D').split(' ').filter(Boolean).map(n => n[0]).join('')}
              </span>
            </div>
            {isEditing ? (
              <div className="w-full max-w-xs">
                <input
                  type="text"
                  value={profileData.name}
                  onChange={(e) => handleInputChange('name', e.target.value)}
                  className="w-full text-center text-neutral-900 text-xl font-semibold mb-2 px-3 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
                <input
                  type="tel"
                  value={profileData.phone}
                  disabled
                  title="Phone number cannot be changed here"
                  className="w-full text-center text-neutral-500 bg-neutral-50 text-sm px-3 py-2 border border-neutral-200 rounded-lg cursor-not-allowed"
                />
              </div>
            ) : (
              <>
                <h3 className="text-neutral-900 text-xl font-semibold mb-1">{profileData.name}</h3>
                <p className="text-neutral-600 text-sm">{profileData.phone}</p>
              </>
            )}
            <div className="flex items-center gap-1 mt-2">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path
                  d="M12 2L15.09 8.26L22 9.27L17 14.14L18.18 21.02L12 17.77L5.82 21.02L7 14.14L2 9.27L8.91 8.26L12 2Z"
                  fill="#22c55e"
                />
              </svg>
              <span className="text-neutral-900 font-semibold">{profileData.rating}</span>
            </div>
          </div>
        </div>

        {/* Profile Details */}
        <div className="bg-white rounded-xl shadow-sm border border-neutral-200 overflow-hidden">
          <div className="p-4 border-b border-neutral-200">
            <h3 className="text-neutral-900 font-semibold">{t("delivery.personalInformation", "Personal Information")}</h3>
          </div>
          <div className="divide-y divide-neutral-200">
            <div className="p-4">
              <p className="text-neutral-500 text-xs mb-1">{t("delivery.email", "Email")}</p>
              {isEditing ? (
                <input
                  type="email"
                  value={profileData.email}
                  onChange={(e) => handleInputChange('email', e.target.value)}
                  className="w-full text-neutral-900 text-sm px-3 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              ) : (
                <p className="text-neutral-900 text-sm">{profileData.email}</p>
              )}
            </div>
            <div className="p-4">
              <p className="text-neutral-500 text-xs mb-1">{t("delivery.address", "Address")}</p>
              {isEditing ? (
                <>
                  <textarea
                    value={profileData.address}
                    onChange={(e) => handleInputChange('address', e.target.value)}
                    rows={2}
                    className="w-full text-neutral-900 text-sm px-3 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-orange-500 resize-none"
                  />
                  <button
                    type="button"
                    onClick={handleUseCurrentLocation}
                    disabled={locating}
                    className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-orange-200 bg-orange-50 px-3 py-1.5 text-xs font-semibold text-orange-700 hover:bg-orange-100 disabled:opacity-60 disabled:cursor-wait"
                  >
                    <span aria-hidden="true">📍</span>
                    {locating ? t("delivery.fetchingLocation", "Fetching location...") : t("delivery.useCurrentLocation", "Use current location")}
                  </button>
                </>
              ) : (
                <p className="text-neutral-900 text-sm">{profileData.address}</p>
              )}
            </div>
            <div className="p-4">
              <p className="text-neutral-500 text-xs mb-1">{t("delivery.vehicleNumber", "Vehicle Number")}</p>
              {isEditing ? (
                <input
                  type="text"
                  value={profileData.vehicleNumber}
                  onChange={(e) => handleInputChange('vehicleNumber', e.target.value)}
                  className="w-full text-neutral-900 text-sm px-3 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              ) : (
                <p className="text-neutral-900 text-sm">{profileData.vehicleNumber}</p>
              )}
            </div>
            <div className="p-4">
              <p className="text-neutral-500 text-xs mb-1">{t("delivery.vehicleType", "Vehicle Type")}</p>
              {isEditing ? (
                <select
                  value={profileData.vehicleType}
                  onChange={(e) => handleInputChange('vehicleType', e.target.value)}
                  className="w-full text-neutral-900 text-sm px-3 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-orange-500"
                >
                  <option value="Bike">{t("delivery.bike", "Bike")}</option>
                  <option value="Scooter">{t("delivery.scooter", "Scooter")}</option>
                  <option value="Car">{t("delivery.car", "Car")}</option>
                  <option value="Cycle">{t("delivery.cycle", "Cycle")}</option>
                </select>
              ) : (
                <p className="text-neutral-900 text-sm">
                  {profileData.vehicleType === 'Bike' ? t("delivery.bike", "Bike") :
                   profileData.vehicleType === 'Scooter' ? t("delivery.scooter", "Scooter") :
                   profileData.vehicleType === 'Car' ? t("delivery.car", "Car") :
                   profileData.vehicleType === 'Cycle' ? t("delivery.cycle", "Cycle") :
                   profileData.vehicleType}
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Bank Details */}
        <div className="bg-white rounded-xl shadow-sm border border-neutral-200 overflow-hidden mt-4">
          <div className="p-4 border-b border-neutral-200">
            <h3 className="text-neutral-900 font-semibold">{t("delivery.bankDetails", "Bank Details")}</h3>
          </div>
          <div className="divide-y divide-neutral-200">
            <div className="p-4">
              <p className="text-neutral-500 text-xs mb-1">{t("delivery.accountHolderName", "Account Holder Name")}</p>
              {isEditing ? (
                <input
                  type="text"
                  value={profileData.accountName}
                  onChange={(e) => handleInputChange('accountName', e.target.value)}
                  className="w-full text-neutral-900 text-sm px-3 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              ) : (
                <p className="text-neutral-900 text-sm">{profileData.accountName || t("delivery.notSet", "Not Set")}</p>
              )}
            </div>
            <div className="p-4">
              <p className="text-neutral-500 text-xs mb-1">{t("delivery.bankName", "Bank Name")}</p>
              {isEditing ? (
                <input
                  type="text"
                  value={profileData.bankName}
                  onChange={(e) => handleInputChange('bankName', e.target.value)}
                  className="w-full text-neutral-900 text-sm px-3 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              ) : (
                <p className="text-neutral-900 text-sm">{profileData.bankName || t("delivery.notSet", "Not Set")}</p>
              )}
            </div>
            <div className="p-4">
              <p className="text-neutral-500 text-xs mb-1">{t("delivery.accountNumber", "Account Number")}</p>
              {isEditing ? (
                <input
                  type="text"
                  value={profileData.accountNumber}
                  onChange={(e) => handleInputChange('accountNumber', e.target.value)}
                  className="w-full text-neutral-900 text-sm px-3 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              ) : (
                <p className="text-neutral-900 text-sm">{profileData.accountNumber ? `XXXX${profileData.accountNumber.slice(-4)}` : t("delivery.notSet", "Not Set")}</p>
              )}
            </div>
            <div className="p-4">
              <p className="text-neutral-500 text-xs mb-1">{t("delivery.ifscCode", "IFSC Code")}</p>
              {isEditing ? (
                <input
                  type="text"
                  value={profileData.ifscCode}
                  onChange={(e) => handleInputChange('ifscCode', e.target.value)}
                  className="w-full text-neutral-900 text-sm px-3 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              ) : (
                <p className="text-neutral-900 text-sm">{profileData.ifscCode || t("delivery.notSet", "Not Set")}</p>
              )}
            </div>
          </div>
        </div>

        {/* UPI Details */}
        <div className="bg-white rounded-xl shadow-sm border border-neutral-200 overflow-hidden mt-4">
          <div className="p-4 border-b border-neutral-200">
            <h3 className="text-neutral-900 font-semibold">{t("delivery.upiDetails", "UPI Details")}</h3>
          </div>
          <div className="p-4">
            <p className="text-neutral-500 text-xs mb-1">{t("delivery.upiId", "UPI ID")}</p>
            {isEditing ? (
              <div>
                <input
                  type="text"
                  value={profileData.upiId}
                  onChange={(e) => handleInputChange('upiId', e.target.value)}
                  className="w-full text-neutral-900 text-sm px-3 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-orange-500 font-mono"
                />
              </div>
            ) : (
              <p className="text-neutral-900 text-sm font-mono">{profileData.upiId || t("delivery.notSet", "Not Set")}</p>
            )}
          </div>
        </div>

        {/* Stats Card */}
        <div className="bg-white rounded-xl shadow-sm border border-neutral-200 mt-4 p-4">
          <div className="grid grid-cols-2 gap-4">
            <div className="text-center">
              <p className="text-neutral-500 text-xs mb-1">{t("delivery.totalDeliveries", "Total Deliveries")}</p>
              <p className="text-neutral-900 text-2xl font-bold">{profileData.totalDeliveries}</p>
            </div>
            <div className="text-center">
              <p className="text-neutral-500 text-xs mb-1">{t("delivery.joinedOn", "Joined On")}</p>
              <p className="text-neutral-900 text-sm font-semibold">{profileData.joinDate}</p>
            </div>
          </div>
        </div>

        {/* Edit/Save/Cancel Buttons */}
        {isEditing ? (
          <div className="flex gap-3 mt-4">
            <button
              onClick={handleCancel}
              className="flex-1 bg-neutral-200 text-neutral-900 rounded-xl py-3 font-semibold hover:bg-neutral-300 transition-colors"
            >
              {t("delivery.cancel", "Cancel")}
            </button>
            <button
              onClick={handleSave}
              className="flex-1 bg-orange-500 text-white rounded-xl py-3 font-semibold hover:bg-orange-600 transition-colors"
            >
              {t("delivery.saveChanges", "Save Changes")}
            </button>
          </div>
        ) : (
          <button
            onClick={handleEdit}
            className="w-full mt-4 bg-orange-500 text-white rounded-xl py-3 font-semibold hover:bg-orange-600 transition-colors"
          >
            {t("delivery.editProfile", "Edit Profile")}
          </button>
        )}

      </div>

    </div>
  );
}

