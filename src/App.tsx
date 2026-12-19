import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { ModelStage } from './components/ModelStage';
import { viewerSnapshot } from './components/ModelViewer';
import { QuoteDocument } from './components/QuoteDocument';
import { QuotePanel, type PartRow, type PriceStatus } from './components/QuotePanel';
import { SettingsPage } from './components/SettingsPage';
import { ServerPill, UploadHero } from './components/UploadHero';
import { getHealth } from './lib/api';
import { extensionOf, PREVIEW_EXTENSIONS, PREVIEW_LIMIT_BYTES, sampleModelFile, UPLOAD_EXTENSIONS, type UpAxis } from './lib/loadModel';
import { calculateOrder, findMaterial, fmtBytes, splitCents, UNIT_SCALE, type QuoteOptions, type SliceResult } from './lib/pricing';
import { buildCustomerQuote, decodeCustomerQuote, type CustomerQuote } from './lib/customerQuote';
import { DEFAULT_SETTINGS, loadSettings, saveSettings, type ShopSettings } from './lib/settings';
import { useBrandColor, useTheme } from './lib/theme';
import { PartRunner, type Part, type PartView } from './PartRunner';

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

/** Options that follow the selected file to every file while "same settings" is on. */
const SHARED_KEYS = ['materialId', 'qualityId', 'infillPercent', 'supports', 'postProcessId'] as const;

