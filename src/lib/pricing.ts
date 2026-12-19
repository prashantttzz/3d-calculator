import type { MeshStats, Vec3 } from './geometry';
import { QUALITY_PRESETS, type Material, type ShopSettings } from './settings';

export type FileUnits = 'mm' | 'cm' | 'in';
export const UNIT_SCALE: Record<FileUnits, number> = { mm: 1, cm: 10, in: 25.4 };

export interface QuoteOptions {
  materialId: string;
  qualityId: string;
  /** 0–100, FDM only */
  infillPercent: number;
  supports: 'auto' | 'none';
  quantity: number;
  /** 100 = original size */
  scalePercent: number;
  units: FileUnits;
  postProcessId: string;
  urgencyId: string;
}

/**
 * What we know about the model's shape, in the file's own units, already turned so Z is up.
 * Comes from the browser's own analysis (small/medium files) or the server (any file).
 */
export interface ModelGeometry {
  volume: number;
  size: Vec3;
  /** null when only the server measured the model (very large or STEP files) */
  surfaceArea: number | null;
  supportColumnVolume: number | null;
  watertight: boolean | null;
  badEdges: number;
}

/** Real numbers from the slicer for ONE part (FDM). */
export interface SliceResult {
  grams: number;
  filamentMm: number | null;
  printSeconds: number;
  firstLayerHeight: number | null;
  slicer?: string;
}

export function geometryFromStats(stats: MeshStats): ModelGeometry {
  return {
    volume: stats.volume,
    size: stats.size,
    surfaceArea: stats.surfaceArea,
    supportColumnVolume: stats.supportColumnVolume,
    watertight: stats.watertight,
    badEdges: stats.badEdges,
  };
}

export interface CostLine {
  key: string;
  label: string;
  detail: string;
  amount: number;
}

export interface Quote {
  material: Material;
  /** 'slicer' = weight & time from PrusaSlicer; 'estimate' = from the model's shape */
  source: 'slicer' | 'estimate';
  size: Vec3;
  modelVolumeCm3: number;
  gramsPerPart: number;
  totalGrams: number;
  filamentMetresPerPart: number | null;
  layerHeight: number;
  layerCount: number;
  printHoursPerPart: number;
  printHours: number;
  partsPerPlate: number;
  plates: number;
  energyKwh: number;
  labourHours: number;
  lines: CostLine[];
  productionCost: number;
  profit: number;
  urgencySurcharge: number;
  discountPercent: number;
  discount: number;
  minimumOrderTopUp: number;
  subtotal: number;
  tax: number;
  total: number;
  perUnit: number;
  warnings: string[];
}

const FILAMENT_AREA_MM2 = Math.PI * (1.75 / 2) ** 2;

/** Everything the slicer needs; also the cache key for a slice. */
export interface SliceRequest {
  layerHeight: number;
  infillPercent: number;
  supports: boolean;
  overhangAngle: number;
  scalePercent: number;
  upAxis: 'z' | 'y';
  filamentDensity: number;
  maxVolumetricSpeed: number;
}

export function sliceRequestFor(opts: QuoteOptions, settings: ShopSettings, upAxis: 'z' | 'y'): SliceRequest | null {
  const material = findMaterial(settings, opts.materialId);
  if (!material || material.process !== 'fdm') return null;
  const quality = QUALITY_PRESETS.find((q) => q.id === opts.qualityId) ?? QUALITY_PRESETS[1];
  return {
    layerHeight: quality.fdmLayerHeight,
    infillPercent: Math.round(clamp(opts.infillPercent, 0, 100)),
    supports: opts.supports === 'auto',
    overhangAngle: settings.overhangAngle,
    scalePercent: round4(UNIT_SCALE[opts.units] * Math.max(1, opts.scalePercent)),
    upAxis,
    filamentDensity: material.density,
    maxVolumetricSpeed: effectiveFlow(material, settings),
  };
}

/** Plastic per second the slicer may push: limited by both the hot end and the material. */
export function effectiveFlow(material: Material, settings: ShopSettings): number {
  const printer = settings.fdm.maxFlow > 0 ? settings.fdm.maxFlow : Infinity;
  return Math.min(material.maxFlow, printer);
}

/** Turns the slicer's estimate into your printer's real time. */
export function timeFactor(settings: ShopSettings): number {
  return Math.max(0.1, 1 + (settings.fdm.timeAdjustPercent || 0) / 100);
}

export function findMaterial(settings: ShopSettings, id: string): Material | undefined {
  return settings.materials.find((m) => m.id === id) ?? settings.materials[0];
}

