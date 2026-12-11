/**
 * Open and closed state for collapsible settings sections. Sections start collapsed. Choices are saved
 * on this device, so they are remembered across visits. Nothing here is account-specific or synced.
 */
const STORAGE_KEY = 'ostrify-settings-sections';

type SectionState = Record<string, boolean>;

let cache: SectionState | undefined;
const listeners = new Set<() => void>();

function readState(): SectionState {
  if (cache) return cache;
  let state: SectionState = {};
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      state = Object.fromEntries(Object.entries(value).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'));
    }
  } catch {
    // Unreadable storage means every section starts collapsed.
  }
  cache = state;
  return state;
}

function writeState(next: SectionState): void {
  cache = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // The choice still applies for this visit.
  }
  for (const listener of listeners) listener();
}

export function isSettingsSectionOpen(id: string): boolean {
  return readState()[id] === true;
}

export function setSettingsSectionOpen(id: string, open: boolean): void {
  writeState({ ...readState(), [id]: open });
}

export function setSettingsSectionsOpen(ids: string[], open: boolean): void {
  const next = { ...readState() };
  for (const id of ids) next[id] = open;
  writeState(next);
}

/** Run `listener` when any section changes. Returns a function that stops listening. */
export function subscribeSettingsSections(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
