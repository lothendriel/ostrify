import '@testing-library/jest-dom';
import { vi } from 'vitest';

// Node 22+ defines its own `localStorage` and `sessionStorage` globals. Without
// `--localstorage-file` (required by Node 26) those getters return `undefined`
// and warn, and Vitest's jsdom environment leaves existing globals in place, so
// bare storage references resolve to Node's undefined value instead of jsdom's
// working Storage. Point the globals at jsdom's Storage so app code and tests
// share one store.
function useDomStorage(name: 'localStorage' | 'sessionStorage') {
  let storage: Storage | undefined;
  try {
    storage = window[name];
  } catch {
    return;
  }
  if (!storage) return;

  try {
    Object.defineProperty(globalThis, name, {
      configurable: true,
      enumerable: true,
      writable: true,
      value: storage,
    });
  } catch {
    // Some runtimes may lock the global; jsdom's window storage still works.
  }
}

useDomStorage('localStorage');
useDomStorage('sessionStorage');

// Mock window.matchMedia
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(), // deprecated
    removeListener: vi.fn(), // deprecated
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

// Mock window.scrollTo
Object.defineProperty(window, 'scrollTo', {
  writable: true,
  value: vi.fn(),
});

// Mock IntersectionObserver
global.IntersectionObserver = vi.fn().mockImplementation((_callback) => ({
  observe: vi.fn(),
  unobserve: vi.fn(),
  disconnect: vi.fn(),
  root: null,
  rootMargin: '',
  thresholds: [],
}));

// Mock ResizeObserver
global.ResizeObserver = vi.fn().mockImplementation((_callback) => ({
  observe: vi.fn(),
  unobserve: vi.fn(),
  disconnect: vi.fn(),
}));