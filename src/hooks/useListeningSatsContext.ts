import { createContext, useContext } from 'react';
import type { ListeningSatsState } from '@/hooks/useListeningSats';
import type { TrackPaymentRecipient } from '@/hooks/useTrackPaymentRecipient';
import type { Track } from '@/lib/music';

export interface ListeningSatsContextType extends ListeningSatsState {
  currentTrack?: Track;
  supported: boolean;
  recipient?: TrackPaymentRecipient;
  recipientLoading: boolean;
}

export const ListeningSatsContext = createContext<ListeningSatsContextType | null>(null);

export function useListeningSats(): ListeningSatsContextType {
  const context = useContext(ListeningSatsContext);
  if (!context) throw new Error('useListeningSats must be used within a ListeningSatsProvider');
  return context;
}

export function useOptionalListeningSats(): ListeningSatsContextType | null {
  return useContext(ListeningSatsContext);
}
