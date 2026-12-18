import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ModelStage, type PreviewState, type UploadState } from './components/ModelStage';
import { QuotePanel, type PriceStatus } from './components/QuotePanel';
import { SettingsPage } from './components/SettingsPage';
import { ServerPill, UploadHero } from './components/UploadHero';
import { ApiError, getHealth, sliceModel, uploadModel, type UploadResult } from './lib/api';
import type { MeshStats } from './lib/geometry';
import { extensionOf, PREVIEW_EXTENSIONS, PREVIEW_LIMIT_BYTES, sampleModelFile, UPLOAD_EXTENSIONS, type UpAxis } from './lib/loadModel';
import { parseLocally } from './lib/localParse';
import { calculateQuote, findMaterial, fmtBytes, geometryFromStats, sliceRequestFor, UNIT_SCALE, type ModelGeometry, type QuoteOptions, type SliceResult } from './lib/pricing';
import { loadSettings, saveSettings, type ShopSettings } from './lib/settings';

export type ServerState = { status: 'checking' } | { status: 'online'; maxUploadMb: number; slicer: string } | { status: 'offline'; error: string };

const DEFAULT_OPTIONS: QuoteOptions = {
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
const OPTIONS_KEY = 'print-quote:options:v2';
const OWNER_KEY = 'print-quote:owner-view';

interface Job {
  id: number;
  file: File;
}

type SliceState = { key: string; status: 'slicing' } | { key: string; status: 'done'; result: SliceResult } | { key: string; status: 'error'; error: string };

export default function App() {
  const route = useHashRoute();
  const [settings, setSettings] = useState<ShopSettings>(loadSettings);
  const [saveFailed, setSaveFailed] = useState(false);
  const [ownerView, setOwnerView] = useState(() => readStored(OWNER_KEY, '1') === '1');
  const [options, setOptions] = useState<QuoteOptions>(() => ({ ...DEFAULT_OPTIONS, ...readJson(OPTIONS_KEY), quantity: 1, scalePercent: 100, units: 'mm' }));
  const server = useServer();

  const [job, setJob] = useState<Job | null>(null);
  const [heroError, setHeroError] = useState<string | null>(null);
  const [up, setUp] = useState<UpAxis>('z');
  const [preview, setPreview] = useState<PreviewState>({ status: 'loading' });
  const [localStats, setLocalStats] = useState<MeshStats | null>(null);
  const [upload, setUpload] = useState<UploadState>({ status: 'skipped' });
  const [serverModel, setServerModel] = useState<UploadResult | null>(null);
  const [slice, setSlice] = useState<SliceState | null>(null);
  const sliceCache = useRef(new Map<string, SliceResult>());
  const jobCounter = useRef(0);
  /** Bumped to upload the same file again (the server forgot it after a restart). */
  const [uploadNonce, setUploadNonce] = useState(0);
  const reuploads = useRef(0);

  useEffect(() => setSaveFailed(!saveSettings(settings)), [settings]);
  useEffect(() => writeStored(OWNER_KEY, ownerView ? '1' : '0'), [ownerView]);
  useEffect(() => {
    const { quantity: _q, scalePercent: _s, units: _u, ...remember } = options;
    writeStored(OPTIONS_KEY, JSON.stringify(remember));
  }, [options]);

  const serverOnline = server.status === 'online';

  // ---- Start a new job ----------------------------------------------------------------
  const startJob = (file: File) => {
    const ext = extensionOf(file.name);
    if (!UPLOAD_EXTENSIONS.includes(ext)) {
      setHeroError(`"${file.name}" isn't a 3D model file. Use STL, 3MF, OBJ or STEP.`);
      return;
    }
    if (server.status === 'online' && file.size > server.maxUploadMb * 1024 * 1024) {
      setHeroError(`"${file.name}" is ${fmtBytes(file.size)}. The server accepts files up to ${server.maxUploadMb} MB.`);
      return;
    }
    if (!serverOnline && (!PREVIEW_EXTENSIONS.includes(ext) || file.size > PREVIEW_LIMIT_BYTES)) {
      setHeroError(`${ext === '.step' || ext === '.stp' ? 'STEP files' : 'Files this large'} need the slicer server, and it isn't reachable right now.`);
      return;
    }
    setHeroError(null);
    setUp(ext === '.obj' ? 'y' : 'z');
    setLocalStats(null);
    setServerModel(null);
    setSlice(null);
    reuploads.current = 0;
    setOptions((o) => ({ ...o, scalePercent: 100, units: 'mm', quantity: 1 }));
    setJob({ id: ++jobCounter.current, file });
  };

  // ---- Local preview (Web Worker) -------------------------------------------------------
  useEffect(() => {
    if (!job) return;
    const { file } = job;
    const ext = extensionOf(file.name);
    if (!PREVIEW_EXTENSIONS.includes(ext)) {
      setPreview({ status: 'none', reason: 'No 3D preview for STEP files. The slicer still measures and prices it.' });
      return;
    }
    if (file.size > PREVIEW_LIMIT_BYTES) {
      setPreview({ status: 'none', reason: `Preview is off for files over ${fmtBytes(PREVIEW_LIMIT_BYTES)} to keep the browser fast. The slicer still handles it.` });
      return;
    }
    setPreview({ status: 'loading' });
    const task = parseLocally(file, up, settings.overhangAngle);
    let live = true;
    task.promise.then(
      (m) => {
        if (!live) return;
        setLocalStats(m.stats);
        setPreview({ status: 'ready', positions: m.positions, overhangMask: m.stats.overhangMask });
        // Tiny models are almost always in cm.
        if (Math.max(m.stats.size.x, m.stats.size.y, m.stats.size.z) < 2) setOptions((o) => ({ ...o, units: 'cm' }));
      },
      (e: Error) => {
        if (!live) return;
        setLocalStats(null);
        setPreview({ status: 'none', reason: e.message.startsWith('Could not read') ? 'The browser could not read this file for a preview.' : `Preview unavailable: ${e.message}` });
      },
    );
    return () => {
      live = false;
      task.cancel();
    };
  }, [job, up, settings.overhangAngle]);

  // ---- Upload to the slicer server -------------------------------------------------------
  useEffect(() => {
    if (!job) return;
    if (!serverOnline) {
      setUpload({ status: 'skipped' });
      return;
    }
    setUpload({ status: 'uploading', progress: 0 });
    const task = uploadModel(job.file, (f) => setUpload(f >= 1 ? { status: 'measuring' } : { status: 'uploading', progress: f }));
    let live = true;
    task.promise.then(
      (r) => {
        if (!live) return;
        setServerModel(r);
        setUpload({ status: 'done' });
      },
      (e: Error) => live && setUpload({ status: 'error', error: e.message }),
    );
    return () => {
      live = false;
      task.abort();
    };
  }, [job, serverOnline, uploadNonce]);

  // ---- Slice whenever something that changes the G-code changes ------------------------
  const sliceReq = useMemo(() => sliceRequestFor(options, settings, up), [options, settings, up]);
  const profile = settings.slicerProfile?.ini ?? null;
  const sliceKey = serverModel && sliceReq ? `${serverModel.id}|${JSON.stringify(sliceReq)}|${hash(profile ?? '')}` : null;

  useEffect(() => {
    if (!sliceKey || !serverModel || !sliceReq) return;
    const cached = sliceCache.current.get(sliceKey);
    if (cached) {
      setSlice({ key: sliceKey, status: 'done', result: cached });
      return;
    }
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      setSlice({ key: sliceKey, status: 'slicing' });
      sliceModel(serverModel.id, sliceReq, profile, ctrl.signal).then(
        (result) => {
          sliceCache.current.set(sliceKey, result);
          setSlice({ key: sliceKey, status: 'done', result });
        },
        (e: Error) => {
          if (e.name === 'AbortError') return;
          if (e instanceof ApiError && e.status === 410 && reuploads.current < 2) {
            // The server restarted and lost the file: send it again quietly.
            reuploads.current++;
            setServerModel(null);
            setUploadNonce((n) => n + 1);
            return;
          }
          setSlice({ key: sliceKey, status: 'error', error: e.message });
        },
      );
    }, 350);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
    // sliceKey captures serverModel, sliceReq and profile
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sliceKey]);

  // ---- Price ---------------------------------------------------------------------------
  const geometry = useMemo<ModelGeometry | null>(() => {
    if (localStats) {
      const g = geometryFromStats(localStats);
      return g.watertight === null && serverModel ? { ...g, watertight: serverModel.info.manifold } : g;
    }
    if (serverModel) {
      const s = serverModel.info.size;
      return {
        volume: serverModel.info.volume,
        size: up === 'y' ? { x: s.x, y: s.z, z: s.y } : s,
        surfaceArea: null,
        supportColumnVolume: null,
        watertight: serverModel.info.manifold,
        badEdges: 0,
      };
    }
    return null;
  }, [localStats, serverModel, up]);

  const sliced = slice && slice.key === sliceKey && slice.status === 'done' ? slice.result : null;
  const priced = useMemo(() => {
    if (!geometry) return { quote: null, error: null };
    try {
      return { quote: calculateQuote(geometry, options, settings, sliced), error: null };
    } catch (e) {
      return { quote: null, error: e instanceof Error ? e.message : 'Could not work out the price.' };
    }
  }, [geometry, options, settings, sliced]);

  const material = findMaterial(settings, options.materialId);
  const isResin = material?.process === 'resin';
  let status: PriceStatus;
  let problem: string | null = null;
  if (isResin) status = { kind: 'resin' };
  else if (sliced) status = { kind: 'exact', slicer: sliced.slicer ?? 'PrusaSlicer' };
  else if (server.status === 'checking') status = { kind: 'waiting', text: 'Connecting to slicer…' };
  else if (server.status === 'offline') status = { kind: 'estimate', reason: 'slicer offline' };
  else if (upload.status === 'uploading') status = { kind: 'waiting', text: `Uploading ${Math.round(upload.progress * 100)}%…` };
  else if (upload.status === 'measuring') status = { kind: 'waiting', text: 'Reading model…' };
  else if (upload.status === 'error') {
    status = { kind: 'estimate', reason: 'upload failed' };
    problem = upload.error;
  } else if (slice?.key === sliceKey && slice?.status === 'error') {
    status = { kind: 'estimate', reason: 'slicing failed' };
    problem = slice.error;
  } else status = { kind: 'slicing' };

  const bed = isResin ? settings.resin.buildVolume : settings.fdm.buildVolume;
  const scaleToMm = UNIT_SCALE[options.units] * (options.scalePercent / 100);

  return (
    <div className="app">
      <header className="topbar no-print">
        <a href="#/" className="brand">
          <img src="/icon.svg" width="26" height="26" alt="" />
          <span>Print Quote</span>
        </a>
        <div className="topbar__right">
          {job && route === 'quote' && <ServerPill server={server} />}
          <nav aria-label="Main" className="nav">
            <a href="#/" aria-current={route === 'quote' ? 'page' : undefined}>
              Quote
            </a>
            <a href="#/settings" aria-current={route === 'settings' ? 'page' : undefined}>
              Settings
            </a>
          </nav>
        </div>
      </header>

      <main className="main">
        {route === 'settings' ? (
          <SettingsPage settings={settings} onChange={setSettings} saveFailed={saveFailed} server={server} />
        ) : !job ? (
          <UploadHero onFile={startJob} onSample={() => startJob(sampleModelFile())} server={server} error={heroError} />
        ) : (
          <div className="workspace">
            <h1 className="visually-hidden">Quote for {job.file.name}</h1>
            <ModelStage
              name={job.file.name}
              bytes={job.file.size}
              preview={preview}
              upload={upload}
              dims={priced.quote?.size ?? null}
              volumeCm3={priced.quote?.modelVolumeCm3 ?? null}
              watertight={geometry?.watertight ?? null}
              triangles={localStats?.triangleCount ?? serverModel?.info.triangles ?? null}
              color={material?.color ?? '#888'}
              scaleToMm={scaleToMm}
              bed={bed}
              onReplace={startJob}
              onClear={() => setJob(null)}
            />
            <QuotePanel
              quote={priced.quote}
              quoteError={priced.error ?? (preview.status === 'none' && !serverModel && upload.status === 'skipped' ? preview.reason : null)}
              status={status}
              problem={problem}
              options={options}
              onChange={(patch) => setOptions((o) => ({ ...o, ...patch }))}
              up={up}
              onUp={setUp}
              settings={settings}
              ownerView={ownerView}
              onOwnerView={setOwnerView}
              modelName={job.file.name}
            />
          </div>
        )}
      </main>
    </div>
  );
}

