import { describe, expect, it } from 'vitest';
import { analyzeTriangles } from './geometry';
import { calculateQuote, fitsBuildVolume, geometryFromStats, sliceRequestFor, type QuoteOptions } from './pricing';
import { DEFAULT_SETTINGS, mergeSettings } from './settings';

/** Outward-facing axis-aligned box as a triangle soup. */
function box(sx: number, sy: number, sz: number, z0 = 0): number[] {
  const v = (x: number, y: number, z: number) => [x * sx, y * sy, z0 + z * sz];
  const quad = (a: number[], b: number[], c: number[], d: number[]) => [...a, ...b, ...c, ...a, ...c, ...d];
  const p = [
    v(0, 0, 0), v(1, 0, 0), v(1, 1, 0), v(0, 1, 0),
    v(0, 0, 1), v(1, 0, 1), v(1, 1, 1), v(0, 1, 1),
  ];
  return [
    ...quad(p[0], p[3], p[2], p[1]), // bottom (normal -Z)
    ...quad(p[4], p[5], p[6], p[7]), // top
    ...quad(p[0], p[1], p[5], p[4]), // front
    ...quad(p[1], p[2], p[6], p[5]), // right
    ...quad(p[2], p[3], p[7], p[6]), // back
    ...quad(p[3], p[0], p[4], p[7]), // left
  ];
}

const baseOpts: QuoteOptions = {
  materialId: 'pla',
  qualityId: 'standard',
  infillPercent: 20,
  supports: 'auto',
  quantity: 1,
  scalePercent: 100,
  units: 'mm',
  postProcessId: 'none',
  urgencyId: 'standard',
};

describe('analyzeTriangles', () => {
  it('measures a closed box', () => {
    const s = analyzeTriangles(box(20, 20, 20));
    expect(s.volume).toBeCloseTo(8000, 3);
    expect(s.surfaceArea).toBeCloseTo(2400, 3);
    expect(s.size).toEqual({ x: 20, y: 20, z: 20 });
    expect(s.watertight).toBe(true);
    expect(s.supportColumnVolume).toBe(0); // bottom sits on the bed
  });

  it('gives the same volume when the winding is inside out', () => {
    const soup = box(10, 10, 10);
    const flipped: number[] = [];
    for (let i = 0; i < soup.length; i += 9) flipped.push(...soup.slice(i, i + 3), ...soup.slice(i + 6, i + 9), ...soup.slice(i + 3, i + 6));
    expect(analyzeTriangles(flipped).volume).toBeCloseTo(1000, 3);
  });

  it('detects an overhang that needs support', () => {
    // a T shape: a 10×10×10 post with a 30×10×5 bar on top, overhanging 10 mm each side
    const post = box(10, 10, 10).map((n, i) => (i % 3 === 0 ? n + 10 : n));
    const bar = box(30, 10, 5, 10);
    const s = analyzeTriangles([...post, ...bar]);
    // bar underside is 30×10 at z=10; 300 mm² projected → 3000 mm³ columns (incl. the part over the post)
    expect(s.overhangArea).toBeCloseTo(300, 3);
    expect(s.supportColumnVolume).toBeCloseTo(3000, 3);
  });

  it('flags open meshes', () => {
    const open = box(10, 10, 10).slice(0, -18); // drop the left face
    const s = analyzeTriangles(open);
    expect(s.watertight).toBe(false);
    expect(s.badEdges).toBeGreaterThan(0);
  });

  it('rejects empty input', () => {
    expect(() => analyzeTriangles([])).toThrow(/no triangles/);
  });
});

