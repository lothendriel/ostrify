/**
 * Shared matching and ranking for every search surface (top-bar dropdown and
 * results page), so the same query behaves the same everywhere.
 *
 * Matching rules, strongest first, for each query term:
 * - the term equals a whole word ("holiday" in "Billie Holiday")
 * - a word starts with the term ("hol" in "Holiday")
 * - the term appears mid-word ("iday" in "Holiday")
 * - the term matches with spacing/punctuation removed ("acdc" in "AC/DC")
 * - the term is a near miss for a word, allowing small typos ("radiohed" for "Radiohead")
 *
 * Every term must match somewhere in the item's fields. Terms may be spread across
 * fields (artist in one, title in another) and still match.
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

/** Scores for each kind of term match. Whole-word matches beat typo matches. */
const MATCH = { word: 1, prefix: 0.8, substring: 0.5, compact: 0.5, fuzzy: 0.35 } as const;

/** Field weights: a title hit counts for much more than a hit in the album or description. */
const WEIGHTS = { title: 10, subtitle: 4, detail: 1 } as const;

/** Bonus when a field is exactly the query, so "Billie Holiday" ranks above "Billie Holiday Tribute". */
const EXACT_TITLE_BONUS = 20;

interface PreparedField {
  text: string;
  words: string[];
  compact: string;
}

function prepareField(value: string | undefined): PreparedField | null {
  if (!value) return null;
  const text = normalizeSearchText(value);
  if (!text) return null;
  const words = text.split(' ');
  return { text, words, compact: text.replace(/ /g, '') };
}

/**
 * True when `a` and `b` are within `max` single-character edits (insertions, deletions,
 * substitutions, or swapping two adjacent characters). Stops early once no alignment can fit.
 */
export function withinEditDistance(a: string, b: string, max: number): boolean {
  const n = a.length;
  const m = b.length;
  if (Math.abs(n - m) > max) return false;
  let prev2: number[] | null = null;
  let prev: number[] = Array.from({ length: m + 1 }, (_, j) => j);
  for (let i = 1; i <= n; i++) {
    const row: number[] = [i];
    let rowMin = i;
    for (let j = 1; j <= m; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        value = Math.min(value, prev2[j - 2] + 1);
      }
      row.push(value);
      rowMin = Math.min(rowMin, value);
    }
    if (rowMin > max) return false;
    prev2 = prev;
    prev = row;
  }
  return prev[m] <= max;
}

/** Typo tolerance only applies to terms long enough that one edit is not a different word. */
function allowedTypos(term: string): number {
  if (term.length < 5) return 0;
  return term.length >= 8 ? 2 : 1;
}

/** How well one normalized term matches a prepared field, from 0 (no match) to 1 (whole word). */
function termScore(field: PreparedField, term: string): number {
  let best = 0;
  for (const word of field.words) {
    if (word === term) return MATCH.word;
    if (word.startsWith(term)) best = Math.max(best, MATCH.prefix);
  }
  if (best === 0 && field.text.includes(term)) best = MATCH.substring;
  if (best === 0 && term.length >= 3 && field.compact.includes(term)) best = MATCH.compact;
  if (best === 0) {
    const typos = allowedTypos(term);
    // Words of nearly the same length only, so a short word is not treated as a typo of a longer one.
    if (typos > 0 && field.words.some(word => Math.abs(word.length - term.length) <= 1 && withinEditDistance(word, term, typos))) {
      best = MATCH.fuzzy;
    }
  }
  return best;
}

/** True when every query term matches somewhere in the haystack, including typo and spacing matches. */
export function matchesQueryTerms(haystack: string, terms: string[]): boolean {
  if (!terms.length) return false;
  const field = prepareField(haystack);
  if (!field) return false;
  return terms.every(term => termScore(field, term) > 0);
}

export interface SearchableFields {
  /** Primary name, for example a track title, show name, or person name. Weighted highest. */
  title: string;
  /** Secondary detail such as artist, author, publisher, or subtitle. */
  subtitle?: string;
  /** Lowest-priority text such as album, topics, or description. */
  detail?: string;
}

/**
 * Returns a relevance score for an item, or null when any term is missing from all fields.
 *
 * Each term is credited with its best match across the fields, weighted by field, so a
 * query like "billie holiday" can match a title ("Billie") and an artist ("Holiday") at once.
 * Title matches dominate, so the artist's own tracks rank above a track that merely
 * mentions them in its album name.
 */
export function scoreSearchItem(fields: SearchableFields, terms: string[]): number | null {
  if (!terms.length) return null;
  const title = prepareField(fields.title);
  const prepared: { field: PreparedField; weight: number }[] = [];
  if (title) prepared.push({ field: title, weight: WEIGHTS.title });
  const subtitle = prepareField(fields.subtitle);
  if (subtitle) prepared.push({ field: subtitle, weight: WEIGHTS.subtitle });
  const detail = prepareField(fields.detail);
  if (detail) prepared.push({ field: detail, weight: WEIGHTS.detail });

  let score = 0;
  for (const term of terms) {
    let best = 0;
    for (const entry of prepared) {
      const weighted = termScore(entry.field, term) * entry.weight;
      if (weighted > best) best = weighted;
    }
    if (best === 0) return null;
    score += best;
  }

  if (title && title.text === terms.join(' ')) score += EXACT_TITLE_BONUS;
  return score;
}

/** Keeps items that match every term and orders them by relevance, then by their original order. */
export function rankSearchItems<T>(items: readonly T[], terms: string[], fields: (item: T) => SearchableFields): T[] {
  const scored: { item: T; score: number; index: number }[] = [];
  items.forEach((item, index) => {
    const score = scoreSearchItem(fields(item), terms);
    if (score !== null) scored.push({ item, score, index });
  });
  return scored.sort((a, b) => b.score - a.score || a.index - b.index).map(entry => entry.item);
}