export function calculateQuote(geo: ModelGeometry, opts: QuoteOptions, settings: ShopSettings, sliced: SliceResult | null = null): Quote {
  const material = findMaterial(settings, opts.materialId);
  if (!material) throw new Error('No materials are set up. Add one in Settings.');
  const quality = QUALITY_PRESETS.find((q) => q.id === opts.qualityId) ?? QUALITY_PRESETS[1];
  const post = settings.postProcessing.find((p) => p.id === opts.postProcessId) ?? settings.postProcessing[0];
  const urgency = settings.urgency.find((u) => u.id === opts.urgencyId) ?? settings.urgency[0];
  const qty = Math.max(1, Math.floor(opts.quantity || 1));
  const warnings: string[] = [];

  // --- Geometry in millimetres ---------------------------------------------------------
  const s = UNIT_SCALE[opts.units] * (Math.max(1, opts.scalePercent) / 100);
  const volume = geo.volume * s ** 3;
  const size = { x: geo.size.x * s, y: geo.size.y * s, z: geo.size.z * s };
  const useSupports = opts.supports === 'auto';
  const isResin = material.process === 'resin';
  const proc = isResin ? settings.resin : settings.fdm;
  const layerHeight = isResin ? quality.resinLayerHeight : quality.fdmLayerHeight;

  // How many parts share one build plate (with a margin around each part).
  const plateArea = proc.buildVolume.x * proc.buildVolume.y * (isResin ? settings.resin.plateUsage : 0.7);
  const partsPerPlate = Math.max(1, Math.min(qty, Math.floor(plateArea / Math.max((size.x + 5) * (size.y + 5), 1))));
  const plates = Math.ceil(qty / partsPerPlate);

  let gramsPerPart: number;
  let printHoursPerPart: number;
  let resinPlateHours = 0;
  let filamentMetresPerPart: number | null = null;
  let layerCount = Math.max(1, Math.ceil(size.z / layerHeight));
  let source: Quote['source'] = 'estimate';
  const waste = 1 + settings.wastePercent / 100;

  if (isResin) {
    let support = 0;
    if (useSupports) {
      const columns = geo.supportColumnVolume !== null ? geo.supportColumnVolume * s ** 3 * settings.resin.supportDensity : 0;
      support = Math.max(columns, volume * 0.03);
    }
    gramsPerPart = ((volume + support) / 1000) * material.density * waste;
    // Resin time depends on the number of layers, not on how much is printed.
    resinPlateHours = (layerCount * settings.resin.secondsPerLayer) / 3600;
    printHoursPerPart = resinPlateHours / partsPerPlate;
  } else if (sliced) {
    source = 'slicer';
    gramsPerPart = sliced.grams * waste;
    filamentMetresPerPart = sliced.filamentMm !== null ? (sliced.filamentMm * waste) / 1000 : null;
    printHoursPerPart = (sliced.printSeconds / 3600) * timeFactor(settings);
    const first = sliced.firstLayerHeight ?? layerHeight;
    layerCount = Math.max(1, Math.ceil((size.z - first) / layerHeight) + 1);
  } else {
    const fdm = settings.fdm;
    const area = geo.surfaceArea !== null ? geo.surfaceArea * s ** 2 : null;
    const shell = area !== null ? Math.min(volume, area * fdm.wallCount * fdm.lineWidth) : volume * 0.35;
    const infill = Math.max(0, volume - shell) * clamp(opts.infillPercent, 0, 100) / 100;
    const support = useSupports ? (geo.supportColumnVolume !== null ? geo.supportColumnVolume * s ** 3 * fdm.supportDensity : volume * 0.1) : 0;
    const extruded = shell + infill + support;
    const flow = Math.min(layerHeight * fdm.lineWidth * fdm.printSpeed, effectiveFlow(material, settings)); // mm³/s
    gramsPerPart = (extruded / 1000) * material.density * waste;
    filamentMetresPerPart = (extruded * waste) / FILAMENT_AREA_MM2 / 1000;
    printHoursPerPart = (extruded / flow / 3600) * fdm.travelOverhead;
  }

  const totalGrams = gramsPerPart * qty;
  const printHours = isResin ? resinPlateHours * plates : printHoursPerPart * qty + (settings.fdm.heatupMinutes / 60) * plates;

  // --- Costs -----------------------------------------------------------------------------
  const materialCost = totalGrams * material.pricePerGram;
  const energyKwh = (proc.printerWatts * material.powerFactor * printHours) / 1000;
  const electricityCost = energyKwh * settings.electricityPricePerKwh;
  const machineCost = printHours * proc.machineCostPerHour;
  const perPartMinutes = proc.handlingMinutesPerPart + post.minutesPerPart;
  const labourMinutes = settings.setupMinutesPerJob + perPartMinutes * qty;
  const labourHours = labourMinutes / 60;
  const labourCost = labourHours * settings.labourRatePerHour;
  const consumables = post.materialCostPerPart * qty;
  const failureBuffer = (materialCost + electricityCost + machineCost) * (settings.failureRiskPercent / 100);
  const n = (v: number, d: number) => fmtNum(v, d);

  const lines: CostLine[] = [
    { key: 'material', label: `${material.name}`, detail: `${n(totalGrams, 1)} g at ${fmtRate(material.pricePerGram)}/g`, amount: materialCost },
    { key: 'machine', label: 'Printer time', detail: `${fmtHours(printHours)} at ${n(proc.machineCostPerHour, 2)}/h`, amount: machineCost },
    { key: 'electricity', label: 'Electricity', detail: `${n(energyKwh, 2)} kWh at ${n(settings.electricityPricePerKwh, 2)}/kWh`, amount: electricityCost },
    {
      key: 'labour',
      label: 'Labour',
      detail: `${n(labourMinutes, 0)} min at ${n(settings.labourRatePerHour, 0)}/h`,
      amount: labourCost,
    },
  ];
  if (consumables > 0) lines.push({ key: 'consumables', label: 'Finishing supplies', detail: `${post.name}, ${qty} × ${n(post.materialCostPerPart, 2)}`, amount: consumables });
  if (failureBuffer > 0) lines.push({ key: 'failure', label: 'Failed-print buffer', detail: `${settings.failureRiskPercent}% of material, printer & power`, amount: failureBuffer });

  const productionCost = lines.reduce((sum, l) => sum + l.amount, 0);
  const profit = productionCost * (settings.profitMarginPercent / 100);
  const beforeAdjust = productionCost + profit;
  const urgencySurcharge = beforeAdjust * (urgency.multiplier - 1);
  const tier = [...settings.quantityDiscounts].sort((a, b) => b.minQty - a.minQty).find((t) => qty >= t.minQty);
  const discountPercent = tier?.percent ?? 0;
  const discount = (beforeAdjust + urgencySurcharge) * (discountPercent / 100);
  let subtotal = beforeAdjust + urgencySurcharge - discount;
  const minimumOrderTopUp = Math.max(0, settings.minimumOrder - subtotal);
  subtotal += minimumOrderTopUp;
  const tax = subtotal * (settings.taxPercent / 100);
  const total = subtotal + tax;

  // --- Warnings --------------------------------------------------------------------------
  const fit = fitsBuildVolume(size, proc.buildVolume);
  if (fit === 'no') {
    warnings.push(`Too big for your ${isResin ? 'resin' : 'FDM'} printer (${proc.buildVolume.x} × ${proc.buildVolume.y} × ${proc.buildVolume.z} mm). Scale it down or split it.`);
  } else if (fit === 'rotated') {
    warnings.push('Only fits the printer if turned on its side.');
  }
  if (Math.max(size.x, size.y, size.z) < 2) warnings.push('Under 2 mm across. The file is probably in cm or inches: change File units.');
  if (geo.watertight === false) {
    warnings.push(`The mesh has holes${geo.badEdges ? ` (${geo.badEdges.toLocaleString()} open edges)` : ''}. The slicer repairs small ones, but check the part before printing.`);
  }
  if (isResin && volume > 50_000) warnings.push('Large solid resin part. Hollowing it would use much less resin.');

  return {
    material,
    source,
    size,
    modelVolumeCm3: volume / 1000,
    gramsPerPart,
    totalGrams,
    filamentMetresPerPart,
    layerHeight,
    layerCount,
    printHoursPerPart,
    printHours,
    partsPerPlate,
    plates,
    energyKwh,
    labourHours,
    lines,
    productionCost,
    profit,
    urgencySurcharge,
    discountPercent,
    discount,
    minimumOrderTopUp,
    subtotal,
    tax,
    total,
    perUnit: total / qty,
    warnings,
  };
}

