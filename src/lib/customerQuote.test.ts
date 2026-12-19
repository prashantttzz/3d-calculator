import { describe, expect, it } from 'vitest';
import { buildCustomerQuote, customerQuoteText, decodeCustomerQuote, encodeCustomerQuote, validUntil } from './customerQuote';
import { calculateOrder, calculateQuote, type QuoteOptions } from './pricing';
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
  const cq = buildCustomerQuote(quote, [{ name: 'cube.stl', options: opts }], DEFAULT_SETTINGS, new Date(2026, 11, 18));

  it('shows the customer price lines and no costs', () => {
    expect(cq.no).toMatch(/^Q-261218-[0-9A-Z]{4}$/);
    expect(cq.total).toBeCloseTo(quote.total, 6);
    const sum = cq.lines.reduce((a, [, , amt]) => a + amt, 0);
    expect(sum).toBeCloseTo(quote.total, 2);
    expect(JSON.stringify(cq)).not.toMatch(/profit|labour|electric/i);
    expect(cq.lines[0][0]).toContain('3 parts');
    expect(validUntil(cq)).toBe('2027-01-01');
  });

  it('can show only the total', () => {
    const only = buildCustomerQuote(quote, [{ name: 'cube.stl', options: opts }], { ...DEFAULT_SETTINGS, customerBreakdown: 'total' });
    expect(only.lines).toEqual([]);
    expect(only.total).toBeCloseTo(quote.total, 6);
    expect(customerQuoteText(only)).toContain('Total:');
  });

  it('itemises the full breakdown with the margin folded in', () => {
    const s = { ...DEFAULT_SETTINGS, customerBreakdown: 'full' as const, taxPercent: 18 };
    const q = calculateQuote(geo, { ...opts, quantity: 1 }, s, sliced);
    const full = buildCustomerQuote(q, [{ name: 'cube.stl', options: { ...opts, quantity: 1 } }], s);
    const labels = full.lines.map(([l]) => l);
    expect(labels).toEqual(expect.arrayContaining(['Material · PLA', 'Printing', 'Electricity', 'Setup & handling', 'Tax (18%)']));
    expect(full.lines.reduce((a, [, , amt]) => a + amt, 0)).toBeCloseTo(q.total, 2);
    // What the customer can add up on paper matches the printed total to the cent.
    const cents = full.lines.reduce((a, [, , amt]) => a + Math.round(amt * 100), 0);
    expect(cents).toBe(Math.round(q.total * 100));
    expect(JSON.stringify(full)).not.toMatch(/profit|\/kg|\/g|\/h/i);
  });

  it('lists each file of a multi-file order', async () => {
    const items = [
      { name: 'base.stl', options: { ...opts, quantity: 2 } },
      { name: 'lid.stl', options: { ...opts, quantity: 1, materialId: 'petg' } },
    ];
    const order = calculateOrder(items.map((i) => ({ geo, options: i.options, sliced, name: i.name })), DEFAULT_SETTINGS, 'standard');
    const multi = buildCustomerQuote(order, items, DEFAULT_SETTINGS);
    expect(multi.model).toBe('2 files');
    expect(multi.parts?.map((p) => [p.name, p.qty])).toEqual([['base.stl', 2], ['lid.stl', 1]]);
    expect(multi.parts!.reduce((a, p) => a + Math.round(p.price! * 100), 0)).toBe(Math.round(order.total * 100));
    expect(multi.specs).toContainEqual(['Parts', '3']);
    expect(customerQuoteText(multi)).toContain('2 × base.stl: ₹');
    expect(await decodeCustomerQuote(await encodeCustomerQuote(multi))).toEqual(multi);
    const hidden = buildCustomerQuote(order, items, { ...DEFAULT_SETTINGS, customerBreakdown: 'total' });
    expect(hidden.parts!.every((p) => p.price === null)).toBe(true);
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
