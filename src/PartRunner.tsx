import { useEffect, useMemo, useRef, useState } from 'react';
import type { ServerState } from './App';
import type { PreviewState, UploadState } from './components/ModelStage';
import type { PriceStatus } from './components/QuotePanel';
import { ApiError, getSliceProgress, newJobId, sliceModel, uploadModel, type SliceProgress, type UploadResult } from './lib/api';
import type { MeshStats } from './lib/geometry';
import { extensionOf, PREVIEW_EXTENSIONS, PREVIEW_LIMIT_BYTES, type UpAxis } from './lib/loadModel';
import { parseLocally } from './lib/localParse';
import { findMaterial, fmtBytes, geometryFromStats, sliceRequestFor, type ModelGeometry, type QuoteOptions, type SliceResult } from './lib/pricing';
import type { ShopSettings } from './lib/settings';
import { useCreep } from './lib/useCreep';

/** One file in the order. */
export interface Part {
  id: number;
  file: File;
  options: QuoteOptions;
  up: UpAxis;
}

/** Everything the app needs to know about one file while it is being priced. */
export interface PartView {
  preview: PreviewState;
  localStats: MeshStats | null;
  upload: UploadState;
  serverModel: UploadResult | null;
  geometry: ModelGeometry | null;
  sliced: SliceResult | null;
  status: PriceStatus;
  /** Why the exact price is not available (upload or slicer error). */
  problem: string | null;
  /** Set when the file can't be priced at all (unreadable and no server). */
  failed: string | null;
}

type SliceState = { key: string; status: 'slicing'; jobId: string } | { key: string; status: 'done'; result: SliceResult } | { key: string; status: 'error'; error: string };

interface Props {
  part: Part;
  server: ServerState;
  settings: ShopSettings;
  /** Shared across parts so the same file + options never slices twice. */
  sliceCache: Map<string, SliceResult>;
  onView: (id: number, view: PartView) => void;
  /** The model is tiny: it was probably drawn in cm. */
  onTiny: (id: number) => void;
}

/** Browsers choke when several big models are parsed or uploaded at once: take turns. */
const parseSlots = createLimiter(2);
const uploadSlots = createLimiter(2);

