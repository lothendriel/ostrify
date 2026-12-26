import type { ReactNode } from 'react';
import { useNWCInternal } from '@/hooks/useNWC';
import { NWCContext } from '@/hooks/useNWCContext';

export function NWCProvider({ children }: { children: ReactNode }) {
  const nwc = useNWCInternal();
  return <NWCContext.Provider value={nwc}>{children}</NWCContext.Provider>;
}
