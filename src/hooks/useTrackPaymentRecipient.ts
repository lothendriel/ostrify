import { nip19 } from 'nostr-tools';
import { useWavlakeLightningAddress } from '@/hooks/useWavlake';
import { usePaymentMethod, useLnurlPayParams, type PaymentRecipient } from '@/hooks/usePaymentMethod';
import { useStreamRecipient } from '@/hooks/useStreamRecipient';
import type { Track } from '@/lib/music';

const HEX_KEY = /^[0-9a-f]{64}$/i;

export type TrackPaymentRole = 'Artist' | 'Publisher' | 'Host';

export interface TrackPaymentRecipient extends PaymentRecipient {
  role: TrackPaymentRole;
}

/**
 * Resolve the Lightning recipient for a track or podcast episode using the same
 * priority as the player zap button: Wavlake artist wallet, then the track's
 * Nostr artist/publisher, then the stream host, then the feed's value block.
 * The returned recipient always has resolved LNURL-pay parameters.
 */
export function useTrackPaymentRecipient(track: Track | null | undefined): {
  recipient?: TrackPaymentRecipient;
  isLoading: boolean;
} {
  const wavlakeArtistId = track?.source === 'wavlake' ? track.artistId : undefined;
  const wavlakeAddress = useWavlakeLightningAddress(wavlakeArtistId, !!wavlakeArtistId);
  const wavlakeTrack = !!wavlakeArtistId;
  const wavlakeRecipient: TrackPaymentRecipient | undefined = wavlakeAddress.data?.lightningAddress ? {
    pubkey: '',
    name: track?.artist || 'Wavlake artist',
    role: 'Artist',
    source: { lud16: wavlakeAddress.data.lightningAddress },
    params: { callback: '', minSendable: 0, maxSendable: 0, metadata: '', commentAllowed: 0, allowsNostr: false },
  } : undefined;

  const wavlakeKeySource = wavlakeAddress.data?.nostrPubkey;
  const wavlakeNostrCandidate = wavlakeTrack && wavlakeKeySource && HEX_KEY.test(wavlakeKeySource)
    ? wavlakeKeySource.toLowerCase()
    : undefined;
  const artistKey = wavlakeTrack
    ? wavlakeNostrCandidate
    : track?.artistPubkey && HEX_KEY.test(track.artistPubkey)
      ? track.artistPubkey.toLowerCase()
      : undefined;
  const publisherKey = !wavlakeTrack && track?.pubkey && HEX_KEY.test(track.pubkey)
    ? track.pubkey.toLowerCase()
    : undefined;
  const artist = usePaymentMethod(artistKey);
  const publisher = usePaymentMethod(publisherKey && publisherKey !== artistKey ? publisherKey : undefined);
  const artistPending = !!artistKey && (artist.author.isLoading || (artist.query.isFetching && !artist.query.data));
  const chosen = artist.query.data
    ? { key: artistKey!, role: 'Artist' as const, ...artist }
    : !artistPending && publisher.query.data
      ? { key: publisherKey!, role: track?.source === 'wavlake' ? 'Artist' as const : 'Publisher' as const, ...publisher }
      : undefined;
  const method = chosen?.query.data;
  const metadata = chosen?.author.data?.metadata;
  const nostrRecipient: TrackPaymentRecipient | undefined = chosen && method ? {
    pubkey: chosen.key,
    name: metadata?.display_name || metadata?.name || nip19.npubEncode(chosen.key),
    role: chosen.role,
    ...method,
  } : undefined;

  const streamRecipientData = useStreamRecipient(track?.event).recipient;
  const streamRecipient: TrackPaymentRecipient | undefined = streamRecipientData && HEX_KEY.test(streamRecipientData.pubkey) ? {
    pubkey: streamRecipientData.pubkey.toLowerCase(),
    name: streamRecipientData.name,
    role: 'Host',
    source: streamRecipientData.source,
    params: streamRecipientData.params,
  } : undefined;

  const feedRecipient: TrackPaymentRecipient | undefined = !wavlakeRecipient && !nostrRecipient && !streamRecipient && track?.lightningAddress ? {
    pubkey: '',
    name: track.artist || track.title || 'Podcast host',
    role: 'Publisher',
    source: { lud16: track.lightningAddress },
    params: { callback: '', minSendable: 0, maxSendable: 0, metadata: '', commentAllowed: 0, allowsNostr: false },
  } : undefined;

  const candidate = wavlakeRecipient ?? nostrRecipient ?? streamRecipient ?? feedRecipient;
  const needsParams = !!candidate && !candidate.params.callback;
  const resolved = useLnurlPayParams(needsParams ? candidate.source : undefined);
  const isLoading = wavlakeAddress.isLoading
    || artist.author.isLoading
    || artist.query.isLoading
    || publisher.author.isLoading
    || publisher.query.isLoading
    || (needsParams && resolved.isLoading);
  const recipient = candidate && (!needsParams || resolved.data)
    ? { ...candidate, params: needsParams ? resolved.data! : candidate.params }
    : undefined;

  return { recipient, isLoading };
}
