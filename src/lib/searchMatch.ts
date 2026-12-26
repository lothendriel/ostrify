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
 * Query syntax is parsed linearly (never with a regular expression over the whole query):
 * - quoted phrases (`"dark matter"`) must appear contiguously in one field
 * - exclusions (`-remix`, `-"live version"`) reject items matching that text
 * - field hints (`artist:`, `album:`, `tag:`, `source:`) constrain one field
 *
 * Every included term must match somewhere in the item's fields. Terms may be spread across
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

export type SearchFieldHint = 'artist' | 'album' | 'tag' | 'source';

export interface SearchFieldFilters {
  artist: string[];
  album: string[];
  tag: string[];
  source: string[];
}

export interface ParsedSearchQuery {
  /** The original trimmed query, for display and highlights. */
  raw: string;
  /** Normalized included terms (free terms, phrase words, and field-hint values). */
  terms: string[];
  /** Included terms from free text only (no field-hint values), used for lyric/transcript lines. */
  freeTerms: string[];
  /** Quoted phrases as normalized word sequences; each must appear contiguously in a field. */
  phrases: string[][];
  /** Excluded words (`-remix`) that reject a match when present. */
  excluded: string[];
  /** Excluded phrases (`-"live version"`). */
  excludedPhrases: string[][];
  /** Field hints (`artist:`, `album:`, `tag:`, `source:`), normalized. */
  filters: SearchFieldFilters;
  /** Included text without operators, suitable for upstream search APIs. */
  apiTerm: string;
  /** True when the query used phrases, exclusions, or field hints. */
  hasOperators: boolean;
}

interface RawToken {
  value: string;
  quoted: boolean;
  /** The token opened with a quote, so any colon inside it is literal text, not a field hint. */
  openedFirst: boolean;
  negated: boolean;
}

const FIELD_HINTS: readonly SearchFieldHint[] = ['artist', 'album', 'tag', 'source'];

/** The field hint at the start of a token, when there is one: `artist:` in `artist:radiohead`. */
function hintOf(value: string, token: { quoted: boolean; openedFirst: boolean }): SearchFieldHint | undefined {
  const colon = value.indexOf(':');
  if (colon <= 0 || (token.quoted && token.openedFirst)) return undefined;
  const prefix = value.slice(0, colon).toLocaleLowerCase();
  return FIELD_HINTS.includes(prefix as SearchFieldHint) ? prefix as SearchFieldHint : undefined;
}

/** Linear-time tokenizer that understands quotes and leading `-` exclusions. */
function tokenizeQuery(input: string): RawToken[] {
  const tokens: RawToken[] = [];
  let index = 0;
  const length = input.length;

  while (index < length) {
    while (index < length && /\s/.test(input[index])) index += 1;
    if (index >= length) break;

    let negated = false;
    if (input[index] === '-' && index + 1 < length && !/\s/.test(input[index + 1])) {
      negated = true;
      index += 1;
    }

    let value = '';
    let quoted = false;
    const openedFirst = input[index] === '"';
    while (index < length && !/\s/.test(input[index])) {
      if (input[index] === '"') {
        quoted = true;
        index += 1;
        while (index < length && input[index] !== '"') {
          value += input[index];
          index += 1;
        }
        if (index < length && input[index] === '"') index += 1;
        continue;
      }
      value += input[index];
      index += 1;
    }
    if (value.trim()) tokens.push({ value: value.trim(), quoted, openedFirst, negated });
  }
  return tokens;
}

function splitWords(value: string): string[] {
  return normalizeSearchText(value).split(' ').filter(Boolean);
}

/** Parse a search query into included terms, quoted phrases, exclusions, and field hints. */
export function parseSearchQuery(query: string): ParsedSearchQuery {
  const raw = query.trim();
  const terms: string[] = [];
  const freeTerms: string[] = [];
  const phrases: string[][] = [];
  const excluded: string[] = [];
  const excludedPhrases: string[][] = [];
  const filters: SearchFieldFilters = { artist: [], album: [], tag: [], source: [] };
  const apiParts: string[] = [];
  let hasOperators = false;

  for (const token of tokenizeQuery(raw)) {
    const value = token.value;
    const quoted = token.quoted;

    // Field hints (`artist:radiohead`, `album:"dark matter"`) constrain one field.
    const hint = hintOf(value, token);
    if (hint) {
      hasOperators = true;
      const fieldWords = splitWords(value.slice(value.indexOf(':') + 1));
      // A field hint with no value is ignored rather than treated as a term.
      if (!fieldWords.length) continue;
      if (token.negated) {
        // `-artist:remix` rejects that artist; the field name itself is not part of the exclusion.
        excluded.push(...fieldWords);
        continue;
      }
      filters[hint].push(fieldWords.join(' '));
      terms.push(...fieldWords);
      apiParts.push(fieldWords.join(' '));
      continue;
    }

    if (quoted) hasOperators = true;
    if (token.negated) hasOperators = true;
    const words = splitWords(value);
    if (!words.length) continue;
    if (token.negated) {
      if (words.length > 1 || quoted) excludedPhrases.push(words);
      else excluded.push(words[0]);
      continue;
    }
    if (quoted || words.length > 1) phrases.push(words);
    terms.push(...words);
    freeTerms.push(...words);
    apiParts.push(words.join(' '));
  }

  return {
    raw,
    terms: [...new Set(terms)],
    freeTerms: [...new Set(freeTerms)],
    phrases,
    excluded,
    excludedPhrases,
    filters,
    apiTerm: apiParts.join(' ').trim(),
    hasOperators,
  };
}

