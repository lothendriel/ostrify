import { createContext, useContext } from 'react';
import { useNWCInternal } from '@/hooks/useNWC';

export type NWCContextType = ReturnType<typeof useNWCInternal>;

export const NWCContext = createContext<NWCContextType | null>(null);

export function useNWC(): NWCContextType {
  const context = useContext(NWCContext);
  if (!context) {
    throw new Error('useNWC must be used within a NWCProvider');
  }
  return context;
}

/** For optional wallet UI shared with components that may be mounted outside the app provider tree. */
export function useOptionalNWC(): NWCContextType | null {
  return useContext(NWCContext);
}
