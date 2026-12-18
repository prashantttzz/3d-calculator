import { describe, expect, it } from 'vitest';
import { parseDuration, parseProgressLine, sanitizeProfile } from './slicer.mjs';

describe('sanitizeProfile', () => {
  it('drops keys that could run commands and forces plain-text G-code', () => {
    const out = sanitizeProfile('# comment\n[print]\nperimeters = 2\npost_process = rm -rf /\nPOST_PROCESS=evil\nbinary_gcode = 1\nnot a setting\n');
    expect(out).toContain('perimeters = 2');
    expect(out).not.toMatch(/post_process\s*=\s*\S/i);
    expect(out).not.toContain('rm -rf');
    expect(out).toContain('binary_gcode = 0');
    expect(out).not.toContain('binary_gcode = 1');
    expect(out).not.toContain('not a setting');
  });
});

describe('parseDuration', () => {
  it('reads PrusaSlicer time strings', () => {
    expect(parseDuration('19m 27s')).toBe(1167);
    expect(parseDuration('1d 2h 3m 4s')).toBe(93784);
  });
});

describe('parseProgressLine', () => {
  it('reads PrusaSlicer progress lines and hides file paths', () => {
    expect(parseProgressLine('45 => Making infill')).toEqual({ pct: 45, stage: 'Making infill' });
    expect(parseProgressLine('90 => Exporting G-code to /tmp/pq-slice-abc/out.gcode')).toEqual({ pct: 90, stage: 'Exporting G-code' });
    expect(parseProgressLine('Consider enabling supports.')).toBeNull();
    expect(parseProgressLine('print warning: Detected print stability issues:')).toBeNull();
  });
});
