import { useState, useEffect } from 'react';
import { useToast } from '../../../context/ToastContext';
import {
    getCategories,
    getSubCategories,
    updateSubCategory,
    type Category,
} from '../../../services/api/admin/adminProductService';

interface SubcategoryItem {
    id: string;
    name: string;
    order: number;
}

export default function AdminSubcategoryOrder() {
    const { showToast } = useToast();
    const [categories, setCategories] = useState<Category[]>([]);
    const [selectedCategory, setSelectedCategory] = useState('');
    const [subcategories, setSubcategories] = useState<SubcategoryItem[]>([]);
    const [draggedItem, setDraggedItem] = useState<number | null>(null);
    const [originalOrder, setOriginalOrder] = useState<SubcategoryItem[]>([]);
    const [loading, setLoading] = useState(false);
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        getCategories()
            .then((res) => {
                if (res.success && Array.isArray(res.data)) {
                    setCategories(res.data);
                }
            })
            .catch(() => {
                showToast('Failed to load categories', 'error');
            });
    }, []);

    const handleCategoryChange = async (categoryId: string) => {
        setSelectedCategory(categoryId);
        if (!categoryId) {
            setSubcategories([]);
            setOriginalOrder([]);
            return;
        }
        setLoading(true);
        try {
            const res = await getSubCategories({ category: categoryId, limit: 500 } as any);
            if (res.success && Array.isArray(res.data)) {
                const mapped: SubcategoryItem[] = res.data
                    .map((sub: any, idx: number) => ({
                        id: sub._id,
                        name: sub.name,
                        order: typeof sub.order === 'number' ? sub.order : idx + 1,
                    }))
                    .sort((a, b) => a.order - b.order);
                setSubcategories(mapped);
                setOriginalOrder(mapped);
            } else {
                setSubcategories([]);
                setOriginalOrder([]);
            }
        } catch {
            showToast('Failed to load subcategories', 'error');
            setSubcategories([]);
            setOriginalOrder([]);
        } finally {
            setLoading(false);
        }
    };

    const handleDragStart = (e: React.DragEvent, index: number) => {
        setDraggedItem(index);
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/html', e.currentTarget.outerHTML);
    };

    const handleDragOver = (e: React.DragEvent) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        e.currentTarget.classList.add('border-teal-500', 'border-2');
    };

    const handleDragLeave = (e: React.DragEvent) => {
        e.currentTarget.classList.remove('border-teal-500', 'border-2');
    };

    const handleDrop = (e: React.DragEvent, dropIndex: number) => {
        e.preventDefault();
        if (draggedItem === null) return;

        const newSubcategories = [...subcategories];
        const draggedSubcategory = newSubcategories[draggedItem];

        newSubcategories.splice(draggedItem, 1);
        newSubcategories.splice(dropIndex, 0, draggedSubcategory);

        const reorderedSubcategories = newSubcategories.map((subcategory, index) => ({
            ...subcategory,
            order: index + 1,
        }));

        setSubcategories(reorderedSubcategories);
        setDraggedItem(null);
    };

    const handleDragEnd = () => {
        setDraggedItem(null);
    };

    const handleUpdateOrder = async () => {
        if (!selectedCategory) {
            showToast('Please select a category', 'error');
            return;
        }

        if (subcategories.length === 0) {
            showToast('No subcategories to update', 'error');
            return;
        }

        setSaving(true);
        try {
            await Promise.all(
                subcategories.map((sub) =>
                    updateSubCategory(sub.id, { order: sub.order } as any)
                )
            );
            showToast('Subcategory order updated successfully!', 'success');
            setOriginalOrder([...subcategories]);
        } catch (err: any) {
            showToast(err?.response?.data?.message || 'Failed to update subcategory order', 'error');
        } finally {
            setSaving(false);
        }
    };

    const handleResetOrder = () => {
        if (originalOrder.length > 0) {
            setSubcategories([...originalOrder]);
            showToast('Order reset to original', 'info');
        }
    };

    return (
        <div className="flex flex-col h-full bg-gray-50">
            {/* Page Content */}
            <div className="flex-1 p-6">
                <div className="max-w-4xl mx-auto">
                    {/* Main Panel */}
                    <div className="bg-white rounded-lg shadow-sm border border-neutral-200">
                        {/* Header */}
                        <div className="bg-teal-600 text-white px-6 py-4 rounded-t-lg">
                            <h2 className="text-lg font-semibold">Update Subcategory Order</h2>
                        </div>

                        {/* Form Content */}
                        <div className="p-6">
                            {/* Category Selection */}
                            <div className="mb-6">
                                <label className="block text-sm font-bold text-neutral-800 mb-2">
                                    Select category
                                </label>
                                <select
                                    value={selectedCategory}
                                    onChange={(e) => handleCategoryChange(e.target.value)}
                                    className="w-full px-3 py-2 border border-neutral-300 rounded focus:ring-2 focus:ring-teal-500 focus:border-teal-500 outline-none"
                                >
                                    <option value="">Select category</option>
                                    {categories.map((category) => (
                                        <option key={category._id} value={category._id}>
                                            {category.name}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            {/* Subcategory List */}
                            {loading ? (
                                <div className="mb-6 text-center py-8 text-neutral-500">
                                    Loading subcategories...
                                </div>
                            ) : subcategories.length > 0 ? (
                                <div className="mb-6">
                                    <div className="space-y-3">
                                        {subcategories.map((subcategory, index) => (
                                            <div
                                                key={subcategory.id}
                                                draggable
                                                onDragStart={(e) => handleDragStart(e, index)}
                                                onDragOver={handleDragOver}
                                                onDragLeave={handleDragLeave}
                                                onDrop={(e) => {
                                                    handleDragLeave(e);
                                                    handleDrop(e, index);
                                                }}
                                                onDragEnd={handleDragEnd}
                                                className={`flex items-center justify-between p-4 bg-gray-100 rounded-lg cursor-move transition-all border-2 border-transparent ${
                                                    draggedItem === index ? 'opacity-50' : 'hover:bg-gray-200'
                                                }`}
                                            >
                                                <span className="text-sm font-medium text-neutral-800 flex-1">
                                                    {subcategory.name}
                                                </span>
                                                <div className="flex items-center gap-2">
                                                    <span className="text-xs text-neutral-500">#{subcategory.order}</span>
                                                    <svg
                                                        width="20"
                                                        height="20"
                                                        viewBox="0 0 24 24"
                                                        fill="none"
                                                        stroke="currentColor"
                                                        strokeWidth="2"
                                                        strokeLinecap="round"
                                                        strokeLinejoin="round"
                                                        className="text-neutral-400"
                                                    >
                                                        <line x1="3" y1="12" x2="21" y2="12"></line>
                                                        <line x1="3" y1="6" x2="21" y2="6"></line>
                                                        <line x1="3" y1="18" x2="21" y2="18"></line>
                                                    </svg>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            ) : selectedCategory ? (
                                <div className="mb-6 text-center py-8 text-neutral-400">
                                    No subcategories found for this category.
                                </div>
                            ) : null}

                            {/* Action Buttons */}
                            <div className="bg-teal-50 px-4 py-3 rounded-lg flex gap-3">
                                <button
                                    onClick={handleUpdateOrder}
                                    disabled={saving}
                                    className="flex-1 bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white px-4 py-2 rounded font-medium transition-colors"
                                >
                                    {saving ? 'Updating...' : 'Update Subcategory Order'}
                                </button>
                                <button
                                    onClick={handleResetOrder}
                                    disabled={saving}
                                    className="flex-1 bg-white border-2 border-red-500 text-red-500 hover:bg-red-50 disabled:opacity-50 px-4 py-2 rounded font-medium transition-colors"
                                >
                                    Reset Order
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            {/* Footer */}
            <footer className="text-center py-4 text-sm text-neutral-600 border-t border-neutral-200 bg-white">
                Copyright © 2025. Developed By{' '}
                <a href="#" className="text-blue-600 hover:underline">Olovely Total Suvidha</a>
            </footer>
        </div>
    );
}


