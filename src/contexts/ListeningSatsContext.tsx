import type { ReactNode } from 'react';
import { usePlayer } from '@/hooks/usePlayer';
import { useTrackPaymentRecipient } from '@/hooks/useTrackPaymentRecipient';
import { useListeningSatsInternal } from '@/hooks/useListeningSats';
import { ListeningSatsContext } from '@/hooks/useListeningSatsContext';
import { isLocalTrack } from '@/lib/music';

/**
 * Holds the music/podcast streaming sats session above the player bar and listening
 * room, so the session keeps following playback across track and route changes.
 */
export function ListeningSatsProvider({ children }: { children: ReactNode }) {
  const player = usePlayer();
  const current = player.current;
  const supported = !!current
    && current.kind !== 'audiobook'
    && !isLocalTrack(current)
    && current.source !== 'radio-browser'
    && current.source !== 'tunestr';
  const { recipient, isLoading: recipientLoading } = useTrackPaymentRecipient(supported ? current : undefined);
  const sats = useListeningSatsInternal({
    track: current,
    supported,
    recipient,
    recipientLoading,
    isPlaying: player.isPlaying && !player.videoActive,
    progress: player.progress,
    duration: player.duration,
  });

  return (
    <ListeningSatsContext.Provider value={{ ...sats, currentTrack: current, supported, recipient, recipientLoading }}>
      {children}
    </ListeningSatsContext.Provider>
  );
}
