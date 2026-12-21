import '@testing-library/jest-dom';
import { vi } from 'vitest';

// Node 25+ defines its own `localStorage` and `sessionStorage` globals, which
// return `undefined` (and warn) without `--localstorage-file`. Vitest's jsdom
// environment copies jsdom's window keys onto the test global only when the key
// does not already exist, and neither storage key is on its allowlist, so
// Node's globals shadow jsdom's Storage. Vitest also aliases `window` to the
// test global, so `window.localStorage` is undefined too. Read jsdom's real
// Storage from the JSDOM instance Vitest keeps on `globalThis.jsdom` instead,
// with a getter so each test file gets its own jsdom-backed storage.
interface JsdomStorageWindow {
  localStorage: Storage;
  sessionStorage: Storage;
}

function jsdomWindow(): JsdomStorageWindow | undefined {
  const holder = globalThis as typeof globalThis & {
    jsdom?: { window?: JsdomStorageWindow };
  };
  return holder.jsdom?.window;
}

function installJsdomStorage(name: keyof JsdomStorageWindow) {
  if (!jsdomWindow()) return;

  Object.defineProperty(globalThis, name, {
    configurable: true,
    enumerable: true,
    get() {
      return jsdomWindow()?.[name];
    },
    set(value: Storage) {
      Object.defineProperty(globalThis, name, {
        configurable: true,
        enumerable: true,
        writable: true,
        value,
      });
    },
  });
}

installJsdomStorage('localStorage');
installJsdomStorage('sessionStorage');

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

// Mock ResizeObserver. A class, not an arrow mock: Radix/floating-ui calls `new ResizeObserver(...)`.
global.ResizeObserver = class {
  constructor(_callback: ResizeObserverCallback) {}
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;