import type { Vec3 } from './geometry';

export type Process = 'fdm' | 'resin';

export interface Material {
  id: string;
  name: string;
  process: Process;
  /** g/cm³ */
  density: number;
  /** Price per gram of filament / resin. */
  pricePerGram: number;
  /** FDM: the most plastic the hot end can melt for this material, mm³/s (TPU ≈ 3, PLA ≈ 15). */
  maxFlow: number;
  /** Multiplier on printer power draw (hot bed/enclosure for ABS etc.). */
  powerFactor: number;
  /** Preview colour */
  color: string;
}

export interface Option {
  id: string;
  name: string;
}

export interface PostProcessOption extends Option {
  /** Extra hands-on minutes per part. */
  minutesPerPart: number;
  /** Consumables (sandpaper, primer, paint…) per part. */
  materialCostPerPart: number;
}

export interface UrgencyOption extends Option {
  /** 1 = normal price, 1.3 = +30 % */
  multiplier: number;
}

export interface QuantityDiscount {
  minQty: number;
  percent: number;
}

interface ProcessSettings {
  printerWatts: number;
  /** Depreciation + maintenance per printing hour. */
  machineCostPerHour: number;
  buildVolume: Vec3;
  /** Removing from plate, support removal / washing & curing, packing. */
  handlingMinutesPerPart: number;
  /** Supports are this fraction solid. */
  supportDensity: number;
}

export interface FdmSettings extends ProcessSettings {
  /** The most plastic the hot end can melt, mm³/s. The slicer uses the lower of this and the material's max flow. */
  maxFlow: number;
  /** How far the printer's real print time is from the slicer's estimate (+10 = takes 10 % longer). */
  timeAdjustPercent: number;
  lineWidth: number;
  wallCount: number;
  /** Average print speed, mm/s */
  printSpeed: number;
  /** Extra time for travel, retraction, acceleration (1.3 = +30 %). */
  travelOverhead: number;
  heatupMinutes: number;
}

export interface ResinSettings extends ProcessSettings {
  /** Exposure + lift time per layer. */
  secondsPerLayer: number;
  /** How much of the plate area can be filled with parts (0–1). */
  plateUsage: number;
}

export interface SlicerProfile {
  name: string;
  ini: string;
}

/** How much of the price the customer sees on quotes, PDFs and share links. */
export type CustomerBreakdown = 'total' | 'summary' | 'full';
export const CUSTOMER_BREAKDOWNS: CustomerBreakdown[] = ['total', 'summary', 'full'];

export interface ShopSettings {
  shopName: string;
  /** Phone, email or address line printed on customer quotes. */
  shopContact: string;
  /** Small logo as a data: URL ('' = none). */
  logo: string;
  /** Accent colour for the app and printed quotes, #rrggbb. */
  brandColor: string;
  /** How many days a customer quote stays valid. */
  quoteValidDays: number;
  /** Terms printed at the bottom of customer quotes. */
  quoteNotes: string;
  customerBreakdown: CustomerBreakdown;
  /** Your own PrusaSlicer config; null = the server's built-in profile. */
  slicerProfile: SlicerProfile | null;
  currencySymbol: string;
  labourRatePerHour: number;
  /** Per job: slicing, file checks, bed prep. */
  setupMinutesPerJob: number;
  electricityPricePerKwh: number;
  /** Purge, brim, skirt, spillage. */
  wastePercent: number;
  /** Buffer for failed prints, charged on machine + material + power. */
  failureRiskPercent: number;
  profitMarginPercent: number;
  taxPercent: number;
  minimumOrder: number;
  overhangAngle: number;
  fdm: FdmSettings;
  resin: ResinSettings;
  materials: Material[];
  postProcessing: PostProcessOption[];
  urgency: UrgencyOption[];
  quantityDiscounts: QuantityDiscount[];
}

export interface QualityPreset extends Option {
  fdmLayerHeight: number;
  resinLayerHeight: number;
  hint: string;
}

