import { describe, expect, it } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import { isMusicStreamLabel, parseN94Stream, parseTunestrStreamEvent, relayHintsFromStreams } from './useTunestrStreams';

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
  it('recognizes German "Musik" and "radio" tags and categories', () => {
    expect(isMusicStreamLabel('Musik')).toBe(true);
    expect(isMusicStreamLabel('music')).toBe(true);
    expect(isMusicStreamLabel('radio')).toBe(true);
    expect(isMusicStreamLabel(' Radio ')).toBe(true);
    expect(isMusicStreamLabel('igdb:internal:music')).toBe(true);
    expect(isMusicStreamLabel(' IGDB:INTERNAL:MUSIC ')).toBe(true);
    expect(isMusicStreamLabel('igdb:internal:gaming')).toBe(false);
    expect(isMusicStreamLabel('neon')).toBe(false);
    expect(isMusicStreamLabel(undefined)).toBe(false);
  });

  it('keeps a live stream tagged only with Musik, radio, or their categories', () => {
    expect(parseTunestrStreamEvent(liveEvent([['t', 'neon'], ['t', 'Musik']]))).not.toBeNull();
    expect(parseTunestrStreamEvent(liveEvent([['category', 'Musik']]))).not.toBeNull();
    expect(parseTunestrStreamEvent(liveEvent([['t', 'radio']]))).not.toBeNull();
    expect(parseTunestrStreamEvent(liveEvent([['category', 'Radio']]))).not.toBeNull();
  });

  it('keeps a zap.stream stream tagged only with igdb:internal:music (e.g. Punk Christmas Music)', () => {
    const zapStreamPubkey = 'cf45a6ba1363ad7ed213a078e710d24115ae721c9b47bd1ebf4458eaefb4c2a5';
    const event: NostrEvent = {
      ...liveEvent([['t', 'igdb:internal:music']]),
      pubkey: zapStreamPubkey,
      tags: [
        ['d', 'f0d3013f-e79c-4446-9b4b-d9fec7d68a13'],
        ['title', 'Punk Christmas Music'],
        ['status', 'live'],
        ['t', 'igdb:internal:music'],
        ['streaming', 'https://api-uk.zap.stream/f0d3013f-e79c-4446-9b4b-d9fec7d68a13/hls/live.m3u8'],
      ],
    };
    const parsed = parseTunestrStreamEvent(event);
    expect(parsed).not.toBeNull();
    expect(parsed?.isLive).toBe(true);
    expect(parsed?.url).toBe('https://api-uk.zap.stream/f0d3013f-e79c-4446-9b4b-d9fec7d68a13/hls/live.m3u8');
  });

  it('accepts a radio-tagged ended stream (recording) too', () => {
    const ended: NostrEvent = {
      ...liveEvent([]),
      tags: [
        ['d', 'glass-radio-rec'],
        ['title', 'Glass Radio — replay'],
        ['status', 'ended'],
        ['t', 'radio'],
        ['recording', 'https://media.example/rec.mp4'],
        ['streaming', 'https://media.example/live.m3u8'],
      ],
    };
    const parsed = parseTunestrStreamEvent(ended);
    expect(parsed).not.toBeNull();
    expect(parsed?.isLive).toBe(false);
    expect(parsed?.url).toBe('https://media.example/rec.mp4');
  });

  it('accepts a radio-tagged N94 stream (kind 1053)', () => {
    const n94: NostrEvent = {
      id: 'a'.repeat(64),
      kind: 1053,
      pubkey: host,
      created_at: 1796366892,
      content: '',
      sig: '0'.repeat(128),
      tags: [
        ['title', 'Glass Radio'],
        ['t', 'radio'],
        ['variant', 'd 0', 'm video/mp2t'],
      ],
    };
    expect(parseN94Stream(n94)).not.toBeNull();
    expect(parseN94Stream({ ...n94, tags: [['title', 'Game stream'], ['t', 'gaming'], ['variant', 'd 0', 'm video/mp2t']] })).toBeNull();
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
