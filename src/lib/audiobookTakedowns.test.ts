import { describe, expect, it } from 'vitest';
import { getEventHash } from 'nostr-tools';
import { audiobookReportFromRumor, audiobookReportRumorFields } from '@/lib/audiobookTakedowns';
import type { Rumor } from '@/lib/wrapLedger';

const PUBKEY = 'a'.repeat(64);
const REPORTER = 'b'.repeat(64);
const CATALOG_ID = `${PUBKEY}_book-1`;

function rumor(fields: { content: string; tags: string[][] }, pubkey = REPORTER): Rumor {
  const unsigned = { kind: 14, pubkey, created_at: 1000, content: fields.content, tags: fields.tags };
  return { ...unsigned, id: getEventHash(unsigned) };
}

describe('audiobookReportRumorFields', () => {
  it('builds a private rumor with no public publisher tag', () => {
    const { content, tags } = audiobookReportRumorFields(CATALOG_ID, 'This book infringes my copyright.');
    expect(content).toBe('This book infringes my copyright.');
    expect(tags).toContainEqual(['ostrify-audiobook-report-v1']);
    expect(tags).toContainEqual(['book', CATALOG_ID]);
    expect(tags).toContainEqual(['L', 'ostrify']);
    expect(tags).toContainEqual(['l', 'audiobook-report', 'ostrify']);
    // No 'p' tag naming the publisher.
    expect(tags.some(([name]) => name === 'p')).toBe(false);
  });

  it('rejects invalid catalog IDs and empty reasons', () => {
    expect(() => audiobookReportRumorFields('not-a-catalog-id', 'reason')).toThrow('can’t be reported');
    expect(() => audiobookReportRumorFields(CATALOG_ID, '   ')).toThrow('Describe the problem');
  });

  it('rejects reasons over the length limit', () => {
    expect(() => audiobookReportRumorFields(CATALOG_ID, 'x'.repeat(1001))).toThrow('under 1000');
  });
});

describe('audiobookReportFromRumor', () => {
  it('parses a valid report rumor', () => {
    const fields = audiobookReportRumorFields(CATALOG_ID, 'Copyright violation.');
    const r = rumor(fields);
    const report = audiobookReportFromRumor(r);
    expect(report).toBeDefined();
    expect(report?.catalogId).toBe(CATALOG_ID);
    expect(report?.reporter).toBe(REPORTER);
    expect(report?.reason).toBe('Copyright violation.');
  });

  it('rejects rumors without the report tag', () => {
    const r = rumor({ content: 'hello', tags: [['p', PUBKEY]] });
    expect(audiobookReportFromRumor(r)).toBeUndefined();
  });

  it('rejects wrong kind', () => {
    const fields = audiobookReportRumorFields(CATALOG_ID, 'reason');
    const r = { ...rumor(fields), kind: 1 };
    expect(audiobookReportFromRumor(r)).toBeUndefined();
  });

  it('rejects invalid catalog ID in tag', () => {
    const r = rumor({ content: 'reason', tags: [['ostrify-audiobook-report-v1'], ['book', 'bad-id']] });
    expect(audiobookReportFromRumor(r)).toBeUndefined();
  });
});
