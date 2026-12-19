import { fmtHours, fmtMoney, fmtNum, splitCents, type Quote, type QuoteOptions } from './pricing';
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
  /** Orders with several files: one row per file. */
  parts?: CustomerPart[];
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

/** One file in the order and the options it was priced with. */
export interface OrderItem {
  name: string;
  options: QuoteOptions;
}

export interface CustomerPart {
  name: string;
  detail: string;
  qty: number;
  /** This file's share of the total; null when the shop shows the total only. */
  price: number | null;
}

export function buildCustomerQuote(quote: Quote, items: OrderItem[], settings: ShopSettings, now = new Date()): CustomerQuote {
  const multi = items.length > 1;
  const options = items[0].options;
  const qty = quote.qty;
  const urgency = settings.urgency.find((u) => u.id === options.urgencyId);
  const money = (n: number) => fmtMoney(n, settings.currencySymbol);
  const describe = (i: number) => {
    const part = quote.parts[i];
    const o = items[i].options;
    const quality = QUALITY_PRESETS.find((q) => q.id === o.qualityId);
    const post = settings.postProcessing.find((p) => p.id === o.postProcessId);
    return { part, quality, post: post && post.minutesPerPart > 0 ? post : null, resin: part.material.process === 'resin' };
  };

  const specs: [string, string][] = [];
  let printingDetail: string;
  if (!multi) {
    const { part, quality, post, resin } = describe(0);
    specs.push(['Material', part.material.name], ['Quality', `${quality?.name ?? 'Custom'} · ${part.layerHeight} mm layers`]);
    if (!resin) specs.push(['Infill', `${options.infillPercent}%`]);
    specs.push(['Size', `${fmtNum(part.size.x, 1)} × ${fmtNum(part.size.y, 1)} × ${fmtNum(part.size.z, 1)} mm`]);
    specs.push(['Weight', `${fmtNum(part.gramsPerPart, part.gramsPerPart < 10 ? 1 : 0)} g${qty > 1 ? ' each' : ''}`]);
    specs.push(['Print time', fmtHours(quote.printHours)]);
    if (post) specs.push(['Finish', post.name]);
    printingDetail = [part.material.name, `${(quality?.name ?? 'custom').toLowerCase()} quality`, post ? post.name.toLowerCase() : ''].filter(Boolean).join(', ');
  } else {
    const materials = [...new Set(quote.parts.map((p) => p.material.name))];
    specs.push(['Files', String(items.length)], ['Parts', String(qty)], ['Material', materials.length > 2 ? `${materials.length} materials` : materials.join(', ')]);
    specs.push(['Weight', `${fmtNum(quote.totalGrams, 0)} g in total`], ['Print time', fmtHours(quote.printHours)]);
    printingDetail = `${items.length} files`;
  }
  if (urgency && urgency.multiplier !== 1) specs.push(['Turnaround', urgency.name]);

  const printing = quote.productionCost + quote.profit;
  let lines: [string, string, number][];
  if (settings.customerBreakdown === 'total') {
    lines = [];
  } else if (settings.customerBreakdown === 'full') {
    lines = [...itemisedLines(quote, items, settings), ...adjustmentLines(quote, options, settings)];
  } else {
    lines = [
      [`3D printing${qty > 1 ? ` · ${qty} parts` : ''}`, [printingDetail, qty > 1 && !multi ? `${money(printing / qty)} each` : ''].filter(Boolean).join(', '), printing],
      ...adjustmentLines(quote, options, settings),
    ];
  }
  lines = roundLines(lines, quote.total);

  let parts: CustomerPart[] | undefined;
  if (multi) {
    const prices = splitCents(quote.parts.map((p) => p.price), quote.total);
    parts = items.map((item, i) => {
      const { part, quality, post, resin } = describe(i);
      const detail = [
        part.material.name,
        `${(quality?.name ?? 'custom').toLowerCase()} quality`,
        resin ? '' : `${item.options.infillPercent}% infill`,
        post ? post.name.toLowerCase() : '',
        `${fmtNum(part.gramsPerPart, part.gramsPerPart < 10 ? 1 : 0)} g${part.qty > 1 ? ' each' : ''}`,
      ]
        .filter(Boolean)
        .join(' · ');
      return { name: item.name, detail, qty: part.qty, price: settings.customerBreakdown === 'total' ? null : prices[i] };
    });
  }

  const date = isoDate(now);
  const fingerprint = items.map((i) => `${i.name}:${JSON.stringify(i.options)}`).join('|');
  const no = `Q-${date.slice(2).replaceAll('-', '')}-${hash([fingerprint, quote.total.toFixed(2)].join('|')).slice(0, 4).toUpperCase()}`;

  return {
    v: 1,
    no,
    date,
    validDays: Math.max(0, Math.round(settings.quoteValidDays)),
    shop: { name: settings.shopName.trim(), contact: settings.shopContact.trim(), color: settings.brandColor },
    model: multi ? `${items.length} files` : items[0].name,
    specs,
    ...(parts ? { parts } : {}),
    qty,
    currency: settings.currencySymbol,
    lines,
    total: quote.total,
    perUnit: quote.perUnit,
    exact: quote.parts.every((p) => p.source === 'slicer' || p.material.process === 'resin'),
    notes: settings.quoteNotes.trim(),
  };
}

