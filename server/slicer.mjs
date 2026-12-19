// Thin wrapper around the PrusaSlicer command line.
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SLICER_BIN = process.env.SLICER_BIN || 'prusa-slicer';
const SLICE_TIMEOUT_MS = Number(process.env.SLICE_TIMEOUT_S || 1200) * 1000;
/**
 * Memory. PrusaSlicer is by far the biggest user (hundreds of MB for detailed models), so:
 * - SLICER_THREADS: fewer threads = less memory. On a small server (Render free: 512 MB,
 *   a fraction of a CPU) extra threads only cost memory.
 * - SLICER_MEMORY_MB: stop a slicer run that grows past this, with a clear error, instead of
 *   letting the host kill the whole server (which also drops everyone else's slices).
 * - SLICE_RESOLUTION / GCODE_RESOLUTION: simplify the sliced outlines and G-code paths a little.
 *   0.05 / 0.025 mm cut memory ~30% and time ~50%, and change weight and time by under 0.2%.
 */
const SLICER_THREADS = Math.max(0, Math.floor(Number(process.env.SLICER_THREADS || 0)));
const SLICER_MEMORY_MB = Math.max(0, Number(process.env.SLICER_MEMORY_MB || 0));
const SLICE_RESOLUTION = Number(process.env.SLICE_RESOLUTION ?? 0.05);
const GCODE_RESOLUTION = Number(process.env.GCODE_RESOLUTION ?? 0.025);
/** Where G-code is written while slicing (keep it off a RAM-backed /tmp). */
const WORK_DIR = process.env.SLICE_TMP_DIR || tmpdir();
await mkdir(WORK_DIR, { recursive: true });
const DEFAULT_PROFILE = await readFile(path.join(here, 'default-profile.ini'), 'utf8');

/** Concurrency limiter: big models use a lot of RAM, so only a few slicer runs at once. */
const MAX_JOBS = Math.max(1, Number(process.env.MAX_JOBS || 2));
let running = 0;
const waiting = [];
async function withSlot(fn, progress) {
  if (running >= MAX_JOBS) {
    if (progress) progress.queued = waiting.length + 1;
    await new Promise((resolve) => waiting.push({ resolve, progress }));
  }
  if (progress) progress.queued = 0;
  running++;
  try {
    return await fn();
  } finally {
    running--;
    waiting.shift()?.resolve();
    // Everyone still waiting moves up one place.
    waiting.forEach((w, i) => w.progress && (w.progress.queued = i + 1));
  }
}

export class SlicerError extends Error {
  constructor(message, status = 422) {
    super(message);
    this.status = status;
  }
}

/**
 * @param {string[]} args
 * @param {number} [timeoutMs]
 * @param {(line: string) => void} [onLine] called for each line PrusaSlicer prints
 */
function run(args, timeoutMs = SLICE_TIMEOUT_MS, onLine) {
  return new Promise((resolve, reject) => {
    // No shell: arguments are passed straight to the program.
    const child = spawn(SLICER_BIN, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DISPLAY: '' } });
    let out = '';
    let err = '';
    let partial = '';
    child.stdout.on('data', (d) => {
      out = (out + d).slice(-200_000);
      if (!onLine) return;
      const lines = (partial + d).split('\n');
      partial = lines.pop() ?? '';
      for (const line of lines) onLine(line);
    });
    child.stderr.on('data', (d) => (err = (err + d).slice(-20_000)));
    let stopped = null;
    const timer = setTimeout(() => {
      stopped = new SlicerError(`Slicing took longer than ${Math.round(timeoutMs / 60000)} minutes and was stopped. The model may be too detailed.`, 504);
      child.kill('SIGKILL');
    }, timeoutMs);
    // Watch the slicer's memory and stop it before the host runs out.
    const watch =
      SLICER_MEMORY_MB > 0 && child.pid
        ? setInterval(async () => {
            const mb = await residentMb(child.pid);
            if (mb > SLICER_MEMORY_MB && !stopped) {
              stopped = new SlicerError(`This model needs more memory to slice than this server has (over ${SLICER_MEMORY_MB} MB). Try a smaller scale, a coarser quality, or a simpler model.`, 507);
              child.kill('SIGKILL');
            }
          }, 100)
        : null;
    const done = () => {
      clearTimeout(timer);
      if (watch) clearInterval(watch);
    };
    child.on('error', (e) => {
      done();
      reject(new SlicerError(e.code === 'ENOENT' ? `The slicer (${SLICER_BIN}) is not installed on the server.` : e.message, 503));
    });
    child.on('close', (code, signal) => {
      done();
      if (stopped) reject(stopped);
      else if (code === 0) resolve({ out, err });
      else if (signal === 'SIGKILL' || code === 137) reject(new SlicerError('The slicer ran out of memory or was stopped. Try a smaller or simpler model.', 507));
      else reject(new SlicerError(friendlyError(out + '\n' + err), 422));
    });
  });
}

