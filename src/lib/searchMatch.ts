/**
 * Shared matching and ranking for every search surface (top-bar dropdown and
 * results page), so the same query behaves the same everywhere.
 */

/** Lowercases, strips accents, folds `&` to "and", and turns punctuation into spaces. */
export function normalizeSearchText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Normalized, de-duplicated query terms. Empty when the query has nothing searchable. */
export function queryTerms(query: string): string[] {
  return [...new Set(normalizeSearchText(query).split(' ').filter(Boolean))];
}

/** True when every query term appears somewhere in the haystack. */
export function matchesQueryTerms(haystack: string, terms: string[]): boolean {
  if (!terms.length) return false;
  const text = normalizeSearchText(haystack);
  return terms.every(term => text.includes(term));
}

/** Words of a normalized string, used for whole-word and prefix checks. */
function wordsOf(normalized: string): string[] {
  return normalized.split(' ').filter(Boolean);
}

/**
 * Scores how well one field matches the query. Higher is better; 0 means no match.
 * - exact field: the whole field equals the query
 * - prefix: the field, or one of its words, starts with a term
 * - word: a term equals a whole word
 * - substring: a term appears mid-word
 */
export function scoreField(field: string | undefined, terms: string[]): number {
  if (!field || !terms.length) return 0;
  const text = normalizeSearchText(field);
  if (!text) return 0;
  const query = terms.join(' ');
  if (text === query) return 4;
  const words = wordsOf(text);
  let total = 0;
  for (const term of terms) {
    if (!text.includes(term)) return 0;
    if (text.startsWith(term) || words.some(word => word.startsWith(term))) total += words.includes(term) ? 3 : 2;
    else total += 1;
  }
  return total / terms.length;
}

export interface SearchableFields {
  /** Primary name, for example a track title, show name, or person name. Weighted highest. */
  title: string;
  /** Secondary detail such as artist, author, publisher, or subtitle. */
  subtitle?: string;
  /** Lowest-priority text such as album, topics, or description. */
  detail?: string;
}

const WEIGHTS = { title: 10, subtitle: 4, detail: 1 } as const;

/**
 * Returns a relevance score for an item, or null when any term is missing from all fields.
 * Title matches dominate, so "billie holiday" ranks the artist's own tracks above a track
 * that merely mentions her in its album name.
 */
export function scoreSearchItem(fields: SearchableFields, terms: string[]): number | null {
  if (!terms.length) return null;
  const all = [fields.title, fields.subtitle ?? '', fields.detail ?? ''].join(' ');
  if (!matchesQueryTerms(all, terms)) return null;
  return scoreField(fields.title, terms) * WEIGHTS.title
    + scoreField(fields.subtitle, terms) * WEIGHTS.subtitle
    + scoreField(fields.detail, terms) * WEIGHTS.detail;
}