/** Normalized, de-duplicated included query terms. Empty when the query has nothing searchable. */
export function queryTerms(query: string): string[] {
  return parseSearchQuery(query).terms;
}

/** Scores for each kind of term match. Whole-word matches beat typo matches. */
const MATCH = { word: 1, prefix: 0.8, substring: 0.5, compact: 0.5, fuzzy: 0.35 } as const;

/** Field weights: a title hit counts for much more than a hit in the album or description. */
const WEIGHTS = { title: 10, subtitle: 4, album: 3, tags: 2, detail: 1, source: 1 } as const;

/** Bonus when a field is exactly the query, so "Billie Holiday" ranks above "Billie Holiday Tribute". */
const EXACT_TITLE_BONUS = 20;
/** Small bonus when a quoted phrase appears in the title or another field. */
const PHRASE_BONUS = { title: 4, other: 1 } as const;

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

/** True when a normalized word sequence appears contiguously in a prepared field. */
function phraseMatches(field: PreparedField, phrase: string[]): boolean {
  if (!phrase.length) return true;
  if (phrase.length === 1) return termScore(field, phrase[0]) > 0;
  const compactPhrase = phrase.join('');
  if (compactPhrase.length >= 4 && field.compact.includes(compactPhrase)) return true;
  const words = field.words;
  const limit = words.length - phrase.length;
  for (let start = 0; start <= limit; start++) {
    let matched = true;
    for (let offset = 0; offset < phrase.length; offset++) {
      const word = words[start + offset];
      const expected = phrase[offset];
      const isLast = offset === phrase.length - 1;
      if (word === expected) continue;
      if (isLast && word.startsWith(expected)) continue;
      matched = false;
      break;
    }
    if (matched) return true;
  }
  return false;
}

/** Exclusions reject on whole-word, prefix, or substring matches; fuzzy matches are not used. */
function exclusionMatches(field: PreparedField, term: string): boolean {
  for (const word of field.words) {
    if (word === term || word.startsWith(term)) return true;
  }
  if (term.length >= 3 && field.text.includes(term)) return true;
  return term.length >= 3 && field.compact.includes(term);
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
  /** Album / release title, when separate from the subtitle. */
  album?: string;
  /** Topic tags or genre names. */
  tags?: string;
  /** Lowest-priority text such as description or show notes. */
  detail?: string;
  /** Source identifier for `source:` hints, e.g. "wavlake", "podcast-index", "nostr". */
  source?: string;
}

interface PreparedEntry {
  key: 'title' | 'subtitle' | 'album' | 'tags' | 'detail' | 'source';
  field: PreparedField;
  weight: number;
}

function prepareEntries(fields: SearchableFields): PreparedEntry[] {
  const entries: PreparedEntry[] = [];
  const add = (key: PreparedEntry['key'], value: string | undefined, weight: number) => {
    const field = prepareField(value);
    if (field) entries.push({ key, field, weight });
  };
  add('title', fields.title, WEIGHTS.title);
  add('subtitle', fields.subtitle, WEIGHTS.subtitle);
  add('album', fields.album, WEIGHTS.album);
  add('tags', fields.tags, WEIGHTS.tags);
  add('detail', fields.detail, WEIGHTS.detail);
  add('source', fields.source, WEIGHTS.source);
  return entries;
}

/** Build a normalized query from plain terms for callers that already tokenized a query. */
function plainQuery(terms: string[]): ParsedSearchQuery {
  const cleaned = terms.flatMap(term => splitWords(term));
  const unique = [...new Set(cleaned)];
  return {
    raw: unique.join(' '),
    terms: unique,
    freeTerms: unique,
    phrases: [],
    excluded: [],
    excludedPhrases: [],
    filters: { artist: [], album: [], tag: [], source: [] },
    apiTerm: unique.join(' '),
    hasOperators: false,
  };
}

function asQuery(query: string[] | ParsedSearchQuery): ParsedSearchQuery {
  return Array.isArray(query) ? plainQuery(query) : query;
}

function fieldForHint(entries: PreparedEntry[], hint: SearchFieldHint): PreparedField[] {
  const keys: PreparedEntry['key'][] = hint === 'artist'
    ? ['subtitle', 'detail']
    : hint === 'album'
      ? ['album', 'detail']
      : hint === 'tag'
        ? ['tags', 'detail']
        : ['source'];
  return entries.filter(entry => keys.includes(entry.key)).map(entry => entry.field);
}

/**
 * True when the item satisfies a parsed query: all field hints, included terms and quoted
 * phrases match, and no exclusion matches.
 */