/**
 * Memory a process really holds, in MB, from /proc (Linux); 0 if unknown.
 * Counts its own (anonymous) memory, not the shared program files the system can always
 * drop: those don't cause out-of-memory kills.
 */
async function residentMb(pid) {
  try {
    const status = await readFile(`/proc/${pid}/status`, 'utf8');
    const kb = Number(/^RssAnon:\s+(\d+)/m.exec(status)?.[1] ?? /^VmRSS:\s+(\d+)/m.exec(status)?.[1] ?? 0);
    return kb / 1024;
  } catch {
    return 0;
  }
}

function friendlyError(log) {
  if (/No extrusions were generated|Empty layers|nothing to print/i.test(log)) return 'The slicer found nothing printable. The model may be too small or too thin at this scale.';
  if (/Failed loading|Unknown file format|failed to load|cannot be read|Loading of a model file failed/i.test(log)) return 'The slicer could not read this file. It may be damaged or in an unsupported variant.';
  log = log.replace(/\/[^\s:]+/g, '<file>'); // never echo server paths
  const line = log.split('\n').map((l) => l.trim()).filter(Boolean).reverse().find((l) => /error|fail|invalid/i.test(l));
  return line ? `The slicer stopped: ${line.slice(0, 300)}` : 'The slicer failed on this model.';
}

export async function slicerVersion() {
  try {
    const { out } = await run(['--help'], 20_000);
    return out.split('\n')[0].trim() || 'PrusaSlicer';
  } catch {
    return null;
  }
}

/** Size, volume, triangle count and whether the mesh is closed. */
export async function modelInfo(file) {
  try {
    return await readInfo(file);
  } catch (e) {
    // Some exporters write binary STLs with all-zero normals, which PrusaSlicer can refuse.
    // Recompute the normals in place and try once more.
    if (file.endsWith('.stl') && (await fixBinaryStlNormals(file))) return readInfo(file);
    throw e;
  }
}

function readInfo(file) {
  return withSlot(async () => {
    const { out } = await run(['--info', file], 10 * 60_000);
    const sections = out.split(/^\[.*\]$/m).filter((s) => /size_x/.test(s));
    if (!sections.length) throw new SlicerError('The slicer could not read any objects in this file.');
    const parts = sections.map((s) => Object.fromEntries([...s.matchAll(/^(\w+)\s*=\s*(.+)$/gm)].map((m) => [m[1], m[2].trim()])));
    const num = (p, k) => Number(p[k]) || 0;
    const min = { x: Math.min(...parts.map((p) => num(p, 'min_x'))), y: Math.min(...parts.map((p) => num(p, 'min_y'))), z: Math.min(...parts.map((p) => num(p, 'min_z'))) };
    const max = { x: Math.max(...parts.map((p) => num(p, 'max_x'))), y: Math.max(...parts.map((p) => num(p, 'max_y'))), z: Math.max(...parts.map((p) => num(p, 'max_z'))) };
    return {
      size: { x: max.x - min.x, y: max.y - min.y, z: max.z - min.z },
      volume: parts.reduce((s, p) => s + num(p, 'volume'), 0),
      triangles: parts.reduce((s, p) => s + num(p, 'number_of_facets'), 0),
      manifold: parts.every((p) => p.manifold === 'yes'),
      objects: parts.length,
    };
  });
}

