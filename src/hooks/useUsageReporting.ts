import { useCallback, useSyncExternalStore } from 'react';
import { readUsageReportingEnabled, writeUsageReportingEnabled } from '@/lib/usageReporting';

const eventName = 'ostrify-usage-reporting';

function subscribe(listener: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key?.startsWith('ostrify:usage-') || event.key === null) listener();
  };
  window.addEventListener(eventName, listener);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(eventName, listener);
    window.removeEventListener('storage', onStorage);
  };
}

/**
 * Whether this browser reports anonymous usage counts. On by default; saved per browser and kept
 * in step between this browser's tabs, the same way the listening-activity preference is.
 */
export function useUsageReporting() {
  const enabled = useSyncExternalStore(subscribe, readUsageReportingEnabled, readUsageReportingEnabled);

  const setEnabled = useCallback((value: boolean) => {
    writeUsageReportingEnabled(value);
    window.dispatchEvent(new Event(eventName));
  }, []);

  return { enabled, setEnabled };
}