export function matchesSearchQuery(fields: SearchableFields, query: ParsedSearchQuery): boolean {
  if (!query.terms.length) return false;
  return scorePrepared(fields, query) !== null;
}

function scorePrepared(fields: SearchableFields, query: ParsedSearchQuery): number | null {
  if (!query.terms.length) return null;
  const entries = prepareEntries(fields);
  if (!entries.length) return null;

  // Exclusions are checked first so excluded items can never be boosted.
  const allFields = entries.map(entry => entry.field);
  for (const term of query.excluded) {
    if (allFields.some(field => exclusionMatches(field, term))) return null;
  }
  for (const phrase of query.excludedPhrases) {
    if (allFields.some(field => phraseMatches(field, phrase))) return null;
  }

  // Field hints constrain the named field; a hint with no matching field rejects the item.
  const hints: [SearchFieldHint, string[]][] = [
    ['artist', query.filters.artist],
    ['album', query.filters.album],
    ['tag', query.filters.tag],
    ['source', query.filters.source],
  ];
  for (const [hint, values] of hints) {
    if (!values.length) continue;
    const candidates = fieldForHint(entries, hint);
    if (!candidates.length) return null;
    for (const value of values) {
      const words = splitWords(value);
      if (!words.length) continue;
      if (!candidates.some(field => phraseMatches(field, words))) return null;
    }
  }

  // Quoted phrases must appear contiguously in at least one field.
  for (const phrase of query.phrases) {
    if (!allFields.some(field => phraseMatches(field, phrase))) return null;
  }

  let score = 0;
  for (const term of query.terms) {
    let best = 0;
    for (const entry of entries) {
      const weighted = termScore(entry.field, term) * entry.weight;
      if (weighted > best) best = weighted;
    }
    if (best === 0) return null;
    score += best;
  }

  for (const phrase of query.phrases) {
    const titleHit = entries.some(entry => entry.key === 'title' && phraseMatches(entry.field, phrase));
    score += titleHit ? PHRASE_BONUS.title : PHRASE_BONUS.other;
  }

  const title = entries.find(entry => entry.key === 'title')?.field;
  if (title && title.text === query.terms.join(' ')) score += EXACT_TITLE_BONUS;
  return score;
}

/**
 * Returns a relevance score for an item, or null when any term is missing from all fields.
 *
 * Accepts either a parsed query (operators enabled) or a plain array of normalized terms.
 * Each term is credited with its best match across the fields, weighted by field, so a
 * query like "billie holiday" can match a title ("Billie") and an artist ("Holiday") at once.
 * Title matches dominate, so the artist's own tracks rank above a track that merely
 * mentions them in its album name.
 */
export function scoreSearchItem(fields: SearchableFields, terms: string[] | ParsedSearchQuery): number | null {
  return scorePrepared(fields, asQuery(terms));
}

/** Keeps items that match every term and orders them by relevance, then by their original order. */
export function rankSearchItems<T>(
  items: readonly T[],
  terms: string[] | ParsedSearchQuery,
  fields: (item: T) => SearchableFields,
): T[] {
  const query = asQuery(terms);
  const scored: { item: T; score: number; index: number }[] = [];
  items.forEach((item, index) => {
    const score = scoreSearchItem(fields(item), query);
    if (score !== null) scored.push({ item, score, index });
  });
  return scored.sort((a, b) => b.score - a.score || a.index - b.index).map(entry => entry.item);
}

/**
 * Match a pre-normalized text against a parsed query's free content terms, phrases and exclusions.
 * Field hints are ignored here because lyric and transcript lines have no artist/album/source fields.
 */
export function matchesNormalizedText(normalized: string, query: ParsedSearchQuery): boolean {
  if (!normalized || !query.freeTerms.length) return false;
  const field: PreparedField = {
    text: normalized,
    words: normalized.split(' '),
    compact: normalized.replace(/ /g, ''),
  };
  for (const term of query.excluded) if (exclusionMatches(field, term)) return false;
  for (const phrase of query.excludedPhrases) if (phraseMatches(field, phrase)) return false;
  for (const phrase of query.phrases) if (!phraseMatches(field, phrase)) return false;
  return query.freeTerms.every(term => termScore(field, term) > 0);
}

/** True when a parsed query has any content that could match lyrics or transcripts. */
export function hasContentSearchTerms(query: ParsedSearchQuery): boolean {
  return query.freeTerms.length > 0;
}

/** Raw user-facing search terms for highlighting, with operators and quotes removed. */
export function highlightSearchTerms(query: string): string[] {
  const rawTerms: string[] = [];
  for (const token of tokenizeQuery(query)) {
    if (token.negated) continue;
    let value = token.value;
    if (hintOf(value, token)) value = value.slice(value.indexOf(':') + 1).trim();
    if (!value) continue;
    // Keep the original spelling for display, and also add normalized words for accent/punctuation folds.
    rawTerms.push(value);
    const normalized = normalizeSearchText(value);
    if (normalized) rawTerms.push(normalized);
  }
  return [...new Set(rawTerms.filter(term => term.trim().length > 0))]
    .sort((a, b) => b.length - a.length);
}