/**
 * The shop's cost lines in customer words, each with its share of the profit folded in,
 * so they add up to the printing price without showing costs or margin.
 */
function itemisedLines(quote: Quote, items: OrderItem[], settings: ShopSettings): [string, string, number][] {
  const markup = 1 + settings.profitMarginPercent / 100;
  const qty = quote.qty;
  const posts = [...new Set(items.map((i) => settings.postProcessing.find((p) => p.id === i.options.postProcessId)?.name).filter(Boolean))];
  const label: Record<string, [string, string]> = {
    machine: ['Printing', `${fmtHours(quote.printHours)} of printer time`],
    electricity: ['Electricity', `${fmtNum(quote.energyKwh, 2)} kWh`],
    labour: ['Setup & handling', `${fmtNum(quote.labourHours * 60, 0)} min of hands-on work`],
    consumables: ['Finishing supplies', posts.length === 1 ? posts[0]! : ''],
    failure: ['Reprint allowance', 'Covers prints that fail'],
  };
  return quote.lines.map((l) => {
    if (l.key.startsWith('material-')) {
      const id = l.key.slice('material-'.length);
      const grams = quote.parts.reduce((a, p) => a + (p.material.id === id ? p.totalGrams : 0), 0);
      return [`Material · ${l.label}`, `${fmtNum(grams, grams < 10 ? 1 : 0)} g${qty > 1 ? ` for ${qty} parts` : ''}`, l.amount * markup];
    }
    const [name, detail] = label[l.key] ?? [l.label, ''];
    return [name, detail, l.amount * markup];
  });
}

/** Whole cents per line, adding up exactly to the printed total. */
function roundLines(lines: [string, string, number][], total: number): [string, string, number][] {
  const amounts = splitCents(lines.map(([, , a]) => a), total);
  return lines.map(([l, d], i) => [l, d, amounts[i]]);
}

/** Surcharge, discount, minimum order and tax: shown in both the short and full breakdowns. */
export function adjustmentLines(quote: Quote, options: QuoteOptions, settings: ShopSettings): [string, string, number][] {
  const money = (n: number) => fmtMoney(n, settings.currencySymbol);
  const urgency = settings.urgency.find((u) => u.id === options.urgencyId);
  const lines: [string, string, number][] = [];
  if (quote.urgencySurcharge > 0) lines.push([urgency?.name ?? 'Express', 'Faster turnaround', quote.urgencySurcharge]);
  if (quote.discount > 0) lines.push(['Quantity discount', `${quote.discountPercent}% off`, -quote.discount]);
  if (quote.minimumOrderTopUp > 0) lines.push(['Minimum order', `Orders start at ${money(settings.minimumOrder)}`, quote.minimumOrderTopUp]);
  if (quote.tax > 0) lines.push([`Tax (${settings.taxPercent}%)`, '', quote.tax]);
  return lines;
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
    ...(cq.parts?.length ? ['', ...cq.parts.map((p) => `${p.qty} × ${p.name}${p.price !== null ? `: ${money(p.price)}` : ''}`)] : []),
    '',
    ...cq.lines.map(([label, , amount]) => `${label}: ${amount < 0 ? '−' : ''}${money(Math.abs(amount))}`),
    `Total: ${money(cq.total)}${cq.qty > 1 && !cq.parts ? ` (${money(cq.perUnit)} each)` : ''}`,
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
    ...(Array.isArray(o.parts)
      ? {
          parts: o.parts
            .filter((p): p is Record<string, unknown> => !!p && typeof p === 'object')
            .slice(0, 100)
            .map((p) => ({ name: str(p.name, 200), detail: str(p.detail, 200), qty: Math.max(1, Math.round(num(p.qty))), price: p.price === null ? null : num(p.price) })),
        }
      : {}),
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
