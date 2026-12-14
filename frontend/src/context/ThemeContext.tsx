import { createContext, useContext, useState, useSyncExternalStore, ReactNode } from 'react';
import { getTheme, getThemeRegistryVersion, subscribeThemeRegistry, Theme } from '../utils/themes';

interface ThemeContextType {
    activeCategory: string;
    setActiveCategory: (category: string) => void;
    currentTheme: Theme;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

export function ThemeProvider({ children }: { children: ReactNode }) {
    const [activeCategory, setActiveCategory] = useState('all');

    // Re-render once header categories load, so a slug restored before the fetch gets its color.
    useSyncExternalStore(subscribeThemeRegistry, getThemeRegistryVersion);
    const currentTheme = getTheme(activeCategory);

    return (
        <ThemeContext.Provider value={{ activeCategory, setActiveCategory, currentTheme }}>
            {children}
        </ThemeContext.Provider>
    );
}

export function useThemeContext() {
    const context = useContext(ThemeContext);
    if (context === undefined) {
        throw new Error('useThemeContext must be used within a ThemeProvider');
    }
    return context;
}
