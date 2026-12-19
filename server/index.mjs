// Quote server: accepts model uploads, slices them with PrusaSlicer, and (in production)
// serves the built web app from ../dist.
//
//   PORT=8787 HOST=127.0.0.1 MAX_UPLOAD_MB=2048 MAX_JOBS=2 node server/index.mjs
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, readdir, rename, rm, stat, utimes } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { modelInfo, slice, SlicerError, slicerVersion } from './slicer.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(root, '.data'));
const UPLOAD_DIR = path.join(DATA_DIR, 'models');
const MAX_UPLOAD_BYTES = Number(process.env.MAX_UPLOAD_MB || 2048) * 1024 * 1024;
const MODEL_TTL_MS = Number(process.env.MODEL_TTL_HOURS || 24) * 3600_000;
const DIST = path.join(root, 'dist');
/** Sites allowed to call this API from a browser, e.g. https://my-app.vercel.app (comma separated, * = any). */
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);
const EXTENSIONS = ['stl', 'obj', '3mf', 'step', 'stp', 'amf'];
const MODEL_ID = new RegExp(`^[a-f0-9]{64}\\.(${EXTENSIONS.join('|')})$`);

await mkdir(UPLOAD_DIR, { recursive: true });
const version = await slicerVersion();
if (!version) console.warn('⚠  PrusaSlicer was not found. Install it (apt install prusa-slicer) or set SLICER_BIN.');

/** In-memory caches; models are content-addressed so results never go stale. */
const infoCache = new Map();
const sliceCache = new Map();
const inFlight = new Map();
/** slice key → live progress of the run */
const liveProgress = new Map();
/** app job id → slice key, so the app can ask how a slice is going */
const jobKeys = new Map();
const JOB_ID = /^[A-Za-z0-9-]{8,64}$/;

function corsHeaders(req) {
  const origin = req.headers.origin;
  if (!origin) return {};
  const allowed = ALLOWED_ORIGINS.includes('*') || ALLOWED_ORIGINS.includes(origin) || ALLOWED_ORIGINS.some((o) => o.startsWith('*.') && origin.endsWith(o.slice(1)));
  if (!allowed) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-max-age': '86400',
    vary: 'Origin',
  };
}

function send(res, status, body) {
  const json = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...(res.cors || {}) });
  res.end(json);
}

function fail(res, err) {
  const status = err instanceof SlicerError ? err.status : err.status || 500;
  if (status >= 500 && !(err instanceof SlicerError)) console.error(err);
  send(res, status, { error: err.message || 'Something went wrong on the server.' });
}

async function readJson(req, limit = 2 * 1024 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('Request too large.'), { status: 413 });
    chunks.push(c);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('Invalid JSON.'), { status: 400 });
  }
}

/** POST /api/models?name=part.stl  (raw file as the body) */
async function uploadModel(req, res, url) {
  const name = url.searchParams.get('name') || '';
  const ext = name.split('.').pop()?.toLowerCase() || '';
  if (!EXTENSIONS.includes(ext)) throw Object.assign(new Error(`Unsupported file type ".${ext}". Use STL, OBJ, 3MF or STEP.`), { status: 415 });
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > MAX_UPLOAD_BYTES) throw Object.assign(new Error(`The file is larger than the ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB limit.`), { status: 413 });

  const tmp = path.join(UPLOAD_DIR, `upload-${randomBytes(8).toString('hex')}.part`);
  const hash = createHash('sha256');
  let size = 0;
  const meter = new Transform({
    transform(chunk, _enc, cb) {
      size += chunk.length;
      if (size > MAX_UPLOAD_BYTES) return cb(Object.assign(new Error(`The file is larger than the ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB limit.`), { status: 413 }));
      hash.update(chunk);
      cb(null, chunk);
    },
  });
  try {
    await pipeline(req, meter, createWriteStream(tmp));
  } catch (e) {
    await rm(tmp, { force: true });
    if (e.status) throw e;
    throw Object.assign(new Error('The upload was interrupted.'), { status: 400 });
  }
  if (size === 0) {
    await rm(tmp, { force: true });
    throw Object.assign(new Error('The file is empty.'), { status: 400 });
  }

  const id = `${hash.digest('hex')}.${ext}`;
  const file = path.join(UPLOAD_DIR, id);
  if (existsSync(file)) await rm(tmp, { force: true });
  else await rename(tmp, file);
  await touch(file);

  let info = infoCache.get(id);
  if (!info) {
    try {
      info = await modelInfo(file);
    } catch (e) {
      await rm(file, { force: true });
      throw e;
    }
    infoCache.set(id, info);
    if (infoCache.size > 2000) infoCache.delete(infoCache.keys().next().value);
  }
  send(res, 200, { id, bytes: size, info });
}

function num(v, min, max, name) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw Object.assign(new Error(`"${name}" must be between ${min} and ${max}.`), { status: 400 });
  return n;
}