/** Streams a binary STL, rewriting every facet normal from its vertices. Returns false for ASCII STLs. */
async function fixBinaryStlNormals(file) {
  const fh = await open(file, 'r');
  const head = Buffer.alloc(84);
  await fh.read(head, 0, 84, 0);
  const { size } = await fh.stat();
  const count = head.readUInt32LE(80);
  if (84 + count * 50 !== size) {
    await fh.close();
    return false; // ASCII or malformed
  }
  const tmp = `${file}.fix`;
  const out = await open(tmp, 'w');
  try {
    await out.write(head, 0, 84, 0);
    const per = 20_000;
    const buf = Buffer.alloc(per * 50);
    for (let done = 0; done < count; done += per) {
      const n = Math.min(per, count - done);
      await fh.read(buf, 0, n * 50, 84 + done * 50);
      for (let i = 0; i < n; i++) {
        const o = i * 50;
        const ax = buf.readFloatLE(o + 12), ay = buf.readFloatLE(o + 16), az = buf.readFloatLE(o + 20);
        const ux = buf.readFloatLE(o + 24) - ax, uy = buf.readFloatLE(o + 28) - ay, uz = buf.readFloatLE(o + 32) - az;
        const vx = buf.readFloatLE(o + 36) - ax, vy = buf.readFloatLE(o + 40) - ay, vz = buf.readFloatLE(o + 44) - az;
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const len = Math.hypot(nx, ny, nz) || 1;
        buf.writeFloatLE(nx / len, o);
        buf.writeFloatLE(ny / len, o + 4);
        buf.writeFloatLE(nz / len, o + 8);
      }
      await out.write(buf, 0, n * 50, 84 + done * 50);
    }
  } finally {
    await out.close();
    await fh.close();
  }
  await rename(tmp, file);
  return true;
}

function iniNumber(ini, key) {
  const m = new RegExp(`^${key} =\\s*([\\d.]+)`, 'm').exec(ini);
  return m ? Number(m[1]) || 0 : 0;
}

/** Keys that must never come from an uploaded profile. post_process runs shell commands. */
const FORBIDDEN_KEYS = new Set(['post_process', 'output_filename_format']);
/** Keys we force so the output is plain-text G-code we can read. */
const FORCED = { binary_gcode: '0', thumbnails: '', complete_objects: '0', wipe_tower: '0', gcode_substitutions: '' };

export function sanitizeProfile(text) {
  const lines = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const m = raw.match(/^\s*([a-z0-9_]+)\s*=(.*)$/i);
    if (!m) continue; // comments, section headers, junk
    const key = m[1].toLowerCase();
    if (FORBIDDEN_KEYS.has(key) || key in FORCED) continue;
    lines.push(`${key} =${m[2]}`);
  }
  for (const [k, v] of Object.entries(FORCED)) lines.push(`${k} = ${v}`);
  return lines.join('\n') + '\n';
}

/**
 * Live progress of one slicer run, updated while it works.
 * @typedef {{ pct: number, stage: string, queued: number }} Progress
 */

/** Reads PrusaSlicer's own progress lines: "45 => Making infill". */
export function parseProgressLine(line) {
  const m = /^(\d{1,3}) => (.+)$/.exec(line.trim());
  if (!m) return null;
  const pct = Number(m[1]);
  // Drop file paths from "Exporting G-code to /tmp/...".
  const stage = m[2].replace(/ to .*$/, '').trim().slice(0, 80);
  return pct <= 100 ? { pct, stage } : null;
}

/**
 * Slice one copy of the model and read the slicer's own numbers.
 * @param {string} file model path
 * @param {object} o validated options
 * @param {Progress} [progress] updated as the slicer reports progress
 */
