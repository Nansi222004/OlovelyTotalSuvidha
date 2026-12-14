import api from './config';
import { registerHeaderCategoryThemes } from '../../utils/themes';

export interface HeaderCategory {
    _id: string; // MongoDB ID
    id?: string; // For backward compatibility if needed
    name: string;
    iconLibrary: string; // 'IonIcons' | 'MaterialIcons' | 'FontAwesome' | 'Feather'
    iconName: string;
    slug: string; // Stable id (tab id, promo strip / home section links)
    theme?: string; // Theme color key; absent on legacy records, whose slug is the theme key
    relatedCategory?: string;
    status: 'Published' | 'Unpublished';
    order?: number;
    commerceChannels?: ('QUICK_COMMERCE' | 'ECOMMERCE')[];
}

export const getHeaderCategoriesPublic = async (skipLoader = false): Promise<HeaderCategory[]> => {
    const response = await api.get<HeaderCategory[]>('/header-categories', {
        skipLoader
    } as any);
    if (Array.isArray(response.data)) registerHeaderCategoryThemes(response.data);
    return response.data;
};

export const getHeaderCategoriesAdmin = async (): Promise<HeaderCategory[]> => {
    const response = await api.get<HeaderCategory[]>('/header-categories/admin');
    if (Array.isArray(response.data)) registerHeaderCategoryThemes(response.data);
    return response.data;
};

export const createHeaderCategory = async (data: Partial<HeaderCategory>): Promise<HeaderCategory> => {
    const response = await api.post<HeaderCategory>('/header-categories', data);
    return response.data;
};

export const updateHeaderCategory = async (id: string, data: Partial<HeaderCategory>): Promise<HeaderCategory> => {
    const response = await api.put<HeaderCategory>(`/header-categories/${id}`, data);
    return response.data;
};

export const deleteHeaderCategory = async (id: string): Promise<{ message: string }> => {
    const response = await api.delete<{ message: string }>(`/header-categories/${id}`);
    return response.data;
};