/** POST /api/slice  { modelId, layerHeight, infillPercent, supports, ... } */
async function sliceModel(req, res) {
  const b = await readJson(req);
  if (typeof b.modelId !== 'string' || !MODEL_ID.test(b.modelId)) throw Object.assign(new Error('Unknown model.'), { status: 400 });
  const file = path.join(UPLOAD_DIR, b.modelId);
  if (!existsSync(file)) throw Object.assign(new Error('The model has expired on the server. Upload it again.'), { status: 410 });
  const opts = {
    layerHeight: num(b.layerHeight, 0.02, 1.2, 'layerHeight'),
    infillPercent: Math.round(num(b.infillPercent, 0, 100, 'infillPercent')),
    supports: Boolean(b.supports),
    overhangAngle: num(b.overhangAngle ?? 50, 1, 89, 'overhangAngle'),
    scalePercent: num(b.scalePercent, 0.1, 100_000, 'scalePercent'),
    upAxis: b.upAxis === 'y' ? 'y' : 'z',
    filamentDensity: num(b.filamentDensity, 0.1, 25, 'filamentDensity'),
    maxVolumetricSpeed: num(b.maxVolumetricSpeed ?? 15, 0.5, 200, 'maxVolumetricSpeed'),
    profile: typeof b.profile === 'string' && b.profile.trim() ? b.profile : null,
  };
  const key = createHash('sha256').update(b.modelId).update(JSON.stringify(opts)).digest('hex');
  // The app polls /api/slice/progress?job=<jobId> while this request runs.
  if (typeof b.jobId === 'string' && JOB_ID.test(b.jobId)) {
    jobKeys.set(b.jobId, { key, at: Date.now() });
    if (jobKeys.size > 5000) jobKeys.delete(jobKeys.keys().next().value);
  }
  let result = sliceCache.get(key);
  if (!result) {
    // Identical requests that arrive together share one slicer run.
    let job = inFlight.get(key);
    if (!job) {
      const progress = { pct: 0, stage: 'Waiting', queued: 0 };
      liveProgress.set(key, progress);
      job = slice(file, opts, progress).finally(() => {
        inFlight.delete(key);
        liveProgress.delete(key);
      });
      inFlight.set(key, job);
    }
    result = await job;
    sliceCache.set(key, result);
    if (sliceCache.size > 5000) sliceCache.delete(sliceCache.keys().next().value);
  }
  await touch(file);
  send(res, 200, { ...result, slicer: version });
}

/** GET /api/slice/progress?job=<jobId>  →  { pct, stage, queued } */
function sliceProgress(res, url) {
  const id = url.searchParams.get('job') ?? '';
  const job = JOB_ID.test(id) ? jobKeys.get(id) : undefined;
  if (!job) return send(res, 404, { error: 'Unknown job.' });
  const p = liveProgress.get(job.key);
  if (p) return send(res, 200, { pct: p.pct, stage: p.stage, queued: p.queued });
  send(res, 200, { pct: sliceCache.has(job.key) ? 100 : 0, stage: sliceCache.has(job.key) ? 'Done' : 'Waiting', queued: 0 });
}

async function touch(file) {
  const now = new Date();
  await utimes(file, now, now).catch(() => {});
}

async function cleanup() {
  for (const name of await readdir(UPLOAD_DIR).catch(() => [])) {
    const p = path.join(UPLOAD_DIR, name);
    const s = await stat(p).catch(() => null);
    if (s && Date.now() - s.mtimeMs > MODEL_TTL_MS) {
      await rm(p, { force: true });
      infoCache.delete(name);
    }
  }
}
setInterval(cleanup, 15 * 60_000).unref();
cleanup();

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };

async function serveStatic(req, res, url) {
  if (!existsSync(DIST)) return send(res, 404, { error: 'Not found. Run "npm run build" to serve the app from this server.' });
  let rel = decodeURIComponent(url.pathname);
  let file = path.resolve(DIST, '.' + rel);
  if (!file.startsWith(DIST)) return send(res, 403, { error: 'Forbidden' });
  const s = await stat(file).catch(() => null);
  if (!s || s.isDirectory()) file = path.join(DIST, 'index.html');
  const ext = path.extname(file);
  res.writeHead(200, {
    'content-type': MIME[ext] || 'application/octet-stream',
    'cache-control': file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  createReadStream(file).pipe(res);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');
  res.cors = corsHeaders(req);
  if (req.method === 'OPTIONS') {
    res.writeHead(res.cors['access-control-allow-origin'] ? 204 : 403, res.cors);
    return res.end();
  }
  try {
    if (url.pathname === '/api/health' && req.method === 'GET') {
      return send(res, 200, { ok: Boolean(version), slicer: version, maxUploadMb: Math.round(MAX_UPLOAD_BYTES / 1024 / 1024), formats: EXTENSIONS });
    }
    if (url.pathname === '/api/models' && req.method === 'POST') return await uploadModel(req, res, url);
    if (url.pathname === '/api/slice' && req.method === 'POST') return await sliceModel(req, res);
    if (url.pathname === '/api/slice/progress' && req.method === 'GET') return sliceProgress(res, url);
    if (url.pathname.startsWith('/api/')) return send(res, 404, { error: 'Not found' });
    if (req.method === 'GET' || req.method === 'HEAD') return await serveStatic(req, res, url);
    send(res, 405, { error: 'Method not allowed' });
  } catch (e) {
    if (!res.headersSent) fail(res, e);
    else res.destroy();
  }
});
server.requestTimeout = 0; // big uploads on slow connections
server.headersTimeout = 60_000;
server.listen(PORT, HOST, () => {
  console.log(`Quote server on http://${HOST}:${PORT}  ·  slicer: ${version ?? 'MISSING'}  ·  upload limit ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB  ·  CORS: ${ALLOWED_ORIGINS.join(', ') || 'same origin only'}`);
});
