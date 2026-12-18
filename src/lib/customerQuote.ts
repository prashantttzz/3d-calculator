import { fmtHours, fmtMoney, fmtNum, type Quote, type QuoteOptions } from './pricing';
import { isHexColor, QUALITY_PRESETS, type ShopSettings } from './settings';

/**
 * What the customer sees: a self-contained snapshot of a quote.
 * Used for the printable PDF, the share link and "copy as text".
 * Contains no costs, margins or settings.
 */
export interface CustomerQuote {
  v: 1;
  /** Quote number, e.g. Q-261218-K4F2 */
  no: string;
  /** Issue date, YYYY-MM-DD */
  date: string;
  validDays: number;
  shop: { name: string; contact: string; color: string };
  model: string;
  /** Label/value pairs: material, quality, size… */
  specs: [string, string][];
  qty: number;
  currency: string;
  /** Label, detail, amount */
  lines: [string, string, number][];
  total: number;
  perUnit: number;
  /** True when it came from the slicer, false for an estimate. */
  exact: boolean;
  notes: string;
}

export function buildCustomerQuote(quote: Quote, options: QuoteOptions, settings: ShopSettings, modelName: string, now = new Date()): CustomerQuote {
  const qty = Math.max(1, Math.floor(options.quantity));
  const isResin = quote.material.process === 'resin';
  const quality = QUALITY_PRESETS.find((q) => q.id === options.qualityId);
  const post = settings.postProcessing.find((p) => p.id === options.postProcessId);
  const urgency = settings.urgency.find((u) => u.id === options.urgencyId);
  const money = (n: number) => fmtMoney(n, settings.currencySymbol);
  const hasFinish = !!post && post.minutesPerPart > 0;

  const specs: [string, string][] = [
    ['Material', quote.material.name],
    ['Quality', `${quality?.name ?? 'Custom'} · ${quote.layerHeight} mm layers`],
  ];
  if (!isResin) specs.push(['Infill', `${options.infillPercent}%`]);
  specs.push(['Size', `${fmtNum(quote.size.x, 1)} × ${fmtNum(quote.size.y, 1)} × ${fmtNum(quote.size.z, 1)} mm`]);
  specs.push(['Weight', `${fmtNum(quote.gramsPerPart, quote.gramsPerPart < 10 ? 1 : 0)} g${qty > 1 ? ' each' : ''}`]);
  specs.push(['Print time', fmtHours(quote.printHours)]);
  if (hasFinish) specs.push(['Finish', post.name]);
  if (urgency && urgency.multiplier !== 1) specs.push(['Turnaround', urgency.name]);

  const printing = quote.productionCost + quote.profit;
  const lines: [string, string, number][] = [
    [
      `3D printing${qty > 1 ? ` · ${qty} parts` : ''}`,
      [quote.material.name, `${(quality?.name ?? 'custom').toLowerCase()} quality`, hasFinish ? post.name.toLowerCase() : '', qty > 1 ? `${money(printing / qty)} each` : '']
        .filter(Boolean)
        .join(', '),
      printing,
    ],
  ];
  if (quote.urgencySurcharge > 0) lines.push([urgency?.name ?? 'Express', 'Faster turnaround', quote.urgencySurcharge]);
  if (quote.discount > 0) lines.push(['Quantity discount', `${quote.discountPercent}% off`, -quote.discount]);
  if (quote.minimumOrderTopUp > 0) lines.push(['Minimum order', `Orders start at ${money(settings.minimumOrder)}`, quote.minimumOrderTopUp]);
  if (quote.tax > 0) lines.push([`Tax (${settings.taxPercent}%)`, '', quote.tax]);

  const date = isoDate(now);
  const no = `Q-${date.slice(2).replaceAll('-', '')}-${hash([modelName, JSON.stringify(options), quote.total.toFixed(2)].join('|')).slice(0, 4).toUpperCase()}`;

  return {
    v: 1,
    no,
    date,
    validDays: Math.max(0, Math.round(settings.quoteValidDays)),
    shop: { name: settings.shopName.trim(), contact: settings.shopContact.trim(), color: settings.brandColor },
    model: modelName,
    specs,
    qty,
    currency: settings.currencySymbol,
    lines,
    total: quote.total,
    perUnit: quote.perUnit,
    exact: quote.source === 'slicer' || isResin,
    notes: settings.quoteNotes.trim(),
  };
}