export const QUALITY_PRESETS: QualityPreset[] = [
  { id: 'draft', name: 'Draft', fdmLayerHeight: 0.28, resinLayerHeight: 0.1, hint: 'Fast, visible layer lines' },
  { id: 'standard', name: 'Standard', fdmLayerHeight: 0.2, resinLayerHeight: 0.05, hint: 'Good for most parts' },
  { id: 'fine', name: 'Fine', fdmLayerHeight: 0.12, resinLayerHeight: 0.03, hint: 'Smooth surface, slower' },
];

export const DEFAULT_SETTINGS: ShopSettings = {
  shopName: 'My print shop',
  shopContact: '',
  logo: '',
  brandColor: '#4f46e5',
  quoteValidDays: 14,
  quoteNotes: 'Prices include material, printing and handling. Colours may vary slightly between batches.',
  customerBreakdown: 'summary',
  slicerProfile: null,
  currencySymbol: '₹',
  labourRatePerHour: 300,
  setupMinutesPerJob: 15,
  electricityPricePerKwh: 8,
  wastePercent: 3,
  failureRiskPercent: 10,
  profitMarginPercent: 30,
  taxPercent: 0,
  minimumOrder: 200,
  overhangAngle: 50,
  fdm: {
    printerWatts: 150,
    machineCostPerHour: 15,
    buildVolume: { x: 256, y: 256, z: 256 },
    handlingMinutesPerPart: 5,
    supportDensity: 0.15,
    maxFlow: 15,
    timeAdjustPercent: 0,
    lineWidth: 0.45,
    wallCount: 3,
    printSpeed: 60,
    travelOverhead: 1.3,
    heatupMinutes: 5,
  },
  resin: {
    printerWatts: 70,
    machineCostPerHour: 20,
    buildVolume: { x: 218, y: 123, z: 250 },
    handlingMinutesPerPart: 12,
    supportDensity: 0.06,
    secondsPerLayer: 9,
    plateUsage: 0.6,
  },
  materials: [
    { id: 'pla', name: 'PLA', process: 'fdm', density: 1.24, pricePerGram: 1.1, maxFlow: 15, powerFactor: 1, color: '#e8743b' },
    { id: 'petg', name: 'PETG', process: 'fdm', density: 1.27, pricePerGram: 1.3, maxFlow: 10, powerFactor: 1.1, color: '#3b8fe8' },
    { id: 'abs', name: 'ABS', process: 'fdm', density: 1.04, pricePerGram: 1.25, maxFlow: 12, powerFactor: 1.4, color: '#d8d4cc' },
    { id: 'asa', name: 'ASA (UV resistant)', process: 'fdm', density: 1.07, pricePerGram: 1.7, maxFlow: 12, powerFactor: 1.4, color: '#4a4a4a' },
    { id: 'tpu', name: 'TPU (flexible)', process: 'fdm', density: 1.21, pricePerGram: 2, maxFlow: 3.5, powerFactor: 1, color: '#2bb673' },
    { id: 'pla-cf', name: 'PLA Carbon Fibre', process: 'fdm', density: 1.3, pricePerGram: 2.6, maxFlow: 12, powerFactor: 1, color: '#2d2d2d' },
    { id: 'nylon', name: 'Nylon (PA)', process: 'fdm', density: 1.14, pricePerGram: 3.5, maxFlow: 8, powerFactor: 1.5, color: '#f2efe6' },
    { id: 'resin-std', name: 'Standard resin', process: 'resin', density: 1.15, pricePerGram: 2.5, maxFlow: 15, powerFactor: 1, color: '#9aa3ad' },
    { id: 'resin-tough', name: 'Tough / ABS-like resin', process: 'resin', density: 1.12, pricePerGram: 3.8, maxFlow: 15, powerFactor: 1, color: '#c9b79c' },
  ],
  postProcessing: [
    { id: 'none', name: 'As printed (supports removed)', minutesPerPart: 0, materialCostPerPart: 0 },
    { id: 'sanded', name: 'Sanded smooth', minutesPerPart: 20, materialCostPerPart: 10 },
    { id: 'painted', name: 'Primed & painted', minutesPerPart: 60, materialCostPerPart: 60 },
  ],
  urgency: [
    { id: 'standard', name: 'Standard queue', multiplier: 1 },
    { id: 'express', name: 'Express (next in line)', multiplier: 1.3 },
  ],
  quantityDiscounts: [
    { minQty: 5, percent: 5 },
    { minQty: 10, percent: 10 },
    { minQty: 25, percent: 15 },
  ],
};