/** Polls /api/health: once at start, then every 15 s while offline. */
function useServer(): ServerState {
  const [state, setState] = useState<ServerState>({ status: 'checking' });
  useEffect(() => {
    let timer = 0;
    let live = true;
    const check = async () => {
      try {
        const h = await getHealth();
        if (!live) return;
        if (h.ok && h.slicer) setState({ status: 'online', maxUploadMb: h.maxUploadMb, slicer: h.slicer });
        else {
          setState({ status: 'offline', error: 'The server is running but PrusaSlicer is not installed.' });
          timer = window.setTimeout(check, 15_000);
        }
      } catch {
        if (!live) return;
        setState({ status: 'offline', error: 'The quote server is not reachable.' });
        timer = window.setTimeout(check, 15_000);
      }
    };
    check();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, []);
  return state;
}

function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (h * 33) ^ s.charCodeAt(i);
  return (h >>> 0).toString(36);
}

function readStored(key: string, fallback: string): string {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeStored(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* per-browser convenience only */
  }
}

function readJson(key: string): Partial<QuoteOptions> {
  try {
    const v = JSON.parse(localStorage.getItem(key) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

function subscribeHash(cb: () => void) {
  window.addEventListener('hashchange', cb);
  return () => window.removeEventListener('hashchange', cb);
}

function useHashRoute(): 'quote' | 'settings' {
  const hash = useSyncExternalStore(subscribeHash, () => window.location.hash);
  return hash.startsWith('#/settings') ? 'settings' : 'quote';
}