export default function App() {
  const hashValue = useSyncExternalStore(subscribeHash, () => window.location.hash);
  const route: 'quote' | 'settings' | 'shared' = hashValue.startsWith('#/settings') ? 'settings' : hashValue.startsWith('#/q/') ? 'shared' : 'quote';
  const shared = useSharedQuote(route === 'shared' ? hashValue.slice(4) : null);
  const [theme, toggleTheme] = useTheme();
  const [settings, setSettings] = useState<ShopSettings>(loadSettings);
  const [saveFailed, setSaveFailed] = useState(false);
  const [ownerView, setOwnerView] = useState(() => readStored(OWNER_KEY, '1') === '1');
  /** Remembered choices, used for new files. */
  const [defaults, setDefaults] = useState<QuoteOptions>(() => ({ ...DEFAULT_OPTIONS, ...readJson(OPTIONS_KEY), quantity: 1, scalePercent: 100, units: 'mm' }));
  const server = useServer();

  const [parts, setParts] = useState<Part[]>([]);
  const [views, setViews] = useState<Record<number, PartView>>({});
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [linked, setLinked] = useState(true);
  const [heroError, setHeroError] = useState<string | null>(null);
  const [addNotice, setAddNotice] = useState<string | null>(null);
  const [thumb, setThumb] = useState<string | null>(null);
  const sliceCache = useRef(new Map<string, SliceResult>());
  const partCounter = useRef(0);

  useEffect(() => setSaveFailed(!saveSettings(settings)), [settings]);
  useBrandColor(route === 'shared' && shared.status === 'ready' ? shared.cq.shop.color : settings.brandColor);
  useEffect(() => writeStored(OWNER_KEY, ownerView ? '1' : '0'), [ownerView]);
  useEffect(() => {
    const { quantity: _q, scalePercent: _s, units: _u, ...remember } = defaults;
    writeStored(OPTIONS_KEY, JSON.stringify(remember));
  }, [defaults]);

  const selected = parts.find((p) => p.id === selectedId) ?? parts[0] ?? null;
  const multi = parts.length > 1;

  // ---- Add files -------------------------------------------------------------------------
  const addFiles = (files: File[], replace: boolean) => {
    const errors: string[] = [];
    const ok: File[] = [];
    for (const file of files) {
      const ext = extensionOf(file.name);
      if (!UPLOAD_EXTENSIONS.includes(ext)) errors.push(`"${file.name}" isn't a 3D model file. Use STL, 3MF, OBJ or STEP.`);
      else if (server.status === 'online' && file.size > server.maxUploadMb * 1024 * 1024) errors.push(`"${file.name}" is ${fmtBytes(file.size)}. The server accepts files up to ${server.maxUploadMb} MB.`);
      else if (server.status !== 'online' && (!PREVIEW_EXTENSIONS.includes(ext) || file.size > PREVIEW_LIMIT_BYTES))
        errors.push(`"${file.name}": ${ext === '.step' || ext === '.stp' ? 'STEP files' : 'files this large'} need the slicer server, and it isn't reachable right now.`);
      else ok.push(file);
    }
    const error = errors.length ? (errors.length > 2 ? `${errors.slice(0, 2).join(' ')} (+${errors.length - 2} more)` : errors.join(' ')) : null;
    if (!ok.length) {
      if (replace || !parts.length) setHeroError(error);
      else setAddNotice(error);
      return;
    }
    const base = selected?.options ?? defaults;
    const fresh: Part[] = ok.map((file) => ({
      id: ++partCounter.current,
      file,
      up: extensionOf(file.name) === '.obj' ? 'y' : 'z',
      options: { ...base, quantity: 1, scalePercent: 100, units: 'mm' },
    }));
    setHeroError(null);
    setAddNotice(error);
    setThumb(null);
    if (replace) {
      setParts(fresh);
      setViews({});
    } else {
      setParts((ps) => [...ps, ...fresh]);
    }
    setSelectedId(fresh[0].id);
  };

  const removePart = (id: number) => {
    const i = parts.findIndex((p) => p.id === id);
    const rest = parts.filter((p) => p.id !== id);
    setParts(rest);
    setViews(({ [id]: _gone, ...v }) => v);
    if (selectedId === id) setSelectedId(rest[Math.min(i, rest.length - 1)]?.id ?? null);
    setAddNotice(null);
  };

  const clearAll = () => {
    setParts([]);
    setViews({});
    setSelectedId(null);
    setAddNotice(null);
  };

  const changeOptions = (patch: Partial<QuoteOptions>) => {
    if (!selected) return;
    const sharedPatch: Partial<QuoteOptions> = {};
    for (const k of SHARED_KEYS) if (k in patch) Object.assign(sharedPatch, { [k]: patch[k] });
    // Turnaround is for the whole order.
    if ('urgencyId' in patch) sharedPatch.urgencyId = patch.urgencyId;
    const others: Partial<QuoteOptions> = linked ? sharedPatch : 'urgencyId' in patch ? { urgencyId: patch.urgencyId } : {};
    setParts((ps) =>
      ps.map((p) => {
        if (p.id === selected.id) return { ...p, options: { ...p.options, ...patch } };
        return Object.keys(others).length ? { ...p, options: { ...p.options, ...others } } : p;
      }),
    );
    setDefaults((d) => ({ ...d, ...sharedPatch }));
  };

  const changeLinked = (on: boolean) => {
    setLinked(on);
    if (!on || !selected) return;
    const pick: Partial<QuoteOptions> = {};
    for (const k of SHARED_KEYS) Object.assign(pick, { [k]: selected.options[k] });
    setParts((ps) => ps.map((p) => ({ ...p, options: { ...p.options, ...pick } })));
  };

  const setUp = (up: UpAxis) => selected && setParts((ps) => ps.map((p) => (p.id === selected.id ? { ...p, up } : p)));

  const onView = useCallback((id: number, view: PartView) => setViews((v) => ({ ...v, [id]: view })), []);
  const onTiny = useCallback((id: number) => setParts((ps) => ps.map((p) => (p.id === id ? { ...p, options: { ...p.options, units: 'cm' } } : p))), []);

  // ---- Price -----------------------------------------------------------------------------
  const ready = parts.filter((p) => views[p.id]?.geometry);
  const urgencyId = parts[0]?.options.urgencyId ?? defaults.urgencyId;
  const priced = useMemo(() => {
    if (!ready.length) return { quote: null, error: null };
    try {
      const quote = calculateOrder(
        ready.map((p) => ({ geo: views[p.id].geometry!, options: p.options, sliced: views[p.id].sliced, name: p.file.name })),
        settings,
        urgencyId,
      );
      for (const p of parts) if (views[p.id]?.failed) quote.warnings.push(`${p.file.name} couldn't be read, so it isn't in the price. ${views[p.id].failed}`);
      return { quote, error: null };
    } catch (e) {
      return { quote: null, error: e instanceof Error ? e.message : 'Could not work out the price.' };
    }
    // ready is derived from parts and views
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parts, views, settings, urgencyId]);

  const selView = selected ? views[selected.id] : undefined;
  const selIndex = selected ? ready.findIndex((p) => p.id === selected.id) : -1;
  const selQuote = priced.quote && selIndex >= 0 ? priced.quote.parts[selIndex] : null;

  // One file: its own progress. Several: how far the whole order is.
  let status: PriceStatus = selView?.status ?? { kind: 'working', step: 'connect' };
  let problem = selView?.problem ?? null;
  if (multi) {
    const all = parts.map((p) => views[p.id]?.status ?? ({ kind: 'working', step: 'connect' } as PriceStatus));
    const working = all.filter((s) => s.kind === 'working');
    const done = all.length - working.length;
    if (working.length) {
      const progress = all.reduce((a, s) => a + partProgress(s), 0) / all.length;
      status = { kind: 'working', step: 'slice', pct: progress, files: { done, total: all.length } };
    } else if (all.some((s) => s.kind === 'estimate')) {
      const n = all.filter((s) => s.kind === 'estimate').length;
      status = { kind: 'estimate', reason: `${n} of ${all.length} files not sliced` };
    } else status = all.every((s) => s.kind === 'resin') ? { kind: 'resin' } : { kind: 'exact' };
    problem = selView?.problem ? `${selected!.file.name}: ${selView.problem}` : null;
  }

  const cq = useMemo<CustomerQuote | null>(
    () => (priced.quote ? buildCustomerQuote(priced.quote, ready.map((p) => ({ name: p.file.name, options: p.options })), settings) : null),
    // ready is derived from parts and views
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [priced.quote, settings],
  );

  const printQuote = () => {
    // One file: grab a clean 3D thumbnail for the printable quote, then print.
    flushSync(() => setThumb(multi ? null : (viewerSnapshot.current?.() ?? null)));
    window.print();
  };

  const selMaterial = selected ? findMaterial(settings, selected.options.materialId) : undefined;
  const bed = selMaterial?.process === 'resin' ? settings.resin.buildVolume : settings.fdm.buildVolume;
  const scaleToMm = selected ? UNIT_SCALE[selected.options.units] * (selected.options.scalePercent / 100) : 1;
  const selStatus = selView?.status;

  const rowPrices = priced.quote ? splitCents(priced.quote.parts.map((q) => q.price), priced.quote.total) : [];
  const partRows: PartRow[] = parts.map((p) => {
    const v = views[p.id];
    const i = ready.findIndex((r) => r.id === p.id);
    const q = priced.quote && i >= 0 ? priced.quote.parts[i] : null;
    return {
      id: p.id,
      name: p.file.name,
      qty: Math.max(1, Math.floor(p.options.quantity)),
      color: findMaterial(settings, p.options.materialId)?.color ?? '#888',
      material: findMaterial(settings, p.options.materialId)?.name ?? '',
      grams: q?.gramsPerPart ?? null,
      price: q ? rowPrices[i] : null,
      status: v?.failed ? { kind: 'estimate', reason: 'not readable' } : (v?.status ?? { kind: 'working', step: 'connect' }),
      failed: v?.failed ?? null,
    };
  });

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
          {selected && route === 'quote' && <ServerPill server={server} />}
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
        ) : !selected ? (
          <UploadHero onFiles={(files) => addFiles(files, true)} onSample={() => addFiles([sampleModelFile()], true)} server={server} error={heroError} />
        ) : (
          <div className="workspace">
            <h1 className="visually-hidden">Quote for {multi ? `${parts.length} files` : selected.file.name}</h1>
            {parts.map((p) => (
              <PartRunner key={p.id} part={p} server={server} settings={settings} sliceCache={sliceCache.current} onView={onView} onTiny={onTiny} />
            ))}
            <ModelStage
              key={selected.id}
              name={selected.file.name}
              bytes={selected.file.size}
              preview={selView?.preview ?? { status: 'loading' }}
              upload={selView?.upload ?? { status: 'skipped' }}
              slicing={selStatus?.kind === 'working' && selStatus.step === 'slice' ? { pct: selStatus.pct, queued: selStatus.queued ?? 0 } : null}
              dims={selQuote?.size ?? null}
              volumeCm3={selQuote?.modelVolumeCm3 ?? null}
              watertight={selView?.geometry?.watertight ?? null}
              triangles={selView?.localStats?.triangleCount ?? selView?.serverModel?.info.triangles ?? null}
              color={selMaterial?.color ?? '#888'}
              scaleToMm={scaleToMm}
              bed={bed}
              position={multi ? { index: parts.indexOf(selected) + 1, total: parts.length } : null}
              onAdd={(files) => addFiles(files, false)}
              onClear={clearAll}
            />
            <QuotePanel
              quote={priced.quote}
              part={selQuote}
              cq={cq}
              quoteError={priced.error ?? (!multi ? (selView?.failed ?? null) : null)}
              status={status}
              problem={problem}
              options={selected.options}
              onChange={changeOptions}
              up={selected.up}
              onUp={setUp}
              settings={settings}
              ownerView={ownerView}
              onOwnerView={setOwnerView}
              onPrint={printQuote}
              files={
                multi
                  ? { rows: partRows, selectedId: selected.id, onSelect: setSelectedId, onRemove: removePart, linked, onLinked: changeLinked, notice: addNotice }
                  : null
              }
              onAddFiles={(files) => addFiles(files, false)}
              addNotice={multi ? null : addNotice}
            />
            {cq && <QuoteDocument cq={cq} logo={settings.logo || undefined} thumb={multi ? null : thumb} className="quote-doc--print" />}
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

/** 0–1: how far one file is from having its exact price. */
function partProgress(s: PriceStatus): number {
  if (s.kind !== 'working') return 1;
  if (s.step === 'connect') return 0;
  if (s.step === 'upload') return 0.2 * (s.pct ?? 0);
  if (s.step === 'read') return 0.25;
  return s.queued ? 0.3 : 0.3 + 0.7 * (s.pct ?? 0);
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