export function slice(file, o, progress = { pct: 0, stage: '', queued: 0 }) {
  return withSlot(async () => {
    progress.stage = 'Loading model';
    progress.pct = 2;
    const dir = await mkdtemp(path.join(WORK_DIR, 'pq-slice-'));
    try {
      const profilePath = path.join(dir, 'profile.ini');
      const ini = sanitizeProfile(o.profile || DEFAULT_PROFILE);
      await writeFile(profilePath, ini);
      const gcode = path.join(dir, 'out.gcode');
      const args = [
        '--export-gcode',
        '--load', profilePath,
        '--layer-height', String(o.layerHeight),
        '--fill-density', `${o.infillPercent}%`,
        '--filament-density', String(o.filamentDensity),
        '--filament-max-volumetric-speed', String(o.maxVolumetricSpeed),
        '--scale', `${o.scalePercent}%`,
        // A huge virtual bed so oversized models still slice; the app warns about fit separately.
        '--bed-shape', '0x0,1200x0,1200x1200,0x1200',
        '--max-print-height', '1200',
        '--center', '600,600',
        '--output', gcode,
        // Never finer than these: a profile that asks for coarser keeps its own value.
        '--resolution', String(Math.max(SLICE_RESOLUTION, iniNumber(ini, 'resolution'))),
        '--gcode-resolution', String(Math.max(GCODE_RESOLUTION, iniNumber(ini, 'gcode_resolution'))),
      ];
      if (SLICER_THREADS > 0) args.push('--threads', String(SLICER_THREADS));
      if (o.infillPercent >= 100) args.push('--fill-pattern', 'rectilinear');
      if (o.supports) {
        args.push('--support-material', '--support-material-auto', '--support-material-threshold', String(Math.round(90 - o.overhangAngle)));
      } else {
        args.push('--no-support-material');
      }
      if (o.upAxis === 'y') args.push('--rotate-x', '90');
      args.push(file);

      const started = Date.now();
      await run(args, SLICE_TIMEOUT_MS, (line) => {
        const p = parseProgressLine(line);
        // Stages can report slightly out of order (89 then 88): never go backwards.
        if (p && p.pct >= progress.pct) Object.assign(progress, p);
      });
      progress.stage = 'Reading results';
      progress.pct = 99;
      const stats = await readGcodeStats(gcode);
      return { ...stats, sliceMs: Date.now() - started };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, progress);
}

/** PrusaSlicer writes its totals near the end of the file. */
async function readGcodeStats(file) {
  const fh = await open(file, 'r');
  let tail;
  try {
    const { size } = await fh.stat();
    const len = Math.min(size, 1024 * 1024);
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, size - len);
    tail = buf.toString('utf8');
  } finally {
    await fh.close();
  }
  const pick = (re) => {
    const m = tail.match(re);
    return m ? Number(m[1]) : null;
  };
  const grams = pick(/^; total filament used \[g\] = ([\d.]+)/m) ?? pick(/^; filament used \[g\] = ([\d.]+)/m);
  const filamentMm = pick(/^; filament used \[mm\] = ([\d.]+)/m);
  const cm3 = pick(/^; filament used \[cm3\] = ([\d.]+)/m);
  const timeText = tail.match(/^; estimated printing time \(normal mode\) = (.+)$/m)?.[1]?.trim();
  const firstLayer = pick(/^; first_layer_height = ([\d.]+)/m);
  if (grams === null || !timeText) throw new SlicerError('The slicer finished but did not report weight or time.');
  return { grams, filamentMm, cm3, printSeconds: parseDuration(timeText), firstLayerHeight: firstLayer };
}

export function parseDuration(text) {
  let s = 0;
  for (const [, n, unit] of text.matchAll(/(\d+)\s*([dhms])/g)) s += Number(n) * { d: 86400, h: 3600, m: 60, s: 1 }[unit];
  return s;
}