/** 'yes' as uploaded, 'rotated' only if axes are swapped, 'no' otherwise. */
export function fitsBuildVolume(size: Vec3, bed: Vec3): 'yes' | 'rotated' | 'no' {
  if (size.x <= bed.x && size.y <= bed.y && size.z <= bed.z) return 'yes';
  const a = [size.x, size.y, size.z].sort((p, q) => p - q);
  const b = [bed.x, bed.y, bed.z].sort((p, q) => p - q);
  return a.every((v, i) => v <= b[i]) ? 'rotated' : 'no';
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : lo));
}

function round4(n: number): number {
  return Math.round(n * 1e4) / 1e4;
}

export function fmtNum(n: number, digits: number): string {
  return n.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function fmtHours(hours: number): string {
  const totalMin = Math.round(hours * 60);
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  if (d > 0) return `${d} d ${h} h`;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** 1.1 → "1.10", 0.085 → "0.085": enough digits for small per-gram prices. */
export function fmtRate(n: number): string {
  return n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 3 : 2 });
}

export function fmtMoney(n: number, symbol: string): string {
  return `${symbol}${fmtNum(n, 2)}`;
}

export function fmtBytes(bytes: number): string {
  const trim = (n: number, d: number) => n.toFixed(d).replace(/\.0+$/, '');
  if (bytes >= 1024 ** 3) return `${trim(bytes / 1024 ** 3, 2)} GB`;
  if (bytes >= 1024 ** 2) return `${trim(bytes / 1024 ** 2, 1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
