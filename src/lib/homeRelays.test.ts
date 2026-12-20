import { afterEach, describe, expect, it } from 'vitest';

import { resetRelayHealth, recordRelayOutcome } from './relayHealth';
import { homeReadRelays } from './homeRelays';

afterEach(() => {
  resetRelayHealth('wss://slow.example');
  resetRelayHealth('wss://other.example');
});

describe('homeReadRelays', () => {
  it('dedupes and sorts the relay list', () => {
    expect(homeReadRelays(['wss://b.example', 'wss://a.example', 'wss://b.example'])).toEqual([
      'wss://a.example',
      'wss://b.example',
    ]);
  });

  it('skips relays that are cooling down after repeated failures', () => {
    recordRelayOutcome('wss://slow.example', false);
    recordRelayOutcome('wss://slow.example', false);
    expect(homeReadRelays(['wss://slow.example', 'wss://other.example'])).toEqual(['wss://other.example']);
  });

  it('keeps every relay when all of them are cooling down', () => {
    recordRelayOutcome('wss://slow.example', false);
    recordRelayOutcome('wss://slow.example', false);
    expect(homeReadRelays(['wss://slow.example'])).toEqual(['wss://slow.example']);
  });
});
