import { describe, expect, it } from 'vitest';
import { buildCustomerQuote, customerQuoteText, decodeCustomerQuote, encodeCustomerQuote, validUntil } from './customerQuote';
import { calculateQuote, type QuoteOptions } from './pricing';
import { DEFAULT_SETTINGS, mergeSettings } from './settings';
import { brandVars, contrast } from './theme';

const opts: QuoteOptions = {
  materialId: 'pla',
  qualityId: 'standard',
  infillPercent: 20,
  supports: 'auto',
  quantity: 3,
  scalePercent: 100,
  units: 'mm',
  postProcessId: 'none',
  urgencyId: 'standard',
};

const geo = { volume: 8000, size: { x: 20, y: 20, z: 20 }, surfaceArea: 2400, supportColumnVolume: 0, watertight: true, badEdges: 0 };
const sliced = { grams: 12, filamentMm: 4000, printSeconds: 3600, firstLayerHeight: 0.2, slicer: 'PrusaSlicer-2.9.2' };

describe('customer quote', () => {
  const quote = calculateQuote(geo, opts, DEFAULT_SETTINGS, sliced);
  const cq = buildCustomerQuote(quote, opts, DEFAULT_SETTINGS, 'cube.stl', new Date(2026, 11, 18));

  it('shows the customer price lines and no costs', () => {
    expect(cq.no).toMatch(/^Q-261218-[0-9A-Z]{4}$/);
    expect(cq.total).toBeCloseTo(quote.total, 6);
    const sum = cq.lines.reduce((a, [, , amt]) => a + amt, 0);
    expect(sum).toBeCloseTo(quote.total, 6);
    expect(JSON.stringify(cq)).not.toMatch(/profit|labour|electric/i);
    expect(cq.lines[0][0]).toContain('3 parts');
    expect(validUntil(cq)).toBe('2027-01-01');
  });

  it('round-trips through a share link', async () => {
    const encoded = await encodeCustomerQuote(cq);
    expect(encoded.length).toBeLessThan(1200);
    expect(encoded).toMatch(/^[zj][A-Za-z0-9_-]+$/);
    expect(await decodeCustomerQuote(encoded)).toEqual(cq);
  });

  it('rejects broken links and cleans bad fields', async () => {
    await expect(decodeCustomerQuote('zAAAA')).rejects.toThrow();
    await expect(decodeCustomerQuote('x123')).rejects.toThrow();
    const evil = { ...cq, shop: { ...cq.shop, color: 'red;background:url(x)' }, qty: -5 };
    let bin = '';
    for (const b of new TextEncoder().encode(JSON.stringify(evil))) bin += String.fromCharCode(b);
    const encoded = 'j' + btoa(bin).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
    const back = await decodeCustomerQuote(encoded);
    expect(back.shop.color).toBe('#4f46e5');
    expect(back.qty).toBe(1);
  });

  it('copies as plain text', () => {
    const text = customerQuoteText(cq);
    expect(text).toContain('Model: cube.stl');
    expect(text).toContain('Total: ₹');
  });
});

describe('branding', () => {
  it('keeps brand text readable on light and dark backgrounds', () => {
    for (const hex of ['#4f46e5', '#facc15', '#22c55e', '#27272a', '#ffffff']) {
      const v = brandVars(hex);
      expect(contrast(v['--brand-text'], '#ffffff')).toBeGreaterThanOrEqual(4.5);
      expect(contrast(v['--brand-dark'], '#131316')).toBeGreaterThanOrEqual(4.5);
      expect(contrast(v['--brand-ink'], hex)).toBeGreaterThanOrEqual(3);
    }
  });

  it('drops invalid brand colours and logos from saved settings', () => {
    const s = mergeSettings({ brandColor: 'blue', logo: 'javascript:alert(1)', quoteValidDays: 30 });
    expect(s.brandColor).toBe(DEFAULT_SETTINGS.brandColor);
    expect(s.logo).toBe('');
    expect(s.quoteValidDays).toBe(30);
  });
});
