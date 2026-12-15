/**
 * The rules for when a device may publish or apply a device-sync snapshot. These are pure functions so the
 * safety rules can be tested directly and cannot drift from the hook that uses them.
 *
 * Core rule: a device never publishes until it has applied the account's latest snapshot once. A device that
 * has not yet seen the snapshot holds only defaults, and publishing defaults would erase another device's state.
 */

export type PullOutcome =
  | { kind: 'apply'; createdAt: number }
  | { kind: 'publish-first' }
  | { kind: 'up-to-date' }
  | { kind: 'unreachable' };

/**
 * Decide what a device should do after reading the relays.
 *
 * @param remoteCreatedAt timestamp of the newest snapshot on the relays, or undefined if none exists
 * @param appliedRevision the newest snapshot timestamp this device has applied or published
 * @param reachedRelays whether at least one relay answered the read
 * @param hasLocalState whether this device has real state to share (not just defaults)
 */
export function decidePull(input: {
  remoteCreatedAt: number | undefined;
  appliedRevision: number;
  reachedRelays: boolean;
  hasLocalState: boolean;
}): PullOutcome {
  if (!input.reachedRelays) return { kind: 'unreachable' };
  if (input.remoteCreatedAt === undefined) {
    // Nothing is stored. Only a device with real state may create the first snapshot.
    return input.hasLocalState ? { kind: 'publish-first' } : { kind: 'up-to-date' };
  }
  if (input.remoteCreatedAt > input.appliedRevision) return { kind: 'apply', createdAt: input.remoteCreatedAt };
  return { kind: 'up-to-date' };
}

/**
 * A device may publish only after it has seen the account's latest snapshot. `hasAppliedOnce` is true after
 * a successful pull that either applied a snapshot or confirmed there was none to apply.
 */
export function mayPublish(input: { hasAppliedOnce: boolean; hasLocalState: boolean; isApplying: boolean }): boolean {
  return input.hasAppliedOnce && input.hasLocalState && !input.isApplying;
}

/** Real state means a queue, history, or a deliberate setting. Fresh defaults are not real state. */
export function hasRealState(input: { queueLength: number; historyLength: number; settingCount: number }): boolean {
  return input.queueLength > 0 || input.historyLength > 0 || input.settingCount > 0;
}
