/**
 * Gemini API Key Manager
 * Manages multiple API keys in localStorage with automatic rotation support
 */

const STORAGE_KEY = 'geminiApiKeys';
const ACTIVE_KEY_INDEX = 'activeKeyIndex';

export interface ApiKeyInfo {
  key: string;
  addedAt: number;
}

/**
 * Get all stored API keys
 */
export const getApiKeys = (): ApiKeyInfo[] => {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (!stored) return [];
    const keys = JSON.parse(stored);
    return Array.isArray(keys) ? keys : [];
  } catch (e) {
    console.error('Failed to retrieve API keys from localStorage', e);
    return [];
  }
};

/**
 * Add a new API key
 */
export const addApiKey = (key: string): boolean => {
  try {
    const trimmedKey = key.trim();
    if (!trimmedKey) {
      console.warn('Cannot add empty API key');
      return false;
    }

    const keys = getApiKeys();
    
    // Check if key already exists
    if (keys.some(k => k.key === trimmedKey)) {
      console.warn('API key already exists');
      return false;
    }

    keys.push({
      key: trimmedKey,
      addedAt: Date.now()
    });

    localStorage.setItem(STORAGE_KEY, JSON.stringify(keys));
    
    // If this is the first key, set it as active
    if (keys.length === 1) {
      setActiveKeyIndex(0);
    }

    return true;
  } catch (e) {
    console.error('Failed to add API key', e);
    return false;
  }
};

/**
 * Remove an API key by index
 */
export const removeApiKey = (index: number): boolean => {
  try {
    const keys = getApiKeys();
    if (index < 0 || index >= keys.length) {
      console.warn('Invalid key index');
      return false;
    }

    keys.splice(index, 1);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(keys));

    // Adjust active key index if needed
    const activeIndex = getActiveKeyIndex();
    if (activeIndex >= keys.length) {
      setActiveKeyIndex(Math.max(0, keys.length - 1));
    } else if (activeIndex === index && keys.length > 0) {
      setActiveKeyIndex(0);
    }

    return true;
  } catch (e) {
    console.error('Failed to remove API key', e);
    return false;
  }
};

/**
 * Get the currently active key index
 */
export const getActiveKeyIndex = (): number => {
  try {
    const stored = localStorage.getItem(ACTIVE_KEY_INDEX);
    const index = stored ? parseInt(stored, 10) : 0;
    const keys = getApiKeys();
    
    // Validate index
    if (index < 0 || index >= keys.length) {
      return keys.length > 0 ? 0 : -1;
    }
    
    return index;
  } catch (e) {
    console.error('Failed to get active key index', e);
    return 0;
  }
};

/**
 * Set the active key index
 */
export const setActiveKeyIndex = (index: number): boolean => {
  try {
    const keys = getApiKeys();
    if (index < 0 || index >= keys.length) {
      console.warn('Invalid key index');
      return false;
    }

    localStorage.setItem(ACTIVE_KEY_INDEX, index.toString());
    return true;
  } catch (e) {
    console.error('Failed to set active key index', e);
    return false;
  }
};

/**
 * Get the currently active API key
 */
export const getActiveKey = (): string | null => {
  const keys = getApiKeys();
  const index = getActiveKeyIndex();
  
  if (index < 0 || index >= keys.length) {
    return null;
  }
  
  return keys[index].key;
};

/**
 * Rotate to the next available key
 * Returns true if rotation was successful, false if no other keys available
 */
export const rotateToNextKey = (): boolean => {
  const keys = getApiKeys();
  if (keys.length <= 1) {
    console.warn('No alternative API keys available for rotation');
    return false;
  }

  const currentIndex = getActiveKeyIndex();
  const nextIndex = (currentIndex + 1) % keys.length;
  
  console.log(`Rotating API key from index ${currentIndex} to ${nextIndex}`);
  return setActiveKeyIndex(nextIndex);
};

/**
 * Mask an API key for display (show first 4 and last 4 characters)
 */
export const maskKey = (key: string): string => {
  if (!key) return '';
  if (key.length <= 8) return '****';
  
  const start = key.substring(0, 4);
  const end = key.substring(key.length - 4);
  return `${start}...${end}`;
};

/**
 * Check if any API keys are configured
 */
export const hasApiKeys = (): boolean => {
  return getApiKeys().length > 0;
};

/**
 * Clear all API keys (useful for testing/reset)
 */
export const clearAllKeys = (): void => {
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(ACTIVE_KEY_INDEX);
  } catch (e) {
    console.error('Failed to clear API keys', e);
  }
};
