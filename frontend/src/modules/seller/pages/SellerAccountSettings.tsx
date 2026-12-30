import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { getSellerProfile, updateSellerProfile, deleteSellerAccount } from '../../../services/api/auth/sellerAuthService';
import { clearSellerSession } from '../../../services/api/config';
import { useAuth } from '../../../context/AuthContext';
import { useToast } from '../../../context/ToastContext';
import { getHeaderCategoriesPublic, HeaderCategory } from '../../../services/api/headerCategoryService';
import GoogleMapsAutocomplete from '../../../components/GoogleMapsAutocomplete';
import LocationPickerMap from '../../../components/LocationPickerMap';
import { ConfirmationModal } from '../../../components/ConfirmationModal';
import { useSellerChannel } from '../../../context/SellerChannelContext';
import {
    buildSellerLocationFields,
    hasValidStoreCoordinates,
    reverseGeocodeStoreCoordinates,
} from '../../../utils/sellerLocation';
import { getCurrentLocationAddress } from '../../../utils/currentLocationAddress';
import { uploadImage } from '../../../services/api/uploadService';
import { filterCategoriesForVendorType } from '../../../utils/sellerCategoryCompatibility';

const SellerAccountSettings = () => {
    const navigate = useNavigate();
    const { user, updateUser, logout } = useAuth();
    const { showToast } = useToast();
    const { activeChannel, isHybrid, isQuickCommerceOnly, isEcommerceOnly, isLegacy } = useSellerChannel();
    const [activeTab, setActiveTab] = useState('profile');
    const [isEditing, setIsEditing] = useState(false);
    const [savedSellerSnapshot, setSavedSellerSnapshot] = useState<any>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [headerCategories, setHeaderCategories] = useState<HeaderCategory[]>([]);
    const [saveLoading, setSaveLoading] = useState(false);
    const [uploadingImage, setUploadingImage] = useState<'profile' | 'logo' | 'storeBanner' | null>(null);
    const [locating, setLocating] = useState(false);

    // Sets the store address AND the map pin to where this device is now (seller must be at the store).
    const handleUseCurrentLocation = async () => {
        setLocating(true);
        setError(null);
        try {
            const loc = await getCurrentLocationAddress();
            const fields = buildSellerLocationFields(loc.address, loc.latitude, loc.longitude, loc);
            setSellerData(prev => ({
                ...prev,
                ...fields,
                city: fields.city || prev.city,
            }));
            if (!loc.address) setError('Pin placed at your current location, but the address could not be found. Please check the address before saving.');
        } catch (locError: any) {
            setError(locError?.message || 'Could not get your current location.');
        } finally {
            setLocating(false);
        }
    };
    const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
    const [isDeleting, setIsDeleting] = useState(false);



    // Initial state with empty values
    const [sellerData, setSellerData] = useState({
        sellerName: '',
        email: '',
        mobile: '',
        storeName: '',
        category: '',
        categories: [] as string[],
        address: '',
        city: '',
        searchLocation: '',
        latitude: '',
        longitude: '',
        serviceRadiusKm: '10',
        panCard: '',
        taxName: '',
        taxNumber: '',
        accountName: '',
        bankName: '',
        branch: '',
        accountNumber: '',
        ifsc: '',
        upiId: '',
        profile: '',
        logo: '',
        storeBanner: '',
        storeDescription: '',
        commission: 0,
        status: ''
    });

    useEffect(() => {
        fetchProfile();
        fetchCategories();
    }, []);

    const fetchCategories = async () => {
        try {
            const res = await getHeaderCategoriesPublic();
            if (Array.isArray(res)) {
                setHeaderCategories(res.filter(c => c.status === 'Published'));
            }
        } catch (err) {
            console.error('Error fetching header categories:', err);
        }
    };

    const fetchProfile = async () => {
        try {
            setLoading(true);
            const response = await getSellerProfile();
            if (response.success) {
                const data = response.data;
                const locationCoords = data.location?.coordinates || [];
                const normalized = {
                    ...data,
                    category: data.category || '',
                    categories: Array.isArray(data.categories) ? data.categories : (data.category ? [data.category] : []),
                    latitude: data.latitude || (locationCoords[1]?.toString() || ''),
                    longitude: data.longitude || (locationCoords[0]?.toString() || ''),
                    searchLocation: data.searchLocation || data.address || '',
                    serviceRadiusKm: (data.serviceRadiusKm || 10).toString(),
                };
                setSellerData(normalized);
                setSavedSellerSnapshot(normalized);
            } else {
                setError(response.message || 'Failed to fetch profile');
            }
        } catch (err: any) {
            setError(err.response?.data?.message || 'Error loading profile');
        } finally {
            setLoading(false);
        }
    };

    const sellerVendorType = (user as any)?.vendorType || (user as any)?.storeType || (isHybrid ? 'HYBRID' : isEcommerceOnly ? 'ECOMMERCE' : 'QUICK_COMMERCE');

    const compatibleHeaderCategories = React.useMemo(() => {
        return filterCategoriesForVendorType(headerCategories, sellerVendorType as any);
    }, [headerCategories, sellerVendorType]);

    useEffect(() => {
        if (!headerCategories.length) return;
        const compatibleNames = new Set(compatibleHeaderCategories.map((c: HeaderCategory) => c.name));
        setSellerData(prev => {
            const nextCategories = prev.categories.filter(name => compatibleNames.has(name));
            if (
                nextCategories.length === prev.categories.length &&
                nextCategories.every((name, idx) => name === prev.categories[idx])
            ) {
                return prev;
            }
            return {
                ...prev,
                categories: nextCategories,
                category: compatibleNames.has(prev.category) ? prev.category : (nextCategories[0] || '')
            };
        });
    }, [compatibleHeaderCategories, headerCategories.length]);

    const toggleAllowedCategory = (categoryName: string) => {
        if (!isEditing) return;
        setSellerData(prev => {
            const exists = prev.categories.includes(categoryName);
            const nextCategories = exists
                ? prev.categories.filter(c => c !== categoryName)
                : [...prev.categories, categoryName];
            return {
                ...prev,
                categories: nextCategories,
                // Keep the primary category only while it is still ticked
                category: nextCategories.includes(prev.category) ? prev.category : nextCategories[0] || '',
            };
        });
    };

    const handleInputChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
        const { name, value } = e.target;
        setSellerData(prev => ({
            ...prev,
            [name]: value
        }));
    };

    // Uploads the picked image and puts its URL in the form; "Save" stores it on the profile.
    const handleImageUpload = async (
        field: 'profile' | 'logo' | 'storeBanner',
        e: React.ChangeEvent<HTMLInputElement>
    ) => {
        const file = e.target.files?.[0];
        e.target.value = ''; // allow picking the same file again
        if (!file) return;
        if (!file.type.startsWith('image/')) {
            showToast('Please select a valid image file', 'error');
            return;
        }
        try {
            setUploadingImage(field);
            const result = await uploadImage(file);
            if (result?.url) {
                setSellerData(prev => ({ ...prev, [field]: result.url }));
                showToast('Image uploaded. Click Save to keep it.', 'success');
            }
        } catch (err: any) {
            console.error('Failed to upload image:', err);
            showToast(err?.message || 'Failed to upload image', 'error');
        } finally {
            setUploadingImage(null);
        }
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        try {
            setSaveLoading(true);
            setError('');

            // Validate location and service radius for Quick Commerce mode
            let radius = parseFloat(sellerData.serviceRadiusKm);
            if (activeChannel === 'ECOMMERCE') {
                if (isNaN(radius)) radius = 10;
            } else {
                if (sellerData.searchLocation && (!sellerData.latitude || !sellerData.longitude)) {
                    setError('Please select a valid location using the map picker');
                    setSaveLoading(false);
                    return;
                }

                if (isNaN(radius) || radius < 0.1 || radius > 300) {
                    setError('Service radius must be between 0.1 and 300 kilometers');
                    setSaveLoading(false);
                    return;
                }
            }

            const updateData = {
                ...sellerData,
                serviceRadiusKm: radius,
            };

            const response = await updateSellerProfile(updateData);
            if (response.success) {
                setIsEditing(false);
                const data = response.data;
                const locationCoords = data.location?.coordinates || [];
                const normalized = {
                    ...data,
                    latitude: data.latitude || (locationCoords[1]?.toString() || ''),
                    longitude: data.longitude || (locationCoords[0]?.toString() || ''),
                    searchLocation: data.searchLocation || data.address || '',
                    serviceRadiusKm: (data.serviceRadiusKm || 10).toString(),
                };
                setSellerData(normalized);
                setSavedSellerSnapshot(normalized);
                if (updateUser) {
                    updateUser({
                        ...user,
                        ...data,
                        id: data._id || user?.id
                    });
                }
                setError('');
                showToast('Settings saved successfully', 'success');
            } else {
                setError(response.message || 'Failed to update profile');
            }
        } catch (err: any) {
            setError(err.response?.data?.message || 'Error updating profile');
        } finally {
            setSaveLoading(false);
        }
    };

    const handleDeleteAccount = async () => {
        if (isDeleting) return;
        setIsDeleting(true);
        try {
            const res = await deleteSellerAccount();
            if (res && res.success) {
                setIsDeleteModalOpen(false);
                clearSellerSession();
                logout();
                showToast(res.message || "Your seller account has been deleted. You have been logged out.", "success");
                navigate('/seller/login', { replace: true });
            } else {
                showToast(res?.message || "Failed to delete account", "error");
            }
        } catch (err: any) {
            const msg = err.response?.data?.message || err.message || "Failed to delete account";
            showToast(msg, "error");
        } finally {
            setIsDeleting(false);
        }
    };

    if (loading && !sellerData.sellerName) {
        return (
            <div className="flex items-center justify-center min-h-screen bg-neutral-50">
                <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-teal-600"></div>
            </div>
        );
    }

    const tabs = [
        {
            id: 'profile',
            label: 'Profile Info',
            icon: (
                <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                </svg>
            )
        },
        {
            id: 'store',
            label: 'Store Details',
            icon: (
                <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
                </svg>
            )
        },
        {
            id: 'branding',
            label: 'Store Branding',
            icon: (
                <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                </svg>
            )
        },
        {
            id: 'bank',
            label: 'Bank & Tax',
            icon: (
                <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" />
                </svg>
            )
        },
        {
            id: 'danger',
            label: 'Danger Zone',
            icon: (
                <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5 text-red-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                </svg>
            )
        },
    ];

    return (
        <div className="min-h-screen bg-gray-50/50">
            {/* Header Section */}
            <div className="bg-white border-b border-gray-200">
                <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
                    <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
                        <div>
                            <div className="flex items-center gap-3 flex-wrap">
                                <h1 className="text-3xl font-bold text-gray-900 tracking-tight">Settings</h1>
                                {isHybrid ? (
                                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-purple-100 text-purple-800 border border-purple-200">
                                        <span>⚡+📦</span> Hybrid ({activeChannel === 'ECOMMERCE' ? 'Ecommerce Mode' : 'Quick Commerce Mode'})
                                    </span>
                                ) : isQuickCommerceOnly ? (
                                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                                        <span>⚡</span> Quick Commerce
                                    </span>
                                ) : isEcommerceOnly ? (
                                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-blue-100 text-blue-800 border border-blue-200">
                                        <span>📦</span> Ecommerce
                                    </span>
                                ) : (
                                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-700 border border-gray-200">
                                        Channel Not Configured
                                    </span>
                                )}
                            </div>
                            <p className="mt-1 text-sm text-gray-500">Manage your store preferences and profile details</p>
                        </div>
                        <motion.button
                            whileHover={{ scale: 1.02 }}
                            whileTap={{ scale: 0.98 }}
                            onClick={() => {
                                if (isEditing) {
                                    if (savedSellerSnapshot) {
                                        setSellerData(savedSellerSnapshot);
                                    }
                                    setError('');
                                    setIsEditing(false);
                                } else {
                                    setIsEditing(true);
                                }
                            }}
                            className={`px-5 py-2.5 rounded-lg font-medium text-sm transition-all duration-200 shadow-sm flex items-center gap-2 ${isEditing
                                ? 'bg-gray-100 text-gray-700 hover:bg-gray-200 border border-gray-200'
                                : 'bg-teal-600 text-white hover:bg-teal-700 hover:shadow-md'
                                }`}
                        >
                            {isEditing ? (
                                <>
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" /></svg>
                                    Cancel Editing
                                </>
                            ) : (
                                <>
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" /></svg>
                                    Edit Profile
                                </>
                            )}
                        </motion.button>
                    </div>
                </div>
            </div>

            <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
                <div className="flex flex-col lg:flex-row gap-8">
                    {/* Sidebar Navigation */}
                    <nav className="w-full lg:w-64 flex-shrink-0 space-y-1">
                        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-2">
                            {tabs.map((tab) => (
                                <button
                                    key={tab.id}
                                    onClick={() => setActiveTab(tab.id)}
                                    className={`w-full flex items-center gap-3 px-4 py-3 text-sm font-medium rounded-lg transition-all duration-200 ${activeTab === tab.id
                                        ? 'bg-teal-50 text-teal-700 shadow-sm ring-1 ring-teal-200'
                                        : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                                        }`}
                                >
                                    <span className={`${activeTab === tab.id ? 'text-teal-600' : 'text-gray-400'}`}>
                                        {tab.icon}
                                    </span>
                                    {tab.label}
                                </button>
                            ))}
                        </div>

                        {/* Status Card */}
                        <div className="mt-6 bg-gradient-to-br from-indigo-500 to-purple-600 rounded-xl p-5 text-white shadow-lg">
                            <div className="flex items-center justify-between mb-4">
                                <span className="text-xs font-semibold uppercase tracking-wider bg-white/20 px-2 py-0.5 rounded">
                                    Account Status
                                </span>
                            </div>
                            <div className="flex items-center gap-3">
                                <div className="w-10 h-10 rounded-full bg-white/20 flex items-center justify-center text-lg font-bold">
                                    {sellerData.sellerName?.charAt(0).toUpperCase()}
                                </div>
                                <div>
                                    <p className="font-medium">{sellerData.sellerName}</p>
                                    <p className="text-xs text-indigo-100 uppercase">{sellerData.status || 'Active'}</p>
                                </div>
                            </div>
                        </div>
                    </nav>

                    {/* Main Content Area */}
                    <div className="flex-1">
                        {error && (
                            <motion.div
                                initial={{ opacity: 0, y: -10 }}
                                animate={{ opacity: 1, y: 0 }}
                                className="mb-6 p-4 bg-red-50 border border-red-200 text-red-600 rounded-xl flex justify-between items-center shadow-sm"
                            >
                                <span className="flex items-center gap-2">
                                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                                    {error}
                                </span>
                                <button onClick={() => setError(null)} className="text-red-800 hover:bg-red-100 p-1 rounded transition-colors">&times;</button>
                            </motion.div>
                        )}

                        <form onSubmit={handleSubmit}>
                            <AnimatePresence mode="wait">
                                <motion.div
                                    key={activeTab}
                                    initial={{ opacity: 0, x: 20 }}
                                    animate={{ opacity: 1, x: 0 }}
                                    exit={{ opacity: 0, x: -20 }}
                                    transition={{ duration: 0.2 }}
                                    className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden"
                                >
                                    <div className="p-6 md:p-8">
                                        {activeTab === 'profile' && (
                                            <div className="space-y-8">
                                                <div className="flex flex-col sm:flex-row items-center gap-6 pb-8 border-b border-gray-100">
                                                    <div className="relative group">
                                                        <div className="absolute inset-0 bg-gradient-to-tr from-teal-500 to-emerald-500 rounded-full blur opacity-25 group-hover:opacity-40 transition-opacity"></div>
                                                        <img
                                                            src={sellerData.profile || 'https://placehold.co/150'}
                                                            alt="Profile"
                                                            className="relative w-32 h-32 rounded-full object-cover border-4 border-white shadow-md bg-white"
                                                        />
                                                        {isEditing && (
                                                            <label className={`absolute inset-0 flex items-center justify-center bg-black/50 rounded-full cursor-pointer transition-all duration-200 backdrop-blur-sm z-10 ${uploadingImage === 'profile' ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
                                                                <input type="file" accept="image/*" className="hidden" disabled={uploadingImage !== null} onChange={(e) => handleImageUpload('profile', e)} />
                                                                <span className="text-white text-xs font-bold uppercase tracking-wider flex flex-col items-center gap-1">
                                                                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
                                                                    {uploadingImage === 'profile' ? 'Uploading...' : 'Change'}
                                                                </span>
                                                            </label>
                                                        )}
                                                    </div>
                                                    <div className="text-center sm:text-left">
                                                        <h3 className="text-2xl font-bold text-gray-900">{sellerData.sellerName || 'Seller Name'}</h3>
                                                        <p className="text-gray-500 font-medium">{sellerData.email}</p>
                                                        <p className="text-xs text-gray-400 mt-1">Member since {new Date().getFullYear()}</p>
                                                    </div>
                                                </div>

                                                <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                                                    <InputGroup label="Full Name" name="sellerName" value={sellerData.sellerName} onChange={handleInputChange} disabled={!isEditing} autoComplete="name" />
                                                    <InputGroup label="Email Address (Verified)" name="email" value={sellerData.email} onChange={handleInputChange} disabled={true} type="email" autoComplete="email" />
                                                    <InputGroup label="Mobile Number (OTP Login)" name="mobile" value={sellerData.mobile} onChange={handleInputChange} disabled={true} type="tel" autoComplete="tel" />

                                                    <div className="space-y-1.5">
                                                        <label className="text-sm font-semibold text-gray-700 ml-1">Authentication</label>
                                                        <div className="px-4 py-2.5 rounded-lg border border-teal-200 bg-teal-50/70 text-teal-800 text-sm font-medium">
                                                            Mobile OTP Login Active (contact Admin to change registered email/mobile)
                                                        </div>
                                                    </div>
                                                </div>
                                            </div>
                                        )}

                                        {activeTab === 'store' && (
                                            <div className="space-y-8">
                                                <div className="flex flex-col sm:flex-row items-center gap-6 pb-8 border-b border-gray-100">
                                                    <div className="relative group flex-shrink-0">
                                                        <div className="w-24 h-24 rounded-xl bg-gray-50 border border-gray-200 flex items-center justify-center overflow-hidden">
                                                            <img
                                                                src={sellerData.logo || 'https://placehold.co/100'}
                                                                alt="Store Logo"
                                                                className="w-full h-full object-contain"
                                                            />
                                                        </div>
                                                        {isEditing && (
                                                            <label className={`absolute inset-0 flex items-center justify-center bg-black/50 rounded-xl cursor-pointer transition-all duration-200 backdrop-blur-sm ${uploadingImage === 'logo' ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
                                                                <input type="file" accept="image/*" className="hidden" disabled={uploadingImage !== null} onChange={(e) => handleImageUpload('logo', e)} />
                                                                <span className="text-white text-xs font-bold">{uploadingImage === 'logo' ? 'UPLOADING...' : 'UPLOAD'}</span>
                                                            </label>
                                                        )}
                                                    </div>
                                                    <div>
                                                        <h3 className="text-xl font-bold text-gray-900">{sellerData.storeName || 'Store Name'}</h3>
                                                        <div className="flex items-center gap-2 mt-1">
                                                            <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-teal-100 text-teal-700 uppercase tracking-wide">
                                                                {sellerData.category || 'Category'}
                                                            </span>
                                                        </div>
                                                    </div>
                                                </div>

                                                <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                                                    <InputGroup label="Store Name" name="storeName" value={sellerData.storeName} onChange={handleInputChange} disabled={!isEditing} />

                                                    <div className="space-y-1.5">
                                                        <label className="text-sm font-semibold text-gray-700 ml-1">Primary Store Category</label>
                                                        <div className="relative">
                                                            <select
                                                                name="category"
                                                                value={sellerData.category}
                                                                onChange={handleInputChange}
                                                                disabled={!isEditing}
                                                                className="w-full px-4 py-2.5 rounded-lg border border-gray-300 focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 outline-none disabled:bg-gray-50/50 disabled:text-gray-500 transition-all appearance-none bg-white"
                                                            >
                                                                <option value="">Select Primary Category</option>
                                                                {compatibleHeaderCategories.map((cat: HeaderCategory) => (
                                                                    <option key={cat._id} value={cat.name}>{cat.name}</option>
                                                                ))}
                                                            </select>
                                                            <div className="absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none text-gray-400">
                                                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7" /></svg>
                                                            </div>
                                                        </div>
                                                    </div>

                                                    <div className="md:col-span-2 space-y-2">
                                                        <label className="text-sm font-semibold text-gray-700 ml-1">Allowed Selling Categories</label>
                                                        <p className="text-xs text-gray-500 ml-1">Categories your store is authorized to list products in when adding new items:</p>
                                                        <div className="flex flex-wrap gap-2 pt-1">
                                                            {compatibleHeaderCategories.map((cat: HeaderCategory) => {
                                                                const isSelected = sellerData.categories.includes(cat.name);
                                                                return (
                                                                    <button
                                                                        type="button"
                                                                        key={cat._id}
                                                                        disabled={!isEditing}
                                                                        onClick={() => toggleAllowedCategory(cat.name)}
                                                                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all border ${isSelected
                                                                            ? 'bg-teal-600 text-white border-teal-600 shadow-sm'
                                                                            : 'bg-gray-50 text-gray-700 border-gray-200 hover:border-teal-300'
                                                                            } ${!isEditing ? 'cursor-default opacity-85' : 'cursor-pointer'}`}
                                                                    >
                                                                        {isSelected ? '✓ ' : '+ '}{cat.name}
                                                                    </button>
                                                                );
                                                            })}
                                                        </div>
                                                    </div>

                                                    {activeChannel === 'ECOMMERCE' ? (
                                                        <>
                                                            <div className="md:col-span-2 space-y-1.5">
                                                                <label className="text-sm font-semibold text-gray-700 ml-1">
                                                                    Store / Registered Business Address <span className="text-red-500">*</span>
                                                                </label>
                                                                <textarea
                                                                    name="address"
                                                                    value={sellerData.address || ''}
                                                                    onChange={handleInputChange}
                                                                    disabled={!isEditing}
                                                                    rows={3}
                                                                    placeholder="Enter complete store / warehouse pickup address..."
                                                                    className="w-full px-4 py-2.5 rounded-lg border border-gray-300 focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 outline-none disabled:bg-gray-50/50 disabled:text-gray-500 transition-all resize-none"
                                                                    required
                                                                />
                                                            </div>

                                                            <InputGroup label="City" name="city" value={sellerData.city} onChange={handleInputChange} disabled={!isEditing} />

                                                            <div className="md:col-span-2 p-4 bg-blue-50 border border-blue-200 rounded-xl">
                                                                <div className="flex items-center gap-2 text-blue-900 font-bold text-sm mb-1">
                                                                    <span>📦</span>
                                                                    <span>Pan-India Courier Fulfillment Mode</span>
                                                                </div>
                                                                <p className="text-xs text-blue-800 leading-relaxed">
                                                                    This store operates on courier shipping. Parcels are collected from your registered business location by courier partners (e.g. Shiprocket) and dispatched nationwide. Hyperlocal delivery radius and GPS map pin do not apply.
                                                                </p>
                                                            </div>
                                                        </>
                                                    ) : (
                                                        <>
                                                            <div className="md:col-span-2 space-y-1.5">
                                                                <div className="flex flex-wrap items-center justify-between gap-2">
                                                                    <label className="text-sm font-semibold text-gray-700 ml-1">
                                                                        Store Location <span className="text-red-500">*</span>
                                                                    </label>
                                                                    {isEditing && (
                                                                        <button
                                                                            type="button"
                                                                            onClick={handleUseCurrentLocation}
                                                                            disabled={locating}
                                                                            title="Use only while you are at your store — this sets your pickup pin"
                                                                            className="inline-flex items-center gap-1.5 rounded-lg border border-teal-200 bg-teal-50 px-3 py-1.5 text-xs font-semibold text-teal-700 transition-colors hover:bg-teal-100 disabled:cursor-wait disabled:opacity-60"
                                                                        >
                                                                            <span aria-hidden="true">📍</span>
                                                                            {locating ? 'Finding Address...' : 'Use Current Location'}
                                                                        </button>
                                                                    )}
                                                                </div>
                                                                {isEditing && (
                                                                    <p className="text-[11px] text-amber-700 ml-1">
                                                                        Use current location only while you are standing at your store — delivery partners are sent to this pin for pickup.
                                                                    </p>
                                                                )}
                                                                {isEditing ? (
                                                                    <>
                                                                        <GoogleMapsAutocomplete
                                                                            value={sellerData.searchLocation || sellerData.address || ''}
                                                                            onChange={(address, lat, lng, _placeName, components) => {
                                                                                if (!hasValidStoreCoordinates(lat, lng) || (lat === 0 && lng === 0)) {
                                                                                    setSellerData(prev => ({
                                                                                        ...prev,
                                                                                        searchLocation: address,
                                                                                        address: '',
                                                                                        latitude: '',
                                                                                        longitude: '',
                                                                                    }));
                                                                                    return;
                                                                                }
                                                                                const fields = buildSellerLocationFields(
                                                                                    components?.formattedAddress || address,
                                                                                    lat,
                                                                                    lng,
                                                                                    components
                                                                                );
                                                                                setSellerData(prev => ({
                                                                                    ...prev,
                                                                                    ...fields,
                                                                                    city: fields.city || prev.city,
                                                                                }));
                                                                            }}
                                                                            placeholder="Search and select your store location..."
                                                                            disabled={!isEditing}
                                                                            required
                                                                        />
                                                                        {hasValidStoreCoordinates(sellerData.latitude, sellerData.longitude) ? (
                                                                        <div className="mt-4 animate-fadeIn">
                                                                            <p className="text-sm font-medium text-neutral-700 mb-2">
                                                                                Exact Location <span className="text-teal-600 text-xs font-normal">(Move the map to place the pin on your store's entrance)</span>
                                                                            </p>
                                                                            <LocationPickerMap
                                                                                initialLat={parseFloat(sellerData.latitude)}
                                                                                initialLng={parseFloat(sellerData.longitude)}
                                                                                onLocationSelect={(lat, lng) => {
                                                                                    if (
                                                                                        Math.abs(Number(sellerData.latitude) - lat) < 0.000001
                                                                                        && Math.abs(Number(sellerData.longitude) - lng) < 0.000001
                                                                                    ) return;
                                                                                    setSellerData(prev => ({
                                                                                        ...prev,
                                                                                        latitude: lat.toString(),
                                                                                        longitude: lng.toString(),
                                                                                        address: '',
                                                                                        searchLocation: '',
                                                                                    }));
                                                                                    void reverseGeocodeStoreCoordinates(lat, lng)
                                                                                        .then((resolved) => {
                                                                                            const fields = buildSellerLocationFields(
                                                                                                resolved.formattedAddress,
                                                                                                lat,
                                                                                                lng,
                                                                                                resolved
                                                                                            );
                                                                                            setSellerData(prev => ({
                                                                                                ...prev,
                                                                                                ...fields,
                                                                                                city: fields.city || prev.city,
                                                                                            }));
                                                                                            setError(null);
                                                                                        })
                                                                                        .catch((mapError: any) => {
                                                                                            setError(mapError?.message || 'Unable to determine the address. Please move the pin or try again.');
                                                                                        });
                                                                                }}
                                                                            />
                                                                            <p className="mt-1 text-xs text-neutral-500 text-center">
                                                                                Move the map to place the pin on your store's exact entrance. The address updates automatically.
                                                                            </p>
                                                                        </div>
                                                                        ) : (
                                                                            <p className="mt-2 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs text-neutral-600">
                                                                                Search and select your store address to place the map pin.
                                                                            </p>
                                                                        )}
                                                                    </>
                                                                ) : (
                                                                    <textarea
                                                                        name="address"
                                                                        value={sellerData.address || sellerData.searchLocation || ''}
                                                                        disabled={true}
                                                                        rows={3}
                                                                        className="w-full px-4 py-2.5 rounded-lg border border-gray-300 bg-gray-50/50 text-gray-500 resize-none"
                                                                    />
                                                                )}
                                                            </div>

                                                            <InputGroup label="City" name="city" value={sellerData.city} onChange={handleInputChange} disabled={!isEditing} />

                                                            <div className="space-y-1.5">
                                                                <label className="text-sm font-semibold text-gray-700 ml-1">
                                                                    Service Radius (KM) <span className="text-red-500">*</span>
                                                                </label>
                                                                <select
                                                                    name="serviceRadiusKm"
                                                                    value={sellerData.serviceRadiusKm}
                                                                    onChange={handleInputChange}
                                                                    disabled={!isEditing}
                                                                    className="w-full px-4 py-2.5 rounded-lg border border-gray-300 focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 outline-none disabled:bg-gray-50/50 disabled:text-gray-500 transition-all appearance-none bg-white"
                                                                >
                                                                    <option value="1">1 km</option>
                                                                    <option value="2">2 km</option>
                                                                    <option value="5">5 km</option>
                                                                    <option value="10">10 km</option>
                                                                    <option value="20">20 km</option>
                                                                    <option value="50">50 km</option>
                                                                    <option value="100">100 km</option>
                                                                    <option value="150">150 km</option>
                                                                    <option value="200">200 km</option>
                                                                    <option value="250">250 km</option>
                                                                    <option value="300">300 km</option>
                                                                    {![1, 2, 5, 10, 20, 50, 100, 150, 200, 250, 300].includes(Number(sellerData.serviceRadiusKm)) && sellerData.serviceRadiusKm && (
                                                                        <option value={sellerData.serviceRadiusKm}>{sellerData.serviceRadiusKm} km</option>
                                                                    )}
                                                                </select>
                                                                {isEditing && (
                                                                    <p className="mt-1 text-xs text-gray-500">
                                                                        Products will be shown to users within this radius from your store location
                                                                    </p>
                                                                )}
                                                            </div>
                                                        </>
                                                    )}

                                                </div>
                                            </div>
                                        )}

                                        {activeTab === 'branding' && (
                                            <div className="space-y-8">
                                                <div className="space-y-3">
                                                    <label className="text-sm font-semibold text-gray-700 ml-1">Store Banner</label>
                                                    <div className="relative group rounded-xl overflow-hidden bg-gray-100 border-2 border-dashed border-gray-300 aspect-[21/9] transition-all hover:border-teal-300">
                                                        <img
                                                            src={sellerData.storeBanner || 'https://placehold.co/1200x400?text=Store+Banner'}
                                                            alt="Store Banner"
                                                            className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-105"
                                                        />
                                                        {isEditing && (
                                                            <label className={`absolute inset-0 flex items-center justify-center bg-black/40 cursor-pointer transition-all duration-300 backdrop-blur-sm ${uploadingImage === 'storeBanner' ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
                                                                <input type="file" accept="image/*" className="hidden" disabled={uploadingImage !== null} onChange={(e) => handleImageUpload('storeBanner', e)} />
                                                                <div className="bg-white/20 p-4 rounded-full border border-white/30 backdrop-blur-md">
                                                                    {uploadingImage === 'storeBanner'
                                                                        ? <span className="text-white text-xs font-bold">UPLOADING...</span>
                                                                        : <svg className="w-8 h-8 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" /></svg>}
                                                                </div>
                                                            </label>
                                                        )}
                                                    </div>
                                                    <p className="text-xs text-gray-500 ml-1">Recommended size: 1200x400px. Supports JPG, PNG.</p>
                                                </div>

                                                <div className="space-y-3">
                                                    <div className="flex justify-between items-end">
                                                        <label className="text-sm font-semibold text-gray-700 ml-1">Store Description</label>
                                                        <span className="text-xs text-gray-400">Displayed on your store page</span>
                                                    </div>
                                                    <textarea
                                                        name="storeDescription"
                                                        value={sellerData.storeDescription || ''}
                                                        onChange={handleInputChange}
                                                        disabled={!isEditing}
                                                        rows={6}
                                                        placeholder="Tell customers about your store, specialty, and heritage..."
                                                        className="w-full px-4 py-3 rounded-lg border border-gray-300 focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 outline-none disabled:bg-gray-50/50 disabled:text-gray-500 transition-all resize-none leading-relaxed"
                                                    />
                                                </div>
                                            </div>
                                        )}

                                        {activeTab === 'bank' && (
                                            <div className="space-y-10">
                                                <section>
                                                    <div className="flex items-center gap-3 mb-6">
                                                        <div className="p-2 bg-indigo-50 text-indigo-600 rounded-lg">
                                                            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 14v3m4-3v3m4-3v3M3 21h18M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" /></svg>
                                                        </div>
                                                        <h4 className="text-lg font-bold text-gray-900">Bank Details</h4>
                                                    </div>
                                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-8 bg-gray-50/50 p-6 rounded-xl border border-gray-100">
                                                        <InputGroup label="Account Holder Name" name="accountName" value={sellerData.accountName} onChange={handleInputChange} disabled={!isEditing} />
                                                        <InputGroup label="Bank Name" name="bankName" value={sellerData.bankName} onChange={handleInputChange} disabled={!isEditing} />
                                                        <InputGroup label="Account Number" name="accountNumber" value={sellerData.accountNumber} onChange={handleInputChange} disabled={!isEditing} />
                                                        <InputGroup label="IFSC Code" name="ifsc" value={sellerData.ifsc} onChange={handleInputChange} disabled={!isEditing} />
                                                    </div>
                                                </section>

                                                <section>
                                                    <div className="flex items-center gap-3 mb-6">
                                                        <div className="p-2 bg-emerald-50 text-emerald-600 rounded-lg">
                                                            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z" /></svg>
                                                        </div>
                                                        <h4 className="text-lg font-bold text-gray-900">UPI Details</h4>
                                                    </div>
                                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-8 bg-gray-50/50 p-6 rounded-xl border border-gray-100">
                                                        <div>
                                                            <InputGroup label="UPI ID" name="upiId" value={sellerData.upiId || ''} onChange={handleInputChange} disabled={!isEditing} placeholder="username@bank" />
                                                            <p className="text-xs text-gray-500 mt-1 ml-1">Example: username@bank</p>
                                                        </div>
                                                    </div>
                                                </section>

                                                <section>
                                                    <div className="flex items-center gap-3 mb-6">
                                                        <div className="p-2 bg-blue-50 text-blue-600 rounded-lg">
                                                            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                                                        </div>
                                                        <h4 className="text-lg font-bold text-gray-900">Tax Information</h4>
                                                    </div>
                                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-8 bg-gray-50/50 p-6 rounded-xl border border-gray-100">
                                                        <InputGroup label="PAN Card Number" name="panCard" value={sellerData.panCard} onChange={handleInputChange} disabled={!isEditing} />
                                                        <InputGroup label="Tax Number (GST)" name="taxNumber" value={sellerData.taxNumber} onChange={handleInputChange} disabled={!isEditing} />
                                                    </div>
                                                </section>
                                            </div>
                                        )}

                                        {activeTab === 'danger' && (
                                            <div className="space-y-6">
                                                <div className="flex items-center gap-3 mb-6">
                                                    <div className="p-2 bg-red-50 text-red-600 rounded-lg">
                                                        <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                                        </svg>
                                                    </div>
                                                    <div>
                                                        <h4 className="text-lg font-bold text-gray-900">Danger Zone</h4>
                                                        <p className="text-xs text-gray-500">Irreversible actions for your store</p>
                                                    </div>
                                                </div>

                                                <div className="p-6 bg-red-50/50 rounded-xl border border-red-200">
                                                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                                                        <div>
                                                            <h5 className="text-sm font-bold text-red-900">Delete Seller Store Account</h5>
                                                            <p className="text-xs text-red-700/80 mt-1 max-w-xl leading-relaxed">
                                                                Permanently delete your vendor store account. All your catalog listings will be unpublished. You cannot recover your store once deleted.
                                                            </p>
                                                        </div>
                                                        <button
                                                            type="button"
                                                            onClick={() => setIsDeleteModalOpen(true)}
                                                            className="px-5 py-2.5 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm font-bold transition-all shadow-sm flex items-center justify-center gap-2 cursor-pointer flex-shrink-0"
                                                        >
                                                            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                                            </svg>
                                                            Delete Account
                                                        </button>
                                                    </div>
                                                </div>
                                            </div>
                                        )}
                                    </div>

                                    {isEditing && (
                                        <motion.div
                                            initial={{ opacity: 0, y: 10 }}
                                            animate={{ opacity: 1, y: 0 }}
                                            className="px-8 py-5 bg-gray-50 border-t border-gray-200 flex justify-end gap-4"
                                        >
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    if (savedSellerSnapshot) {
                                                        setSellerData(savedSellerSnapshot);
                                                    }
                                                    setError('');
                                                    setIsEditing(false);
                                                }}
                                                className="px-5 py-2.5 rounded-lg text-sm font-medium text-gray-600 hover:bg-white hover:shadow-sm border border-transparent hover:border-gray-200 transition-all"
                                            >
                                                Cancel
                                            </button>
                                            <button
                                                type="submit"
                                                disabled={saveLoading || uploadingImage !== null}
                                                className={`px-6 py-2.5 rounded-lg text-sm font-bold text-white bg-gradient-to-r from-teal-600 to-teal-500 hover:from-teal-700 hover:to-teal-600 shadow-md hover:shadow-lg transition-all transform hover:-translate-y-0.5 ${saveLoading ? 'opacity-70 cursor-not-allowed' : ''}`}
                                            >
                                                {saveLoading ? (
                                                    <span className="flex items-center gap-2">
                                                        <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
                                                        Saving...
                                                    </span>
                                                ) : 'Save Changes'}
                                            </button>
                                        </motion.div>
                                    )}
                                </motion.div>
                            </AnimatePresence>
                        </form>
                    </div>
                </div>
            </div>

            {/* Confirmation Modal for Delete Account */}
            <ConfirmationModal
                isOpen={isDeleteModalOpen}
                title="Delete your seller account?"
                message="This action will permanently delete your seller store and unpublish your products. You will be logged out immediately. This action cannot be undone."
                confirmText="Delete Account"
                cancelText="Cancel"
                variant="danger"
                isLoading={isDeleting}
                onConfirm={handleDeleteAccount}
                onCancel={() => !isDeleting && setIsDeleteModalOpen(false)}
            />
        </div>
    );
};

const InputGroup = ({ label, name, value, onChange, disabled, type = "text", placeholder = "", autoComplete }: any) => (

    <div className="space-y-1.5">
        <label className="text-sm font-semibold text-gray-700 ml-1">{label}</label>
        <input
            type={type}
            name={name}
            value={value || ''}
            onChange={onChange}
            disabled={disabled}
            placeholder={placeholder}
            autoComplete={autoComplete}
            className={`w-full px-4 py-2.5 rounded-lg border border-gray-300 focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 outline-none transition-all ${disabled ? 'bg-gray-50/50 text-gray-500 cursor-default' : 'bg-white'

                }`}
        />
    </div>
);

export default SellerAccountSettings;
