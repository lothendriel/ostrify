import { createContext, useContext } from 'react';
import type { OdyseeVideo } from '@/lib/odysee';
import type { TunestrStream } from '@/hooks/useTunestrStreams';

export type VideoStream = TunestrStream | OdyseeVideo;

export interface TunestrPlayerContextValue {
  openStream: (stream: TunestrStream) => void;
  openOdysee: (video: OdyseeVideo) => void;
  setContentPane: (element: HTMLDivElement | null) => void;
  expanded: boolean;
  audioOnly: boolean;
  returnToVideo: () => void;
  stream: VideoStream | null;
  playback: 'playing' | 'paused' | 'unknown';
}

export const TunestrPlayerContext = createContext<TunestrPlayerContextValue | null>(null);

export function useTunestrPlayer() {
  const context = useContext(TunestrPlayerContext);
  if (!context) throw new Error('useTunestrPlayer must be used within TunestrPlayerProvider');
  return context;
}
