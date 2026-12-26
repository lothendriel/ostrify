import { describe, expect, it } from 'vitest';
import {
  highlightSearchTerms, matchesNormalizedText, matchesSearchQuery, normalizeSearchText, parseSearchQuery, scoreSearchItem,
} from './searchMatch';

const parse = parseSearchQuery;

describe('parseSearchQuery', () => {
  it('splits plain words and folds accents and punctuation', () => {
    const parsed = parse('  Café  AC/DC! ');
    expect(parsed.terms).toEqual(['cafe', 'ac', 'dc']);
    expect(parsed.freeTerms).toEqual(['cafe', 'ac', 'dc']);
    expect(parsed.apiTerm).toBe('cafe ac dc');
    expect(parsed.hasOperators).toBe(false);
    expect(parsed.excluded).toEqual([]);
  });

  it('keeps a quoted phrase together', () => {
    const parsed = parse('"dark matter" redux');
    expect(parsed.phrases).toEqual([['dark', 'matter']]);
    expect(parsed.terms).toEqual(['dark', 'matter', 'redux']);
    expect(parsed.apiTerm).toBe('dark matter redux');
    expect(parsed.hasOperators).toBe(true);
  });

  it('separates excluded words and phrases from the search text', () => {
    const parsed = parse('lofi -remix -"live version"');
    expect(parsed.terms).toEqual(['lofi']);
    expect(parsed.excluded).toEqual(['remix']);
    expect(parsed.excludedPhrases).toEqual([['live', 'version']]);
    expect(parsed.apiTerm).toBe('lofi');
  });

  it('moves field hints into their field and keeps them out of the free text', () => {
    const parsed = parse('artist:radiohead creep source:wavlake');
    expect(parsed.filters).toEqual({ artist: ['radiohead'], album: [], tag: [], source: ['wavlake'] });
    expect(parsed.terms).toEqual(['radiohead', 'creep', 'wavlake']);
    expect(parsed.freeTerms).toEqual(['creep']);
    expect(parsed.apiTerm).toBe('radiohead creep wavlake');
  });

  it('accepts a quoted field value and a negated field hint', () => {
    const quoted = parse('artist:"dark matter"');
    expect(quoted.filters.artist).toEqual(['dark matter']);
    expect(quoted.phrases).toEqual([]);

    const negated = parse('lofi -artist:remix');
    expect(negated.excluded).toEqual(['remix']);
    expect(negated.terms).toEqual(['lofi']);

    // A colon inside a quoted phrase is ordinary text, not a field hint.
    const literal = parse('"artist: the person"');
    expect(literal.filters.artist).toEqual([]);
    expect(literal.phrases).toEqual([['artist', 'the', 'person']]);
  });

  it('ignores a field hint with no value', () => {
    const parsed = parse('artist: lofi');
    expect(parsed.filters.artist).toEqual([]);
    expect(parsed.terms).toEqual(['lofi']);
  });

  it('has nothing searchable for an empty or exclusion-only query', () => {
    expect(parse('   ').terms).toEqual([]);
    expect(parse('-remix').terms).toEqual([]);
  });
});

describe('normalizeSearchText', () => {
  it('lowercases, strips accents, folds ampersands, and turns punctuation into spaces', () => {
    expect(normalizeSearchText('Beyoncé & Jay-Z')).toBe('beyonce and jay z');
    expect(normalizeSearchText('!!!')).toBe('');
  });
});

