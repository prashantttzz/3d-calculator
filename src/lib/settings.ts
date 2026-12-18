import type { Vec3 } from './geometry';

export type Process = 'fdm' | 'resin';

export interface Material {
  id: string;
  name: string;
  process: Process;
  /** g/cm³ */
  density: number;
  /** price per kg of filament / resin */
  pricePerKg: number;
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
    { id: 'pla', name: 'PLA', process: 'fdm', density: 1.24, pricePerKg: 1100, maxFlow: 15, powerFactor: 1, color: '#e8743b' },
    { id: 'petg', name: 'PETG', process: 'fdm', density: 1.27, pricePerKg: 1300, maxFlow: 10, powerFactor: 1.1, color: '#3b8fe8' },
    { id: 'abs', name: 'ABS', process: 'fdm', density: 1.04, pricePerKg: 1250, maxFlow: 12, powerFactor: 1.4, color: '#d8d4cc' },
    { id: 'asa', name: 'ASA (UV resistant)', process: 'fdm', density: 1.07, pricePerKg: 1700, maxFlow: 12, powerFactor: 1.4, color: '#4a4a4a' },
    { id: 'tpu', name: 'TPU (flexible)', process: 'fdm', density: 1.21, pricePerKg: 2000, maxFlow: 3.5, powerFactor: 1, color: '#2bb673' },
    { id: 'pla-cf', name: 'PLA Carbon Fibre', process: 'fdm', density: 1.3, pricePerKg: 2600, maxFlow: 12, powerFactor: 1, color: '#2d2d2d' },
    { id: 'nylon', name: 'Nylon (PA)', process: 'fdm', density: 1.14, pricePerKg: 3500, maxFlow: 8, powerFactor: 1.5, color: '#f2efe6' },
    { id: 'resin-std', name: 'Standard resin', process: 'resin', density: 1.15, pricePerKg: 2500, maxFlow: 15, powerFactor: 1, color: '#9aa3ad' },
    { id: 'resin-tough', name: 'Tough / ABS-like resin', process: 'resin', density: 1.12, pricePerKg: 3800, maxFlow: 15, powerFactor: 1, color: '#c9b79c' },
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
  if (merged.logo && !/^data:image\/(png|jpeg|webp|svg\+xml);base64,/.test(merged.logo)) merged.logo = '';
  return merged;
}

export function isHexColor(v: unknown): v is string {
  return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
}

function migrateMaterial(m: Material & { speedFactor?: number }): Material {
  if (typeof m.maxFlow === 'number' && Number.isFinite(m.maxFlow)) return m;
  const known = DEFAULT_SETTINGS.materials.find((d) => d.id === m.id);
  const { speedFactor, ...rest } = m;
  return { ...rest, maxFlow: known?.maxFlow ?? Math.round(15 * (speedFactor ?? 1) * 10) / 10 };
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
