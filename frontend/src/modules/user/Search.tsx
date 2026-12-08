import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import ProductCard from './components/ProductCard';
import { getProducts } from '../../services/api/customerProductService';
import { Product } from '../../types/domain';
import { useLocation } from '../../hooks/useLocation';
import ChannelFilter, { ChannelFilterValue } from '../../components/ChannelFilter';
import { useCustomerChannel } from '../../context/CustomerChannelContext';
import SearchSuggestionsDropdown from '../../components/SearchSuggestionsDropdown';
import { useToast } from '../../context/ToastContext';
import { useTranslation } from '../../hooks/useTranslation';
import { useVoiceSearch } from '../../hooks/useVoiceSearch';
import VoiceSearchMicButton from '../../components/VoiceSearchMicButton';

export default function Search() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { location } = useLocation();
  const searchQuery = searchParams.get('q') || '';
  const [searchInput, setSearchInput] = useState(searchQuery);
  const [searchResults, setSearchResults] = useState<Product[]>([]);
  const { activeChannel: channelFilter, setActiveChannel: setChannelFilter } = useCustomerChannel();
  const [loading, setLoading] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const { showToast } = useToast();
  const { language } = useTranslation();

  const {
    isListening,
    isProcessing,
    toggleListening,
  } = useVoiceSearch({
    lang: language,
    onResult: (transcript, isFinal) => {
      setSearchInput(transcript);
      if (transcript.trim().length >= 2) {
        setShowSuggestions(true);
      }
      if (isFinal) {
        setSearchParams({ q: transcript.trim() }, { replace: true });
      }
    },
    onError: (errorMessage, errorCode) => {
      if (errorCode === 'unsupported' || errorCode === 'recognition-unavailable') {
        showToast(errorMessage, 'info');
      } else if (errorCode === 'no-speech') {
        showToast('No speech was detected. Please try again.', 'info');
      } else if (errorCode !== 'aborted') {
        showToast(errorMessage, 'error');
      }
    },
  });

  // Update input when URL param changes (e.g. back button)
  useEffect(() => {
    if (searchQuery !== searchInput) {
      setSearchInput(searchQuery);
    }
  }, [searchQuery]);

  // Debounced search: update URL q param when searchInput changes
  useEffect(() => {
    // Don't sync if they are already the same
    if (searchInput === searchQuery) return;

    const timeoutId = setTimeout(() => {
      if (searchInput.trim()) {
        setSearchParams({ q: searchInput.trim() }, { replace: true });
      } else {
        setSearchParams({}, { replace: true });
      }
    }, 500); // 500ms debounce

    return () => clearTimeout(timeoutId);
  }, [searchInput, searchQuery, setSearchParams]);

  // Fetch products based on search query in URL
  useEffect(() => {
    const fetchProducts = async () => {
      const q = searchParams.get('q') || '';
      if (!q.trim()) {
        setSearchResults([]);
        return;
      }

      setLoading(true);
      try {
        const params: any = { search: q };
        if (channelFilter === 'QUICK_COMMERCE' || channelFilter === 'ECOMMERCE') {
          params.channel = channelFilter;
          params.productType = channelFilter;
        } else if (channelFilter === 'WHOLESALE') {
          params.isWholesale = 'true';
        } else {
          params.channel = 'ALL';
        }
        // Include user location for seller service radius filtering
        if (location?.latitude && location?.longitude) {
          params.latitude = location.latitude;
          params.longitude = location.longitude;
        }
        // The API pages results (default 20). Load every page so searches with more than 20 matches are not cut off.
        const PAGE_SIZE = 50;
        const MAX_PAGES = 10;
        params.limit = PAGE_SIZE;
        const response = await getProducts({ ...params, page: 1 });
        let results: any[] = response.data || [];
        const totalPages = Math.min(Number(response.pagination?.pages) || 1, MAX_PAGES);
        for (let page = 2; response.success && page <= totalPages; page++) {
          const next = await getProducts({ ...params, page });
          if (!next.success || !next.data?.length) break;
          results = results.concat(next.data);
        }
        setSearchResults(results as unknown as Product[]);
      } catch (error) {
        console.error('Error searching products:', error);
        setSearchResults([]);
      } finally {
        setLoading(false);
      }
    };

    fetchProducts();
  }, [searchParams, location, channelFilter]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setShowSuggestions(false);
    if (searchInput.trim()) {
      setSearchParams({ q: searchInput.trim() });
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSearchInput(e.target.value);
    setShowSuggestions(true);
  };

  const clearSearch = () => {
    setSearchInput('');
    setSearchParams({});
    setSearchResults([]);
    setShowSuggestions(false);
  };

  const filteredResults = searchResults.filter((p: any) => {
    if (channelFilter === 'QUICK_COMMERCE') return p.productType === 'QUICK_COMMERCE';
    if (channelFilter === 'ECOMMERCE') return p.productType === 'ECOMMERCE';
    if (channelFilter === 'WHOLESALE') return p.wholesaleEnabled && (p.wholesalePrice || 0) > 0;
    return true;
  });

  return (
    <div className="pb-24 md:pb-8 bg-neutral-50 min-h-screen">
      {/* Search Header - Sticky but consistent */}
      <div className="sticky top-0 z-30 bg-white border-b border-neutral-200 px-4 py-3 md:py-4 md:px-6">
        <form onSubmit={handleSearchSubmit} className="max-w-3xl mx-auto flex items-center gap-3">
          <button
            type="button"
            onClick={() => navigate('/')}
            className="p-1 text-neutral-600 hover:text-neutral-900"
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M19 12H5M12 19l-7-7 7-7" />
            </svg>
          </button>

          <div className="relative flex-1">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" />
              </svg>
            </span>
            <input
              ref={inputRef}
              type="text"
              value={searchInput}
              onChange={handleInputChange}
              onFocus={() => {
                if (searchInput.trim().length >= 2) {
                  setShowSuggestions(true);
                }
              }}
              placeholder={isListening ? "Listening... Speak now" : "Search for groceries, snacks and more"}
              className="w-full bg-neutral-100 border-none rounded-xl py-2.5 pl-10 pr-20 text-sm focus:ring-2 focus:ring-green-500 focus:bg-white transition-all outline-none"
              autoFocus={!isListening}
            />
            {/* Right side controls: Clear button + Voice search microphone button */}
            <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
              {searchInput && (
                <button
                  type="button"
                  onClick={clearSearch}
                  aria-label="Clear search"
                  className="p-1 text-neutral-400 hover:text-neutral-600 rounded-full hover:bg-neutral-200/60 transition-colors"
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M18 6 6 18M6 6l12 12" />
                  </svg>
                </button>
              )}
              <VoiceSearchMicButton
                isListening={isListening}
                isProcessing={isProcessing}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  toggleListening();
                }}
                size="md"
              />
            </div>

            {/* Real-time Search Autocomplete Suggestions Popover */}
            <SearchSuggestionsDropdown
              query={searchInput}
              isOpen={showSuggestions}
              onClose={() => setShowSuggestions(false)}
              channel={channelFilter}
              isWholesale={channelFilter === 'WHOLESALE'}
              onSelectQuery={(brandOrQuery) => {
                setSearchInput(brandOrQuery);
                setSearchParams({ q: brandOrQuery });
                setShowSuggestions(false);
              }}
              inputRef={inputRef}
            />
          </div>

          {/* Accessible active listening indicator banner */}
          {isListening && (
            <div className="flex items-center gap-1.5 px-3 py-1 bg-red-50 text-red-700 text-xs font-medium rounded-full border border-red-200 shadow-sm animate-pulse whitespace-nowrap">
              <span className="w-2 h-2 rounded-full bg-red-500 animate-ping" />
              <span>Listening...</span>
            </div>
          )}

          <button
            type="submit"
            className="hidden md:block bg-green-600 text-white px-6 py-2 rounded-xl font-semibold hover:bg-green-700 transition-colors"
          >
            Search
          </button>
        </form>
      </div>

      {searchQuery.trim() && searchResults.length > 0 && (
        <ChannelFilter
          value={channelFilter}
          onChange={setChannelFilter}
          className="sticky top-[65px] z-20"
        />
      )}

      {/* Search Results */}
      <div className="px-4 md:px-6 lg:px-8 py-4 md:py-6">
        {searchQuery.trim() ? (
          <>
            <h2 className="text-lg md:text-2xl font-semibold text-neutral-900 mb-3 md:mb-6">
              {loading ? 'Searching...' : `Search Results ${filteredResults.length > 0 ? `(${filteredResults.length})` : ''}`}
            </h2>

            {loading ? (
              <div className="flex justify-center py-12">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-green-600"></div>
              </div>
            ) : filteredResults.length > 0 ? (
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 md:gap-4">
                {filteredResults.map((product) => (
                  <ProductCard
                    key={product.id}
                    product={product}
                    categoryStyle={true}
                    showBadge={true}
                    showPackBadge={false}
                    showStockInfo={true}
                  />
                ))}
              </div>
            ) : (
              <div className="text-center py-12 md:py-16 bg-white rounded-2xl border border-neutral-100 shadow-sm">
                <div className="text-6xl mb-4">🔍</div>
                <p className="text-lg md:text-xl font-medium text-neutral-900 mb-2">No products found for "{searchQuery}"</p>
                <p className="text-sm md:text-base text-neutral-500">Try a different search term or browse categories</p>
                <button
                  onClick={() => navigate('/')}
                  className="mt-6 text-green-600 font-semibold hover:underline"
                >
                  Back to Home
                </button>
              </div>
            )}
          </>
        ) : (
          <div className="text-center py-20">
            <div className="text-6xl mb-6">✨</div>
            <h2 className="text-xl md:text-2xl font-bold text-neutral-900 mb-2">What are you looking for today?</h2>
            <p className="text-neutral-500 max-w-sm mx-auto">Search for groceries, snacks, personal care and more to get them delivered in minutes.</p>
          </div>
        )}
      </div>
    </div>
  );
}
