import { describe, expect, it } from 'vitest';
import { bech32 } from '@scure/base';
import {
  assertInvoiceAmount,
  decodeBolt11,
  invoiceCommitsTo,
  invoiceExpiresAt,
  isInvoiceExpired,
} from '@/lib/bolt11';
import { buildBolt11, sha256Hex } from '@/test/bolt11Fixture';

const HASH = 'aa'.repeat(32);
const PAYEE = `02${'11'.repeat(32)}`;
const NOW = 1_700_000_000;

describe('decodeBolt11', () => {
  it('reads the amount from the human-readable part', () => {
    expect(decodeBolt11(buildBolt11({ hrp: 'lnbc2500n' })).amountMsat).toBe(250_000);
    expect(decodeBolt11(buildBolt11({ hrp: 'lnbc1m' })).amountMsat).toBe(100_000_000);
    expect(decodeBolt11(buildBolt11({ hrp: 'lnbc10n' })).amountMsat).toBe(1_000);
    expect(decodeBolt11(buildBolt11({ hrp: 'lnbc1000p' })).amountMsat).toBe(100);
  });

  it('rejects pico-bitcoin amounts that are not whole millisatoshis', () => {
    expect(() => decodeBolt11(buildBolt11({ hrp: 'lnbc1p' }))).toThrow(/whole number of millisatoshis/);
  });

  it('treats an invoice with no amount as amountless', () => {
    expect(decodeBolt11(buildBolt11({ hrp: 'lnbc' })).amountMsat).toBeNull();
  });

  it('reads the network', () => {
    expect(decodeBolt11(buildBolt11({ hrp: 'lnbcrt1m' })).network).toBe('bcrt');
    expect(decodeBolt11(buildBolt11({ hrp: 'lntb1m' })).network).toBe('tb');
    expect(decodeBolt11(buildBolt11({ hrp: 'lntbs1m' })).network).toBe('tbs');
    expect(decodeBolt11(buildBolt11({ hrp: 'lnsb1m' })).network).toBe('sb');
  });

  it('accepts the lightning: scheme and uppercase invoices', () => {
    const invoice = buildBolt11({ hrp: 'lnbc2500n' });
    expect(decodeBolt11(`LIGHTNING:${invoice.toUpperCase()}`).amountMsat).toBe(250_000);
  });

  it('reads tagged fields and applies the default expiry', () => {
    const decoded = decodeBolt11(
      buildBolt11({ timestamp: NOW, paymentHash: HASH, description: 'Thanks', payee: PAYEE }),
    );
    expect(decoded).toMatchObject({
      timestamp: NOW,
      expiry: 3600,
      paymentHash: HASH,
      description: 'Thanks',
      payee: PAYEE,
    });
  });

  it('reads an explicit expiry and the description hash', () => {
    const decoded = decodeBolt11(buildBolt11({ expiry: 600, descriptionHash: HASH }));
    expect(decoded.expiry).toBe(600);
    expect(decoded.descriptionHash).toBe(HASH);
  });

  it('rejects strings that are not invoices', () => {
    expect(() => decodeBolt11('not-an-invoice')).toThrow(/missing "ln" prefix/);
    expect(() => decodeBolt11('lnbc2500n1qqqqqq')).toThrow();
  });

  it('rejects a tagged field that runs past the end of the invoice', () => {
    // Timestamp (7 words) + one field that claims 999 words, then the signature.
    const words = [0, 0, 0, 0, 0, 0, 0, 13, 31, 7, ...new Array<number>(104).fill(0)];
    const invoice = bech32.encode('lnbc1m', words, false);
    expect(() => decodeBolt11(invoice)).toThrow(/overruns/);
  });
});

describe('assertInvoiceAmount', () => {
  const invoice = buildBolt11({ timestamp: NOW, expiry: 3600, paymentHash: HASH });

  it('returns the decoded invoice when the amount matches', () => {
    const decoded = assertInvoiceAmount(invoice, 250_000, NOW + 10);
    expect(decoded.amountMsat).toBe(250_000);
    expect(decoded.paymentHash).toBe(HASH);
  });

  it('rejects an invoice for a different amount', () => {
    expect(() => assertInvoiceAmount(invoice, 100_000, NOW + 10)).toThrow(
      'Lightning service returned an invoice for 250 sats, but 100 sats was requested. Payment cancelled.',
    );
  });

  it('rejects an amountless invoice', () => {
    expect(() => assertInvoiceAmount(buildBolt11({ hrp: 'lnbc', timestamp: NOW }), 250_000, NOW + 10)).toThrow(
      /no amount/,
    );
  });

  it('rejects invoices for another network', () => {
    expect(() => assertInvoiceAmount(buildBolt11({ hrp: 'lntb2500u', timestamp: NOW }), 250_000, NOW + 10)).toThrow(
      /different Bitcoin network/,
    );
  });

  it('rejects an expired invoice and accepts one that has not expired yet', () => {
    expect(() => assertInvoiceAmount(invoice, 250_000, NOW + 3600)).toThrow('This invoice has expired. Create a new one to pay.');
    expect(assertInvoiceAmount(invoice, 250_000, NOW + 3599).amountMsat).toBe(250_000);
  });

  it('wraps unreadable invoices', () => {
    expect(() => assertInvoiceAmount('lightning:garbage', 250_000, NOW)).toThrow(/unreadable invoice/);
  });
});

describe('invoiceCommitsTo', () => {
  const metadata = '[["text/plain","Zap for alice"]]';
  const zapRequest = '{"kind":9734,"content":"hi"}';

  it('accepts a description hash that matches any candidate', () => {
    const decoded = decodeBolt11(buildBolt11({ descriptionHash: sha256Hex(zapRequest) }));
    expect(invoiceCommitsTo(decoded, [zapRequest, metadata])).toBe(true);
    const metadataDecoded = decodeBolt11(buildBolt11({ descriptionHash: sha256Hex(metadata) }));
    expect(invoiceCommitsTo(metadataDecoded, [zapRequest, metadata])).toBe(true);
  });

  it('rejects a description hash that matches no candidate', () => {
    const decoded = decodeBolt11(buildBolt11({ descriptionHash: sha256Hex('something else') }));
    expect(invoiceCommitsTo(decoded, [zapRequest, metadata])).toBe(false);
  });

  it('accepts invoices with a plain description and no hash', () => {
    const decoded = decodeBolt11(buildBolt11({ description: 'Thanks for the sats' }));
    expect(invoiceCommitsTo(decoded, [metadata])).toBe(true);
  });
});

describe('invoice expiry helpers', () => {
  const decoded = decodeBolt11(buildBolt11({ timestamp: NOW, expiry: 900 }));

  it('reports the expiry as Unix milliseconds', () => {
    expect(invoiceExpiresAt(decoded)).toBe((NOW + 900) * 1000);
  });

  it('is expired at and after the expiry time', () => {
    expect(isInvoiceExpired(decoded, (NOW + 899) * 1000)).toBe(false);
    expect(isInvoiceExpired(decoded, (NOW + 900) * 1000)).toBe(true);
  });
});
