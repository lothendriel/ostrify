import { describe, expect, it } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import { isMusicStreamLabel, parseTunestrStreamEvent, relayHintsFromStreams } from './useTunestrStreams';

const host = '26933229be6b45504c4d1ea674b0ab75ae698d6656d429b73e1f5f6de849cd79';

function liveEvent(tags: string[][]): NostrEvent {
  return {
    id: 'e70d13fab25d247f8e335e96652ed6d83bd7055ad4e65a1478d7d82b443506ab',
    kind: 30311,
    pubkey: host,
    created_at: 1796366892,
    content: '',
    sig: '0'.repeat(128),
    tags: [
      ['d', 'neon'],
      ['title', 'Dark Synth im Dauerbetrieb'],
      ['status', 'live'],
      ['streaming', 'https://grunq.com/neon/hls/master.m3u8'],
      ...tags,
    ],
  };
}

describe('independent music stream detection', () => {
  it('recognizes German "Musik" tags and music categories', () => {
    expect(isMusicStreamLabel('Musik')).toBe(true);
    expect(isMusicStreamLabel('music')).toBe(true);
    expect(isMusicStreamLabel('neon')).toBe(false);
    expect(isMusicStreamLabel(undefined)).toBe(false);
  });

  it('keeps a live stream tagged only with Musik or category Musik', () => {
    expect(parseTunestrStreamEvent(liveEvent([['t', 'neon'], ['t', 'Musik']]))).not.toBeNull();
    expect(parseTunestrStreamEvent(liveEvent([['category', 'Musik']]))).not.toBeNull();
  });

  it('still drops non-music streams from unrelated hosts', () => {
    expect(parseTunestrStreamEvent(liveEvent([['t', 'gaming']]))).toBeNull();
  });

  it('collects new relay hints from live music streams only', () => {
    const hinted = liveEvent([
      ['t', 'Musik'],
      ['relays', 'wss://relay.grunq.com', 'wss://relay.damus.io', 'wss://new.example.org/', 'http://insecure.example', 'wss://RELAY.GRUNQ.COM'],
    ]);
    const nonMusic = { ...liveEvent([['t', 'gaming'], ['relays', 'wss://other.example']]), id: 'other' };
    expect(relayHintsFromStreams([hinted, nonMusic], ['wss://relay.damus.io'])).toEqual([
      'wss://relay.grunq.com',
      'wss://new.example.org/',
    ]);
  });
});
