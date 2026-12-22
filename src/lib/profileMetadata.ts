import type { NostrEvent } from '@nostrify/nostrify';
import { sanitizeUrl } from './sanitize';

/**
 * Safe editing of a Nostr kind 0 profile.
 *
 * Kind 0 is a replaceable event: publishing a new one replaces the user's whole profile on every
 * client. Other clients store their own fields in the same JSON (Scruple addresses, lnurl, bot
 * flags, nested objects, ...). Ostrify therefore never builds a profile from scratch: it reads the
 * latest event's full JSON, changes only the fields the user edited, and leaves everything else
 * exactly as it was.
 */

/** The kind 0 keys Ostrify shows an input for. Everything else is preserved untouched. */
export const EDITABLE_PROFILE_FIELDS = [
  'display_name',
  'name',
  'about',
  'picture',
  'banner',
  'nip05',
  'lud16',
  'website',
] as const;

export type EditableProfileField = (typeof EDITABLE_PROFILE_FIELDS)[number];

export type ProfileRecord = Record<string, unknown>;
export type EditableProfileValues = Record<EditableProfileField, string>;

const EDITABLE_SET: ReadonlySet<string> = new Set(EDITABLE_PROFILE_FIELDS);

function isPlainObject(value: unknown): value is ProfileRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parse kind 0 `content` into the raw JSON object. Returns `{}` for empty content (no profile yet)
 * and `null` when the content is not a JSON object, so callers can refuse to overwrite a profile
 * they cannot read.
 */
export function parseProfileContent(content: string | undefined | null): ProfileRecord | null {
  if (typeof content !== 'string' || !content.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(content);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** The profile as it was when the edit form loaded; tied to the exact event and account. */
export interface ProfileSnapshot {
  pubkey: string;
  event?: NostrEvent;
  record: ProfileRecord;
}

/**
 * Turn a kind 0 lookup into an editable snapshot.
 *
 * An incomplete lookup must never be treated as "no profile yet": that would let saving create or
 * overwrite an existing profile with only the edited fields. So absence is only accepted after
 * every relay finished. A lookup that found the profile is safe to edit from even when some
 * relays did not answer (a single slow or unreachable relay is common and must not lock the
 * editor): the newest event we saw is a real base to merge onto, and the pre-save re-read merges
 * onto whatever newer version relays hold by then.
 */
export function profileSnapshotFromLookup(
  pubkey: string,
  event: NostrEvent | undefined,
  lookup: { failed?: boolean; complete?: boolean },
): ProfileSnapshot {
  if (!event) {
    if (lookup.failed || lookup.complete === false) {
      throw new Error('Could not verify your current profile across all read relays. Check your connection and try again. Nothing was published.');
    }
    return { pubkey, record: {} };
  }
  const record = parseProfileContent(event.content);
  if (!record) {
    throw new Error("Your current profile could not be read, so nothing was published. It may be damaged; fix it with another Nostr app before editing it here.");
  }
  return { pubkey, event, record };
}

/** Current string values of the editable fields, for pre-filling the form. */
export function editableProfileValues(record: ProfileRecord): EditableProfileValues {
  const values = {} as EditableProfileValues;
  for (const field of EDITABLE_PROFILE_FIELDS) {
    const value = record[field];
    values[field] = typeof value === 'string' ? value : '';
  }
  return values;
}

/** Keys on the profile that Ostrify does not edit. */
export function customProfileKeys(record: ProfileRecord): string[] {
  return Object.keys(record).filter(key => !EDITABLE_SET.has(key));
}

/** Only the fields the user actually changed, so untouched values are never rewritten. */
export function changedProfileEdits(
  initial: EditableProfileValues,
  current: EditableProfileValues,
): Partial<EditableProfileValues> {
  const edits: Partial<EditableProfileValues> = {};
  for (const field of EDITABLE_PROFILE_FIELDS) {
    if (current[field] !== initial[field]) edits[field] = current[field];
  }
  return edits;
}

/**
 * Apply edits to the full existing profile record.
 *
 * - Only editable keys present in `edits` are touched; every other key, and its value of any type,
 *   is copied over unchanged.
 * - An edited field is stored trimmed; if it is blank, that editable key is removed from the
 *   profile (only that key).
 * - Key order of the existing record is kept; new keys are appended.
 * - The input record is not mutated.
 */
export function mergeProfileEdits(record: ProfileRecord, edits: Partial<Record<EditableProfileField, string>>): ProfileRecord {
  const entries = new Map<string, unknown>(Object.entries(record));

  for (const field of EDITABLE_PROFILE_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(edits, field)) continue;
    const value = edits[field];
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (trimmed) entries.set(field, trimmed);
    else entries.delete(field);
  }

  // Object.fromEntries defines own properties, so a literal "__proto__" key stays data.
  return Object.fromEntries(entries);
}

/** First problem with the form values in `edits`, or null when they can be saved. */
export function profileEditsError(edits: Partial<Record<EditableProfileField, string>>): string | null {
  const urlFields: Array<[EditableProfileField, string]> = [
    ['picture', 'Avatar URL'],
    ['banner', 'Banner URL'],
    ['website', 'Website'],
  ];
  for (const [field, label] of urlFields) {
    const value = edits[field]?.trim();
    if (value && !sanitizeUrl(value)) return `${label} must be a valid https:// link.`;
  }
  const identityFields: Array<[EditableProfileField, string]> = [
    ['nip05', 'NIP-05 handle'],
    ['lud16', 'Lightning Address'],
  ];
  for (const [field, label] of identityFields) {
    const value = edits[field]?.trim();
    if (value && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) return `${label} must look like name@domain.com.`;
  }
  return null;
}