export function validUntil(cq: CustomerQuote): string | null {
  if (!cq.validDays) return null;
  const d = new Date(`${cq.date}T12:00:00`);
  d.setDate(d.getDate() + cq.validDays);
  return isoDate(d);
}

export function fmtDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Plain-text version for WhatsApp, email or chat. */
export function customerQuoteText(cq: CustomerQuote, link?: string): string {
  const money = (n: number) => fmtMoney(n, cq.currency);
  const until = validUntil(cq);
  return [
    `Quote ${cq.no}${cq.shop.name ? ` · ${cq.shop.name}` : ''}`,
    `Model: ${cq.model}`,
    ...cq.specs.map(([k, v]) => `${k}: ${v}`),
    '',
    ...cq.lines.map(([label, , amount]) => `${label}: ${amount < 0 ? '−' : ''}${money(Math.abs(amount))}`),
    `Total: ${money(cq.total)}${cq.qty > 1 ? ` (${money(cq.perUnit)} each)` : ''}`,
    until ? `Valid until ${fmtDate(until)}` : '',
    link ? `\n${link}` : '',
  ]
    .filter((l, i, a) => l !== '' || a[i - 1] !== '')
    .join('\n');
}

// ---- Share links: #/q/<data> ----------------------------------------------------------

export async function encodeCustomerQuote(cq: CustomerQuote): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(cq));
  if (typeof CompressionStream === 'function') {
    try {
      const packed = await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer();
      return `z${toBase64Url(new Uint8Array(packed))}`;
    } catch {
      /* fall through to plain */
    }
  }
  return `j${toBase64Url(bytes)}`;
}

export async function decodeCustomerQuote(data: string): Promise<CustomerQuote> {
  const kind = data[0];
  const bytes = fromBase64Url(data.slice(1));
  let json: string;
  if (kind === 'z') {
    if (typeof DecompressionStream !== 'function') throw new Error('This browser is too old to open quote links.');
    const out = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
    json = new TextDecoder().decode(out);
  } else if (kind === 'j') {
    json = new TextDecoder().decode(bytes);
  } else {
    throw new Error('bad prefix');
  }
  return sanitize(JSON.parse(json));
}

export function shareUrl(encoded: string): string {
  return `${window.location.origin}${window.location.pathname}#/q/${encoded}`;
}

/** Links come from anywhere: keep only well-formed fields. */
function sanitize(x: unknown): CustomerQuote {
  if (!x || typeof x !== 'object') throw new Error('not an object');
  const o = x as Record<string, unknown>;
  const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const shop = (o.shop && typeof o.shop === 'object' ? o.shop : {}) as Record<string, unknown>;
  const pairs = (v: unknown, n: number) => (Array.isArray(v) ? v.filter((p) => Array.isArray(p)).slice(0, 20) : []).map((p) => p.slice(0, n));
  if (o.v !== 1 || typeof o.total !== 'number') throw new Error('unknown version');
  return {
    v: 1,
    no: str(o.no, 40),
    date: /^\d{4}-\d{2}-\d{2}$/.test(str(o.date)) ? str(o.date) : isoDate(new Date()),
    validDays: Math.max(0, Math.min(3650, Math.round(num(o.validDays)))),
    shop: { name: str(shop.name, 80), contact: str(shop.contact, 160), color: isHexColor(shop.color) ? shop.color : '#4f46e5' },
    model: str(o.model, 200),
    specs: pairs(o.specs, 2).map(([k, v]) => [str(k, 40), str(v, 120)]),
    qty: Math.max(1, Math.round(num(o.qty))),
    currency: str(o.currency, 4),
    lines: pairs(o.lines, 3).map(([l, d, a]) => [str(l, 80), str(d, 160), num(a)]),
    total: num(o.total),
    perUnit: num(o.perUnit),
    exact: o.exact === true,
    notes: str(o.notes, 600),
  };
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replaceAll('-', '+').replaceAll('_', '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (h * 33) ^ s.charCodeAt(i);
  return (h >>> 0).toString(36).padStart(4, '0');
}
