import { normalizeSearchText } from '@/lib/searchMatch';

/** How many times one term is marked in a single text. */
const MAX_MARKS_PER_TERM = 40;
const MIN_TERM_LENGTH = 2;
const MAX_TERM_LENGTH = 100;

interface FoldedText {
  /** Lowercased text with accents removed, one character per base character of the original. */
  folded: string;
  /** For each folded character, the index of the original character it came from. */
  sourceIndex: number[];
}

/**
 * Lowercase and strip accents while remembering where each character came from, so a match
 * found on the folded text can be marked on the original. Combining marks stay attached to
 * the character before them.
 */
function foldText(text: string): FoldedText {
  let folded = '';
  const sourceIndex: number[] = [];
  for (let index = 0; index < text.length; index++) {
    for (const part of text[index].normalize('NFKD')) {
      if (/[\u0300-\u036f]/.test(part)) continue;
      folded += part.toLocaleLowerCase();
      sourceIndex.push(index);
      break;
    }
  }
  return { folded, sourceIndex };
}

/**
 * Start and end indexes in `text` of every place a search term appears, merged when they
 * overlap. Terms are matched on the accent-folded text with plain `indexOf`, so no pattern is
 * ever built from what the user typed.
 */
export function highlightRanges(text: string, terms: readonly string[]): [number, number][] {
  const foldedTerms = [...new Set(terms.flatMap(term => {
    const trimmed = term.trim();
    if (trimmed.length < MIN_TERM_LENGTH || trimmed.length > MAX_TERM_LENGTH) return [];
    return [foldText(trimmed).folded, normalizeSearchText(trimmed)];
  }))].filter(term => term.length >= MIN_TERM_LENGTH).sort((a, b) => b.length - a.length);
  if (!foldedTerms.length || !text) return [];

  const { folded, sourceIndex } = foldText(text);
  const marked = new Uint8Array(folded.length);
  for (const term of foldedTerms) {
    let from = 0;
    for (let marks = 0; marks < MAX_MARKS_PER_TERM; marks++) {
      const found = folded.indexOf(term, from);
      if (found < 0) break;
      marked.fill(1, found, found + term.length);
      from = found + term.length;
    }
  }

  const ranges: [number, number][] = [];
  for (let index = 0; index < folded.length; index++) {
    if (!marked[index]) continue;
    const start = sourceIndex[index];
    // The highlight also covers combining marks that follow the last matched character.
    const end = index + 1 < folded.length ? sourceIndex[index + 1] : text.length;
    const last = ranges[ranges.length - 1];
    if (last && last[1] >= start) last[1] = end;
    else ranges.push([start, end]);
  }
  return ranges;
}