const STORAGE_KEY = 'print-quote:settings:v1';

/** Deep-merge saved settings over the defaults so new fields added later get defaults. */
export function mergeSettings(saved: unknown): ShopSettings {
  if (!saved || typeof saved !== 'object') return structuredClone(DEFAULT_SETTINGS);
  const s = saved as Partial<ShopSettings>;
  const d = DEFAULT_SETTINGS;
  const merged: ShopSettings = {
    ...structuredClone(d),
    ...pickPrimitives(s, d),
    fdm: { ...d.fdm, ...(s.fdm ?? {}), buildVolume: { ...d.fdm.buildVolume, ...(s.fdm?.buildVolume ?? {}) } },
    resin: { ...d.resin, ...(s.resin ?? {}), buildVolume: { ...d.resin.buildVolume, ...(s.resin?.buildVolume ?? {}) } },
    slicerProfile: s.slicerProfile && typeof s.slicerProfile.ini === 'string' ? { name: String(s.slicerProfile.name || 'My profile'), ini: s.slicerProfile.ini } : null,
    materials: Array.isArray(s.materials) && s.materials.length ? s.materials.map(migrateMaterial) : structuredClone(d.materials),
    postProcessing: Array.isArray(s.postProcessing) && s.postProcessing.length ? s.postProcessing : structuredClone(d.postProcessing),
    urgency: Array.isArray(s.urgency) && s.urgency.length ? s.urgency : structuredClone(d.urgency),
    quantityDiscounts: Array.isArray(s.quantityDiscounts) ? s.quantityDiscounts : structuredClone(d.quantityDiscounts),
  };
  if (!isHexColor(merged.brandColor)) merged.brandColor = d.brandColor;
  if (!CUSTOMER_BREAKDOWNS.includes(merged.customerBreakdown)) merged.customerBreakdown = d.customerBreakdown;
  merged.fdm.maxFlow = finiteOr(merged.fdm.maxFlow, d.fdm.maxFlow);
  merged.fdm.timeAdjustPercent = finiteOr(merged.fdm.timeAdjustPercent, 0);
  if (merged.logo && !/^data:image\/(png|jpeg|webp|svg\+xml);base64,/.test(merged.logo)) merged.logo = '';
  return merged;
}

export function isHexColor(v: unknown): v is string {
  return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
}

type SavedMaterial = Material & { speedFactor?: number; pricePerKg?: number };

/** Older saves: speedFactor instead of maxFlow, price per kg instead of per gram. */
function migrateMaterial(m: SavedMaterial): Material {
  const { speedFactor, pricePerKg, ...rest } = m;
  const known = DEFAULT_SETTINGS.materials.find((d) => d.id === m.id);
  const maxFlow = isFiniteNum(m.maxFlow) ? m.maxFlow : (known?.maxFlow ?? Math.round(15 * (speedFactor ?? 1) * 10) / 10);
  const pricePerGram = isFiniteNum(m.pricePerGram) ? m.pricePerGram : isFiniteNum(pricePerKg) ? pricePerKg / 1000 : (known?.pricePerGram ?? 1);
  return { ...rest, maxFlow, pricePerGram };
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function finiteOr(v: unknown, fallback: number): number {
  return isFiniteNum(v) ? v : fallback;
}

function pickPrimitives(s: Partial<ShopSettings>, d: ShopSettings): Partial<ShopSettings> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(d) as (keyof ShopSettings)[]) {
    const dv = d[key];
    const sv = s[key];
    if ((typeof dv === 'number' && typeof sv === 'number' && Number.isFinite(sv)) || (typeof dv === 'string' && typeof sv === 'string')) {
      out[key] = sv;
    }
  }
  return out as Partial<ShopSettings>;
}

export function loadSettings(): ShopSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return mergeSettings(raw ? JSON.parse(raw) : null);
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

export function saveSettings(settings: ShopSettings): boolean {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}
