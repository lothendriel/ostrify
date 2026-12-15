import { describe, expect, it } from 'vitest';
import { decidePull, hasRealState, mayPublish } from './deviceSyncPolicy';

describe('device sync pull decisions', () => {
  it('reports unreachable relays without touching local state', () => {
    expect(decidePull({ remoteCreatedAt: 100, appliedRevision: 0, reachedRelays: false, hasLocalState: true }))
      .toEqual({ kind: 'unreachable' });
  });

  it('never lets a fresh device with defaults create the first snapshot', () => {
    expect(decidePull({ remoteCreatedAt: undefined, appliedRevision: 0, reachedRelays: true, hasLocalState: false }))
      .toEqual({ kind: 'up-to-date' });
  });

  it('lets a device with real state create the first snapshot', () => {
    expect(decidePull({ remoteCreatedAt: undefined, appliedRevision: 0, reachedRelays: true, hasLocalState: true }))
      .toEqual({ kind: 'publish-first' });
  });

  it('applies a newer remote snapshot even when this device has its own state', () => {
    expect(decidePull({ remoteCreatedAt: 200, appliedRevision: 100, reachedRelays: true, hasLocalState: true }))
      .toEqual({ kind: 'apply', createdAt: 200 });
  });

  it('applies the desktop snapshot to a fresh phone instead of publishing over it', () => {
    expect(decidePull({ remoteCreatedAt: 200, appliedRevision: 0, reachedRelays: true, hasLocalState: false }))
      .toEqual({ kind: 'apply', createdAt: 200 });
  });

  it('does nothing when the snapshot has already been applied', () => {
    expect(decidePull({ remoteCreatedAt: 200, appliedRevision: 200, reachedRelays: true, hasLocalState: true }))
      .toEqual({ kind: 'up-to-date' });
  });
});

describe('device sync publish gate', () => {
  it('refuses to publish before the device has seen the latest snapshot', () => {
    expect(mayPublish({ hasAppliedOnce: false, hasLocalState: true, isApplying: false })).toBe(false);
  });

  it('refuses to publish defaults even after a pull', () => {
    expect(mayPublish({ hasAppliedOnce: true, hasLocalState: false, isApplying: false })).toBe(false);
  });

  it('refuses to publish while a snapshot is being applied', () => {
    expect(mayPublish({ hasAppliedOnce: true, hasLocalState: true, isApplying: true })).toBe(false);
  });

  it('publishes real state once the device has pulled', () => {
    expect(mayPublish({ hasAppliedOnce: true, hasLocalState: true, isApplying: false })).toBe(true);
  });
});

describe('real state', () => {
  it('counts a queue, history, or setting as real state', () => {
    expect(hasRealState({ queueLength: 1, historyLength: 0, settingCount: 0 })).toBe(true);
    expect(hasRealState({ queueLength: 0, historyLength: 2, settingCount: 0 })).toBe(true);
    expect(hasRealState({ queueLength: 0, historyLength: 0, settingCount: 1 })).toBe(true);
  });

  it('treats a fresh device with nothing set as having no state', () => {
    expect(hasRealState({ queueLength: 0, historyLength: 0, settingCount: 0 })).toBe(false);
  });
});