describe('calculateQuote', () => {
  const cube = geometryFromStats(analyzeTriangles(box(20, 20, 20)));

  it('estimates a 20 mm PLA cube sensibly', () => {
    const q = calculateQuote(cube, baseOpts, DEFAULT_SETTINGS);
    // shell 2400 × 3 × 0.45 = 3240, infill (8000-3240) × 20% = 952 → 4192 mm³ × 1.24 × 1.05
    expect(q.gramsPerPart).toBeCloseTo(4.192 * 1.24 * 1.03, 3);
    expect(q.source).toBe('estimate');
    expect(q.printHours).toBeGreaterThan(0.15);
    expect(q.printHours).toBeLessThan(0.6);
    expect(q.total).toBeGreaterThanOrEqual(DEFAULT_SETTINGS.minimumOrder);
  });

  it('adds up: subtotal = cost + profit + urgency − discount + minimum top-up', () => {
    const q = calculateQuote(cube, { ...baseOpts, quantity: 12, urgencyId: 'express' }, DEFAULT_SETTINGS);
    const expected = q.productionCost + q.profit + q.urgencySurcharge - q.discount + q.minimumOrderTopUp;
    expect(q.subtotal).toBeCloseTo(expected, 6);
    expect(q.discountPercent).toBe(10);
    expect(q.total).toBeCloseTo(q.subtotal + q.tax, 6);
    expect(q.perUnit).toBeCloseTo(q.total / 12, 6);
  });

  it('charges more for more infill, finer quality and bigger scale', () => {
    const base = calculateQuote(cube, { ...baseOpts, quantity: 50 }, DEFAULT_SETTINGS);
    expect(calculateQuote(cube, { ...baseOpts, quantity: 50, infillPercent: 100 }, DEFAULT_SETTINGS).total).toBeGreaterThan(base.total);
    expect(calculateQuote(cube, { ...baseOpts, quantity: 50, qualityId: 'fine' }, DEFAULT_SETTINGS).printHours).toBeGreaterThan(base.printHours);
    const big = calculateQuote(cube, { ...baseOpts, quantity: 50, scalePercent: 200 }, DEFAULT_SETTINGS);
    expect(big.modelVolumeCm3).toBeCloseTo(64, 6);
  });

  it('converts file units', () => {
    const tiny = geometryFromStats(analyzeTriangles(box(2, 2, 2)));
    const q = calculateQuote(tiny, { ...baseOpts, units: 'cm' }, DEFAULT_SETTINGS);
    expect(q.size.x).toBeCloseTo(20, 6);
    expect(q.modelVolumeCm3).toBeCloseTo(8, 6);
  });

  it('prints resin parts side by side on one plate', () => {
    const q = calculateQuote(cube, { ...baseOpts, materialId: 'resin-std', quantity: 10 }, DEFAULT_SETTINGS);
    expect(q.partsPerPlate).toBeGreaterThanOrEqual(10);
    expect(q.plates).toBe(1);
    expect(q.filamentMetresPerPart).toBeNull();
  });

  it('applies the minimum order', () => {
    const q = calculateQuote(geometryFromStats(analyzeTriangles(box(5, 5, 5))), baseOpts, { ...DEFAULT_SETTINGS, minimumOrder: 10_000 });
    expect(q.subtotal).toBeCloseTo(10_000, 6);
    expect(q.minimumOrderTopUp).toBeGreaterThan(0);
  });

  it('warns when the model does not fit the printer', () => {
    const q = calculateQuote(cube, { ...baseOpts, scalePercent: 2000 }, DEFAULT_SETTINGS);
    expect(q.warnings.some((w) => w.startsWith('Too big'))).toBe(true);
  });
});

