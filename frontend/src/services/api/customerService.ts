import api from './config';

export interface CustomerProfile {
  id: string;
  name: string;
  phone: string;
  email: string;
  dateOfBirth?: string;
  registrationDate: string;
  status: string;
  refCode: string;
  walletAmount: number;
  totalOrders: number;
  totalSpent: number;
  preferredLanguage?: string;
  profileCompleted?: boolean;
  hasAddress?: boolean;
}

export interface GetProfileResponse {
  success: boolean;
  message: string;
  data: CustomerProfile;
}

export interface UpdateProfileData {
  name?: string;
  email?: string;
  dateOfBirth?: string;
}

export interface UpdateProfileResponse {
  success: boolean;
  message: string;
  data: CustomerProfile;
}

export interface UpdateLanguageResponse {
  success: boolean;
  message: string;
  data: {
    preferredLanguage: string;
  };
}

/**
 * Get customer profile
 */
export const getProfile = async (options?: { signal?: AbortSignal; token?: string }): Promise<GetProfileResponse> => {
  const response = await api.get<GetProfileResponse>('/customer/profile', {
    signal: options?.signal,
    // An explicit customer token is never replaced by another panel's token (see interceptor step 1).
    ...(options?.token ? { headers: { Authorization: `Bearer ${options.token}` } } : {}),
  });
  return response.data;
};

/**
 * Update customer profile
 */
export const updateProfile = async (data: UpdateProfileData): Promise<UpdateProfileResponse> => {
  const response = await api.put<UpdateProfileResponse>('/customer/profile', data);
  return response.data;
};

/**
 * Update customer preferred language in MongoDB
 */
export const updateCustomerLanguage = async (language: string): Promise<UpdateLanguageResponse> => {
  const response = await api.put<UpdateLanguageResponse>('/customer/language', { language });
  return response.data;
};

export interface SupportContactData {
  name: string;
  email: string;
  subject: string;
  message: string;
}

export interface SupportContactResponse {
  success: boolean;
  message: string;
  data?: {
    requestId: string;
  };
}

/**
 * Submit customer support contact message
 */
export const submitCustomerSupport = async (data: SupportContactData): Promise<SupportContactResponse> => {
  const response = await api.post<SupportContactResponse>('/customer/support/contact', data);
  return response.data;
};

/**
 * Self-service account deletion for authenticated customer
 */
export const deleteCustomerAccount = async (): Promise<{ success: boolean; message: string }> => {
  const response = await api.delete<{ success: boolean; message: string }>('/customer/account');
  return response.data;
};


