import { describe, it, expect } from 'vitest';
import { parseLyrics, lyricsFromContent, activeLyricIndex, formatLyricTime } from '@/lib/lyrics';

describe('parseLyrics', () => {
  it('parses the synced LRC used by the Synced Lyrics Test track', () => {
    const r = parseLyrics('[00:00.00] First line sung\n[00:05.00] Second line sung\n[00:10.00] Third line sung');
    expect(r.synced).toBe(true);
    expect(r.lines).toEqual([
      { time: 0, text: 'First line sung' },
      { time: 5, text: 'Second line sung' },
      { time: 10, text: 'Third line sung' },
    ]);
  });

  it('applies the [offset] header to every line', () => {
    const r = parseLyrics('[offset:500]\n[00:10.00] Hi');
    expect(r.lines[0].time).toBeCloseTo(9.5);
  });

  it('ignores metadata headers before the first timestamp', () => {
    const r = parseLyrics('[ar:Artist]\n[ti:Song]\n[00:10.00] Hi');
    expect(r.synced).toBe(true);
    expect(r.lines).toEqual([{ time: 10, text: 'Hi' }]);
  });

  it('parses SRT cues', () => {
    const r = parseLyrics('1\n00:00:01,000 --> 00:00:03,000\nHello\n\n2\n00:00:04,500 --> 00:00:06,000\nWorld');
    expect(r.lines).toEqual([{ time: 1, text: 'Hello' }, { time: 4.5, text: 'World' }]);
  });

  it('keeps plain text as unsynced lines and never interprets HTML', () => {
    expect(parseLyrics('Line 1\n\n\n\nLine 2').lines.map((l) => l.text)).toEqual(['Line 1', '', 'Line 2']);
    expect(parseLyrics('<script>alert(1)</script>').lines).toEqual([]);
  });
});

describe('lyricsFromContent', () => {
  it('accepts content with two or more section labels as plain lyrics', () => {
    const r = lyricsFromContent('[Chorus]\nFudge frick freak\n\n[Verse 1]\nSome words here');
    expect(r?.synced).toBe(false);
    expect(r?.lines.map((l) => l.text)).toEqual(['[Chorus]', 'Fudge frick freak', '', '[Verse 1]', 'Some words here']);
  });

  it('rejects descriptions and credits without section labels', () => {
    expect(lyricsFromContent('A new single about things. Out now on all platforms.')).toBeUndefined();
    expect(lyricsFromContent('Produced by Someone. Mixed at Somewhere.')).toBeUndefined();
  });

  it('rejects content with only one section label', () => {
    expect(lyricsFromContent('[Chorus]\nJust one label, then a description of the track.')).toBeUndefined();
  });

  it('ignores bracketed text that is not a section label', () => {
    expect(lyricsFromContent('[Remix by DJ X]\nSee [note] in the sleeve\n[Link]')).toBeUndefined();
  });

  it('returns nothing for empty content', () => {
    expect(lyricsFromContent('')).toBeUndefined();
    expect(lyricsFromContent('   \n  ')).toBeUndefined();
  });
});

describe('activeLyricIndex', () => {
  it('finds the line for a playback position', () => {
    const lines = [{ time: 5, text: 'a' }, { time: 10, text: 'b' }];
    expect(activeLyricIndex(lines, 0)).toBe(-1);
    expect(activeLyricIndex(lines, 5)).toBe(0);
    expect(activeLyricIndex(lines, 99)).toBe(1);
  });
});

describe('formatLyricTime', () => {
  it('formats seconds as m:ss.cc', () => {
    expect(formatLyricTime(75.5)).toBe('1:15.50');
    expect(formatLyricTime(undefined)).toBe('');
  });
});