describe('matchesSearchQuery', () => {
  it('requires every term but lets them come from different fields', () => {
    const query = parse('radiohead creep');
    expect(matchesSearchQuery({ title: 'Creep', subtitle: 'Radiohead' }, query)).toBe(true);
    expect(matchesSearchQuery({ title: 'Creep', subtitle: 'Muse' }, query)).toBe(false);
  });

  it('rejects excluded words, including as a word prefix', () => {
    const query = parse('lofi -remix');
    expect(matchesSearchQuery({ title: 'Lo-fi Beats' }, query)).toBe(true);
    expect(matchesSearchQuery({ title: 'Lo-fi Beats', subtitle: 'Remixed' }, query)).toBe(false);
  });

  it('rejects excluded phrases', () => {
    const query = parse('jazz -"live version"');
    expect(matchesSearchQuery({ title: 'Jazz Live Version' }, query)).toBe(false);
    expect(matchesSearchQuery({ title: 'Jazz Live in Berlin' }, query)).toBe(true);
  });

  it('requires a quoted phrase to appear together in one field', () => {
    const query = parse('"dark matter"');
    expect(matchesSearchQuery({ title: 'Dark Matter' }, query)).toBe(true);
    expect(matchesSearchQuery({ title: 'The Matter of the Dark' }, query)).toBe(false);
    expect(matchesSearchQuery({ title: 'Dark', subtitle: 'Matter' }, query)).toBe(false);
  });

  it('constrains a field hint to the named field', () => {
    const artist = parse('artist:radiohead');
    expect(matchesSearchQuery({ title: 'Creep', subtitle: 'Radiohead' }, artist)).toBe(true);
    expect(matchesSearchQuery({ title: 'Radiohead Fan Club' }, artist)).toBe(false);
    expect(matchesSearchQuery({ title: 'Creep', subtitle: 'Muse' }, artist)).toBe(false);

    const source = parse('source:wavlake song');
    expect(matchesSearchQuery({ title: 'Song', source: 'wavlake' }, source)).toBe(true);
    expect(matchesSearchQuery({ title: 'Song', source: 'nostr' }, source)).toBe(false);

    const excluded = parse('creep -artist:remix');
    expect(matchesSearchQuery({ title: 'Creep', subtitle: 'Radiohead' }, excluded)).toBe(true);
    expect(matchesSearchQuery({ title: 'Creep', subtitle: 'DJ Remix' }, excluded)).toBe(false);
  });

  it('folds accents and punctuation when matching', () => {
    const query = parse('beyonce jay z');
    expect(matchesSearchQuery({ title: 'Crazy in Love', subtitle: 'Beyoncé & Jay-Z' }, query)).toBe(true);
    expect(matchesSearchQuery({ title: 'AC/DC', subtitle: 'Back' }, parse('acdc'))).toBe(true);
  });

  it('tolerates small typos for long terms only', () => {
    expect(matchesSearchQuery({ title: 'Creep', subtitle: 'Radiohead' }, parse('radiohed'))).toBe(true);
    expect(matchesSearchQuery({ title: 'Creep', subtitle: 'Radiohead' }, parse('cat'))).toBe(false);
  });

  it('ranks exact titles above longer titles and titles above other fields', () => {
    const query = parse('billie holiday');
    const exact = scoreSearchItem({ title: 'Billie Holiday' }, query);
    const longer = scoreSearchItem({ title: 'The Billie Holiday Story' }, query);
    const elsewhere = scoreSearchItem({ title: 'Strange Fruit', subtitle: 'Billie Holiday' }, query);
    expect(exact).not.toBeNull();
    expect(exact!).toBeGreaterThan(longer!);
    expect(longer!).toBeGreaterThan(elsewhere!);
  });
});

describe('matchesNormalizedText', () => {
  it('matches lyric lines by the free terms, honouring phrases and exclusions', () => {
    const line = normalizeSearchText('A fear of the dark matter in us');
    expect(matchesNormalizedText(line, parse('"dark matter"'))).toBe(true);
    expect(matchesNormalizedText(line, parse('"matter dark"'))).toBe(false);
    expect(matchesNormalizedText(line, parse('dark -fear'))).toBe(false);
    // Field hints carry no content for a lyric line.
    expect(matchesNormalizedText(line, parse('artist:radiohead'))).toBe(false);
  });
});

describe('highlightSearchTerms', () => {
  it('returns the included words in their original spelling without operators', () => {
    const terms = highlightSearchTerms('artist:Radiohead "dark matter" -remix');
    expect(terms).toContain('Radiohead');
    expect(terms).toContain('dark matter');
    expect(terms).toContain('radiohead');
    expect(terms.join(' ')).not.toMatch(/remix|artist:/);
  });
});
