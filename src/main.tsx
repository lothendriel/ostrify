import { createRoot } from 'react-dom/client';

// Import polyfills first
import './lib/polyfills.ts';

import { ErrorBoundary } from '@/components/ErrorBoundary';
import App from './App.tsx';
import { clearStaleApplyingFlag } from '@/lib/deviceSync';
import './index.css';

import '@fontsource-variable/inter';

// Continuing on another browser sets a guard so the unloading player cannot save over the copied state.
// That page is about to unload, so the guard is cleared here at the start of the next page. Without this,
// the player on the reloaded page would stop saving the queue and history for the rest of the tab's life.
clearStaleApplyingFlag();

createRoot(document.getElementById("root")!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);
