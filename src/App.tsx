import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { ModelStage, type PreviewState, type UploadState } from './components/ModelStage';
import { viewerSnapshot } from './components/ModelViewer';
import { QuoteDocument } from './components/QuoteDocument';
import { QuotePanel, type PriceStatus } from './components/QuotePanel';
import { SettingsPage } from './components/SettingsPage';
import { ServerPill, UploadHero } from './components/UploadHero';
import { ApiError, getHealth, getSliceProgress, newJobId, sliceModel, uploadModel, type SliceProgress, type UploadResult } from './lib/api';
import type { MeshStats } from './lib/geometry';
import { extensionOf, PREVIEW_EXTENSIONS, PREVIEW_LIMIT_BYTES, sampleModelFile, UPLOAD_EXTENSIONS, type UpAxis } from './lib/loadModel';
import { parseLocally } from './lib/localParse';
import { calculateQuote, findMaterial, fmtBytes, geometryFromStats, sliceRequestFor, UNIT_SCALE, type ModelGeometry, type QuoteOptions, type SliceResult } from './lib/pricing';
import { buildCustomerQuote, decodeCustomerQuote, type CustomerQuote } from './lib/customerQuote';
import { DEFAULT_SETTINGS, loadSettings, saveSettings, type ShopSettings } from './lib/settings';
import { useBrandColor, useTheme } from './lib/theme';
import { useCreep } from './lib/useCreep';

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

type SliceState = { key: string; status: 'slicing'; jobId: string } | { key: string; status: 'done'; result: SliceResult } | { key: string; status: 'error'; error: string };