/** Runs one file through preview → upload → slice and reports back. Renders nothing. */
export function PartRunner({ part, server, settings, sliceCache, onView, onTiny }: Props) {
  const { file, up, options } = part;
  const serverOnline = server.status === 'online';
  const [preview, setPreview] = useState<PreviewState>({ status: 'loading' });
  const [localStats, setLocalStats] = useState<MeshStats | null>(null);
  const [upload, setUpload] = useState<UploadState>({ status: 'skipped' });
  const [serverModel, setServerModel] = useState<UploadResult | null>(null);
  const [slice, setSlice] = useState<SliceState | null>(null);
  /** Bumped to upload the same file again (the server forgot it after a restart). */
  const [uploadNonce, setUploadNonce] = useState(0);
  const reuploads = useRef(0);
  /** Bumped to try a slice again after the connection dropped (server restarting). */
  const [retryNonce, setRetryNonce] = useState(0);
  const retries = useRef(0);
  const tinyChecked = useRef(false);

  // ---- Local preview (Web Worker) -------------------------------------------------------
  useEffect(() => {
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
    let live = true;
    let cancel = () => {};
    let release = () => {};
    parseSlots.acquire().then((done) => {
      release = done;
      if (!live) return done();
      const task = parseLocally(file, up, settings.overhangAngle);
      cancel = task.cancel;
      task.promise.then(
        (m) => {
          done();
          if (!live) return;
          setLocalStats(m.stats);
          setPreview({ status: 'ready', positions: m.positions, overhangMask: m.stats.overhangMask });
          // Tiny models are almost always in cm.
          if (!tinyChecked.current && Math.max(m.stats.size.x, m.stats.size.y, m.stats.size.z) < 2) onTiny(part.id);
          tinyChecked.current = true;
        },
        (e: Error) => {
          done();
          if (!live) return;
          setLocalStats(null);
          setPreview({ status: 'none', reason: e.message.startsWith('Could not read') ? 'The browser could not read this file for a preview.' : `Preview unavailable: ${e.message}` });
        },
      );
    });
    return () => {
      live = false;
      cancel();
      release();
    };
    // onTiny and part.id are stable for this part
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, up, settings.overhangAngle]);

  // ---- Upload to the slicer server -------------------------------------------------------
  useEffect(() => {
    if (!serverOnline) {
      setUpload({ status: 'skipped' });
      return;
    }
    setUpload({ status: 'uploading', progress: 0 });
    let live = true;
    let abort = () => {};
    let release = () => {};
    uploadSlots.acquire().then((done) => {
      release = done;
      if (!live) return done();
      const task = uploadModel(file, (f) => live && setUpload(f >= 1 ? { status: 'measuring' } : { status: 'uploading', progress: f }));
      abort = task.abort;
      task.promise.then(
        (r) => {
          done();
          if (!live) return;
          setServerModel(r);
          setUpload({ status: 'done' });
        },
        (e: Error) => {
          done();
          if (live) setUpload({ status: 'error', error: e.message });
        },
      );
    });
    return () => {
      live = false;
      abort();
      release();
    };
  }, [file, serverOnline, uploadNonce]);

  // ---- Slice whenever something that changes the G-code changes ------------------------
  const sliceReq = useMemo(() => sliceRequestFor(options, settings, up), [options, settings, up]);
  const profile = settings.slicerProfile?.ini ?? null;
  const sliceKey = serverModel && sliceReq ? `${serverModel.id}|${JSON.stringify(sliceReq)}|${hash(profile ?? '')}` : null;

  useEffect(() => {
    if (!sliceKey || !serverModel || !sliceReq) return;
    const cached = sliceCache.get(sliceKey);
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
          sliceCache.set(sliceKey, result);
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
          // Connection dropped or the server is restarting (free hosting does this): try again shortly.
          // Not for 504 (too slow) or 507 (too big): those would fail the same way again.
          const dropped = !(e instanceof ApiError) || e.status === 0 || e.status === 502 || e.status === 503;
          if (dropped && retries.current < 3) {
            retries.current++;
            window.setTimeout(() => setRetryNonce((n) => n + 1), 3000 * retries.current);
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
  }, [sliceKey, retryNonce]);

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

  // ---- What we know so far ---------------------------------------------------------------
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
  const isResin = findMaterial(settings, options.materialId)?.process === 'resin';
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

  // Nothing to price until the shape is known, even for resin or offline estimates.
  const stillTrying = preview.status === 'loading' || server.status === 'checking' || upload.status === 'uploading' || upload.status === 'measuring';
  const failed = !geometry && !stillTrying && preview.status === 'none' && !serverModel ? (problem ?? preview.reason) : null;
  if (!geometry && !failed && status.kind !== 'working') status = { kind: 'working', step: upload.status === 'uploading' ? 'upload' : 'read' };

  const view: PartView = { preview, localStats, upload, serverModel, geometry, sliced, status, problem, failed };
  const signature = JSON.stringify([preview.status, localStats?.triangleCount, upload, serverModel?.id, geometry, sliced, status, problem, failed]);
  useEffect(() => {
    onView(part.id, view);
    // signature covers everything in view (positions arrays only change with preview.status)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, preview]);

  return null;
}

function createLimiter(max: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return {
    /** Resolves with a release function once a slot is free. */
    acquire(): Promise<() => void> {
      return new Promise((resolve) => {
        const go = () => {
          active++;
          let released = false;
          resolve(() => {
            if (released) return;
            released = true;
            active--;
            waiting.shift()?.();
          });
        };
        if (active < max) go();
        else waiting.push(go);
      });
    },
  };
}

function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (h * 33) ^ s.charCodeAt(i);
  return (h >>> 0).toString(36);
}
