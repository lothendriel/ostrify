import { describe, expect, it } from 'vitest';

import { relayConfigKey } from './relayConfigKey';

const metadata = (relays: { url: string; read: boolean; write: boolean }[], updatedAt = 0) => ({ relays, updatedAt });
const exclusions = (overrides: Partial<{ pubkey: string; read: string[]; write: string[] }> = {}) => ({
  pubkey: '',
  read: [],
  write: [],
  ...overrides,
});

describe('relayConfigKey', () => {
  it('ignores relay order and updatedAt', () => {
    const a = relayConfigKey(
      metadata([
        { url: 'wss://b.example', read: true, write: false },
        { url: 'wss://a.example', read: true, write: true },
      ], 1),
      exclusions(),
    );
    const b = relayConfigKey(
      metadata([
        { url: 'wss://a.example', read: true, write: true },
        { url: 'wss://b.example', read: true, write: false },
      ], 99),
      exclusions(),
    );
    expect(a).toBe(b);
  });

  it('changes when a relay read or write flag changes', () => {
    const base = relayConfigKey(metadata([{ url: 'wss://a.example', read: true, write: false }]), exclusions());
    const readChanged = relayConfigKey(metadata([{ url: 'wss://a.example', read: false, write: false }]), exclusions());
    const writeChanged = relayConfigKey(metadata([{ url: 'wss://a.example', read: true, write: true }]), exclusions());
    expect(readChanged).not.toBe(base);
    expect(writeChanged).not.toBe(base);
  });

  it('changes when the relay list changes', () => {
    const base = relayConfigKey(metadata([{ url: 'wss://a.example', read: true, write: true }]), exclusions());
    const added = relayConfigKey(
      metadata([
        { url: 'wss://a.example', read: true, write: true },
        { url: 'wss://b.example', read: true, write: false },
      ]),
      exclusions(),
    );
    expect(added).not.toBe(base);
  });

  it('treats trailing slashes and letter case as the same relay', () => {
    const a = relayConfigKey(metadata([{ url: 'wss://A.example/', read: true, write: true }]), exclusions());
    const b = relayConfigKey(metadata([{ url: 'wss://a.example', read: true, write: true }]), exclusions());
    expect(a).toBe(b);
  });

  it('changes when the excluded user relays change, regardless of order', () => {
    const base = relayConfigKey(metadata([{ url: 'wss://a.example', read: true, write: true }]), exclusions({ read: ['wss://x.example', 'wss://y.example'] }));
    const reordered = relayConfigKey(metadata([{ url: 'wss://a.example', read: true, write: true }]), exclusions({ read: ['wss://y.example/', 'wss://x.example'] }));
    const changed = relayConfigKey(metadata([{ url: 'wss://a.example', read: true, write: true }]), exclusions({ read: ['wss://x.example'] }));
    expect(reordered).toBe(base);
    expect(changed).not.toBe(base);
  });
});