export default function App() {
  const hashValue = useSyncExternalStore(subscribeHash, () => window.location.hash);
  const route: 'quote' | 'settings' | 'shared' = hashValue.startsWith('#/settings') ? 'settings' : hashValue.startsWith('#/q/') ? 'shared' : 'quote';
  const shared = useSharedQuote(route === 'shared' ? hashValue.slice(4) : null);
  const [theme, toggleTheme] = useTheme();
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
  const [thumb, setThumb] = useState<string | null>(null);
  const sliceCache = useRef(new Map<string, SliceResult>());
  const jobCounter = useRef(0);
  /** Bumped to upload the same file again (the server forgot it after a restart). */
  const [uploadNonce, setUploadNonce] = useState(0);
  const reuploads = useRef(0);

  useEffect(() => setSaveFailed(!saveSettings(settings)), [settings]);
  useBrandColor(route === 'shared' && shared.status === 'ready' ? shared.cq.shop.color : settings.brandColor);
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
    setThumb(null);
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
      const jobId = newJobId();
      setSlice({ key: sliceKey, status: 'slicing', jobId });
      sliceModel(serverModel.id, sliceReq, profile, ctrl.signal, jobId).then(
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

  // ---- Live slicer progress (polled while a slice runs) ----------------------------------
  const [sliceProgress, setSliceProgress] = useState<{ jobId: string; p: SliceProgress } | null>(null);
  const slicingJob = slice?.status === 'slicing' && slice.key === sliceKey ? slice.jobId : null;
  useEffect(() => {
    if (!slicingJob) return;
    const ctrl = new AbortController();
    let timer = 0;
    const poll = async () => {
      try {
        const p = await getSliceProgress(slicingJob, ctrl.signal);
        setSliceProgress({ jobId: slicingJob, p });
      } catch {
        /* not started yet, or an older server without progress: keep the indeterminate bar */
      }
      if (!ctrl.signal.aborted) timer = window.setTimeout(poll, 700);
    };
    timer = window.setTimeout(poll, 400);
    return () => {
      ctrl.abort();
      window.clearTimeout(timer);
    };
  }, [slicingJob]);
  const liveSlice = sliceProgress && sliceProgress.jobId === slicingJob ? sliceProgress.p : null;
  const slicePct = useCreep(liveSlice && !liveSlice.queued ? liveSlice.pct : null);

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
  else if (sliced) status = { kind: 'exact' };
  else if (server.status === 'checking') status = { kind: 'working', step: 'connect' };
  else if (server.status === 'offline') status = { kind: 'estimate', reason: 'slicer offline' };
  else if (upload.status === 'uploading') status = { kind: 'working', step: 'upload', pct: upload.progress };
  else if (upload.status === 'measuring') status = { kind: 'working', step: 'read' };
  else if (upload.status === 'error') {
    status = { kind: 'estimate', reason: 'upload failed' };
    problem = upload.error;
  } else if (slice?.key === sliceKey && slice?.status === 'error') {
    status = { kind: 'estimate', reason: 'slicing failed' };
    problem = slice.error;
  } else status = { kind: 'working', step: 'slice', pct: slicePct !== null ? slicePct / 100 : undefined, stage: liveSlice?.stage, queued: liveSlice?.queued };

  const cq = useMemo<CustomerQuote | null>(() => (priced.quote && job ? buildCustomerQuote(priced.quote, options, settings, job.file.name) : null), [priced.quote, options, settings, job]);

  const printQuote = () => {
    // Grab a clean 3D thumbnail, render it into the printable quote, then print.
    flushSync(() => setThumb(viewerSnapshot.current?.() ?? null));
    window.print();
  };

  const bed = isResin ? settings.resin.buildVolume : settings.fdm.buildVolume;
  const scaleToMm = UNIT_SCALE[options.units] * (options.scalePercent / 100);

  const customName = settings.shopName.trim() && settings.shopName !== DEFAULT_SETTINGS.shopName ? settings.shopName.trim() : null;

  return (
    <div className="app">
      <header className="topbar no-print">
        {route === 'shared' ? (
          <span className="brand">{shared.status === 'ready' && shared.cq.shop.name ? shared.cq.shop.name : 'Quote'}</span>
        ) : (
          <a href="#/" className="brand">
            {settings.logo ? <img src={settings.logo} width="28" height="28" alt="" className="brand__logo" /> : <img src="/icon.svg" width="26" height="26" alt="" />}
            <span>{customName ?? 'Print Quote'}</span>
          </a>
        )}
        <div className="topbar__right">
          {job && route === 'quote' && <ServerPill server={server} />}
          {route !== 'shared' && (
            <nav aria-label="Main" className="nav">
              <a href="#/" aria-current={route === 'quote' ? 'page' : undefined}>
                Quote
              </a>
              <a href="#/settings" aria-current={route === 'settings' ? 'page' : undefined}>
                Settings
              </a>
            </nav>
          )}
          <button type="button" className="icon-btn theme-btn" onClick={toggleTheme} aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'} title={theme === 'dark' ? 'Light theme' : 'Dark theme'}>
            {theme === 'dark' ? (
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <circle cx="10" cy="10" r="3.5" />
                <path d="M10 2.5v1.5M10 16v1.5M2.5 10H4M16 10h1.5M4.7 4.7l1 1M14.3 14.3l1 1M4.7 15.3l1-1M14.3 5.7l1-1" />
              </svg>
            ) : (
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <path d="M16.5 12.2A6.8 6.8 0 0 1 7.8 3.5a6.8 6.8 0 1 0 8.7 8.7Z" />
              </svg>
            )}
          </button>
        </div>
      </header>

      <main className="main">
        {route === 'shared' ? (
          <SharedQuote state={shared} />
        ) : route === 'settings' ? (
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
              slicing={status.kind === 'working' && status.step === 'slice' ? { pct: status.pct, queued: status.queued ?? 0 } : null}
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
              cq={cq}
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
              onPrint={printQuote}
            />
            {cq && <QuoteDocument cq={cq} logo={settings.logo || undefined} thumb={thumb} className="quote-doc--print" />}
          </div>
        )}
      </main>
    </div>
  );
}

type SharedState = { status: 'loading' } | { status: 'ready'; cq: CustomerQuote } | { status: 'error' };

function useSharedQuote(data: string | null): SharedState {
  const [state, setState] = useState<{ data: string; value: SharedState } | null>(null);
  useEffect(() => {
    if (!data) return;
    let live = true;
    Promise.resolve()
      .then(() => decodeCustomerQuote(decodeURIComponent(data)))
      .then(
      (cq) => live && setState({ data, value: { status: 'ready', cq } }),
      () => live && setState({ data, value: { status: 'error' } }),
    );
    return () => {
      live = false;
    };
  }, [data]);
  return state && state.data === data ? state.value : { status: 'loading' };
}

function SharedQuote({ state }: { state: SharedState }) {
  if (state.status === 'loading') {
    return (
      <p className="shared__msg" role="status">
        <span className="spinner" aria-hidden="true" /> Opening quote…
      </p>
    );
  }
  if (state.status === 'error') {
    return (
      <div className="shared__msg">
        <h1>This quote link doesn't work</h1>
        <p>It may have been cut off when it was copied. Ask the shop to send it again.</p>
        <a className="btn btn--soft" href="#/">
          Make a new quote
        </a>
      </div>
    );
  }
  return (
    <div className="shared">
      <h1 className="visually-hidden">Quote {state.cq.no}</h1>
      <QuoteDocument cq={state.cq} className="quote-doc--screen" />
      <div className="shared__actions no-print">
        <button type="button" className="btn btn--primary" onClick={() => window.print()}>
          Save PDF
        </button>
      </div>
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