describe('slicer results', () => {
  const cube = geometryFromStats(analyzeTriangles(box(20, 20, 20)));
  const sliced = { grams: 10, filamentMm: 3350, printSeconds: 3600, firstLayerHeight: 0.2 };

  it('uses the slicer weight and time when given', () => {
    const q = calculateQuote(cube, baseOpts, DEFAULT_SETTINGS, sliced);
    expect(q.source).toBe('slicer');
    expect(q.gramsPerPart).toBeCloseTo(10 * 1.03, 6);
    expect(q.printHoursPerPart).toBeCloseTo(1, 6);
    expect(q.printHours).toBeCloseTo(1 + DEFAULT_SETTINGS.fdm.heatupMinutes / 60, 6);
    expect(q.layerCount).toBe(100); // 0.2 first layer + 99 × 0.2
  });

  it('heats up once per plate, not once per part', () => {
    const q = calculateQuote(cube, { ...baseOpts, quantity: 4 }, DEFAULT_SETTINGS, sliced);
    expect(q.plates).toBe(1);
    expect(q.printHours).toBeCloseTo(4 + DEFAULT_SETTINGS.fdm.heatupMinutes / 60, 6);
  });

  it('ignores slicer results for resin', () => {
    const q = calculateQuote(cube, { ...baseOpts, materialId: 'resin-std' }, DEFAULT_SETTINGS, sliced);
    expect(q.source).toBe('estimate');
  });

  it('builds the slicer request from the options', () => {
    const r = sliceRequestFor({ ...baseOpts, units: 'cm', scalePercent: 50, qualityId: 'fine', supports: 'none' }, DEFAULT_SETTINGS, 'y');
    expect(r).toMatchObject({ layerHeight: 0.12, scalePercent: 500, supports: false, upAxis: 'y', filamentDensity: 1.24, maxVolumetricSpeed: 15 });
    expect(sliceRequestFor({ ...baseOpts, materialId: 'resin-std' }, DEFAULT_SETTINGS, 'z')).toBeNull();
  });

  it('never asks the slicer for more flow than the hot end can melt', () => {
    const slow = { ...DEFAULT_SETTINGS, fdm: { ...DEFAULT_SETTINGS.fdm, maxFlow: 8 } };
    expect(sliceRequestFor(baseOpts, slow, 'z')?.maxVolumetricSpeed).toBe(8);
    // TPU is slower than the printer: the material wins.
    expect(sliceRequestFor({ ...baseOpts, materialId: 'tpu' }, slow, 'z')?.maxVolumetricSpeed).toBe(3.5);
    // A slower hot end makes the offline estimate slower too.
    const fast = calculateQuote(cube, baseOpts, DEFAULT_SETTINGS);
    const limited = calculateQuote(cube, baseOpts, { ...DEFAULT_SETTINGS, fdm: { ...DEFAULT_SETTINGS.fdm, maxFlow: 2 } });
    expect(limited.printHoursPerPart).toBeGreaterThan(fast.printHoursPerPart);
  });

  it('adjusts the slicer time to the real printer', () => {
    const s = { ...DEFAULT_SETTINGS, fdm: { ...DEFAULT_SETTINGS.fdm, timeAdjustPercent: 10 } };
    const q = calculateQuote(cube, baseOpts, s, sliced);
    expect(q.printHoursPerPart).toBeCloseTo(1.1, 6);
    expect(q.gramsPerPart).toBeCloseTo(10 * 1.03, 6);
  });

  it('prices material per gram', () => {
    const q = calculateQuote(cube, baseOpts, DEFAULT_SETTINGS, sliced);
    const line = q.lines.find((l) => l.key === 'material')!;
    expect(line.amount).toBeCloseTo(10 * 1.03 * 1.1, 6);
    expect(line.detail).toContain('1.10/g');
  });
});

describe('fitsBuildVolume', () => {
  it('knows when rotating helps', () => {
    const bed = { x: 200, y: 100, z: 100 };
    expect(fitsBuildVolume({ x: 150, y: 50, z: 50 }, bed)).toBe('yes');
    expect(fitsBuildVolume({ x: 50, y: 50, z: 150 }, bed)).toBe('rotated');
    expect(fitsBuildVolume({ x: 250, y: 50, z: 50 }, bed)).toBe('no');
  });
});

describe('mergeSettings', () => {
  it('fills in new defaults and ignores junk', () => {
    const s = mergeSettings({ labourRatePerHour: 500, fdm: { wallCount: 4 }, taxPercent: 'abc' });
    expect(s.labourRatePerHour).toBe(500);
    expect(s.fdm.wallCount).toBe(4);
    expect(s.fdm.lineWidth).toBe(DEFAULT_SETTINGS.fdm.lineWidth);
    expect(s.taxPercent).toBe(DEFAULT_SETTINGS.taxPercent);
  });

  it('migrates old materials that had a speed factor', () => {
    const s = mergeSettings({ materials: [{ id: 'tpu', name: 'TPU', process: 'fdm', density: 1.2, pricePerKg: 1, speedFactor: 0.45, powerFactor: 1, color: '#000' }, { id: 'x', name: 'X', process: 'fdm', density: 1, pricePerKg: 1, speedFactor: 0.5, powerFactor: 1, color: '#000' }] });
    expect(s.materials[0].maxFlow).toBe(3.5);
    expect(s.materials[1].maxFlow).toBe(7.5);
    expect(s.slicerProfile).toBeNull();
  });

  it('turns old prices per kg into prices per gram', () => {
    const s = mergeSettings({ materials: [{ id: 'pla', name: 'PLA', process: 'fdm', density: 1.24, pricePerKg: 1250, maxFlow: 15, powerFactor: 1, color: '#000' }] });
    expect(s.materials[0].pricePerGram).toBe(1.25);
    expect(s.materials[0]).not.toHaveProperty('pricePerKg');
    expect(s.fdm.maxFlow).toBe(15);
    expect(s.fdm.timeAdjustPercent).toBe(0);
    expect(s.customerBreakdown).toBe('summary');
    expect(mergeSettings({ customerBreakdown: 'everything' }).customerBreakdown).toBe('summary');
    expect(mergeSettings({ customerBreakdown: 'full' }).customerBreakdown).toBe('full');
  });
});
