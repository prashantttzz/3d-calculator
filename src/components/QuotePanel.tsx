import { useEffect, useRef, useState, type RefObject } from 'react';
import { adjustmentLines, customerQuoteText, encodeCustomerQuote, shareUrl, type CustomerQuote } from '../lib/customerQuote';
import type { UpAxis } from '../lib/loadModel';
import { fmtHours, fmtMoney, fmtNum, type FileUnits, type PartQuote, type Quote, type QuoteOptions } from '../lib/pricing';
import { UPLOAD_EXTENSIONS } from '../lib/loadModel';
import { QUALITY_PRESETS, type Material, type ShopSettings } from '../lib/settings';
import { NumberField, Segmented, SelectField, Stepper, Switch } from './fields';

export type WorkStep = 'connect' | 'upload' | 'read' | 'slice';

export type PriceStatus =
  | { kind: 'exact' }
  /** pct is 0–1; stage and queued come from the slicer while slicing */
  | { kind: 'working'; step: WorkStep; pct?: number; stage?: string; queued?: number; files?: { done: number; total: number } }
  | { kind: 'estimate'; reason: string }
  | { kind: 'resin' };

/** One row in the list of files. */
export interface PartRow {
  id: number;
  name: string;
  qty: number;
  color: string;
  material: string;
  grams: number | null;
  /** This file's share of the order total. */
  price: number | null;
  status: PriceStatus;
  failed: string | null;
}

interface FilesProps {
  rows: PartRow[];
  selectedId: number;
  onSelect: (id: number) => void;
  onRemove: (id: number) => void;
  /** Same material, quality, strength and finish for every file. */
  linked: boolean;
  onLinked: (on: boolean) => void;
  notice: string | null;
}

interface Props {
  /** The whole order. */
  quote: Quote | null;
  /** The selected file. */
  part: PartQuote | null;
  /** Set when the order has several files. */
  files: FilesProps | null;
  onAddFiles: (files: File[]) => void;
  /** Files that could not be added. */
  addNotice: string | null;
  cq: CustomerQuote | null;
  quoteError: string | null;
  status: PriceStatus;
  /** Why the exact price is not available (upload or slicer error). */
  problem: string | null;
  options: QuoteOptions;
  onChange: (patch: Partial<QuoteOptions>) => void;
  up: UpAxis;
  onUp: (up: UpAxis) => void;
  settings: ShopSettings;
  ownerView: boolean;
  onOwnerView: (v: boolean) => void;
  onPrint: () => void;
}

const STRENGTH = [
  { value: '10', label: 'Light', hint: '10%' },
  { value: '20', label: 'Normal', hint: '20%' },
  { value: '40', label: 'Strong', hint: '40%' },
  { value: '100', label: 'Solid', hint: '100%' },
];

export function QuotePanel(props: Props) {
  const { quote, part, files, onAddFiles, addNotice, cq, quoteError, status, problem, options, onChange, up, onUp, settings, ownerView, onOwnerView, onPrint } = props;
  const [note, setNote] = useState('');
  const noteTimer = useRef(0);
  const priceRef = useRef<HTMLDivElement>(null);
  const priceVisible = useInView(priceRef);
  const sym = settings.currencySymbol;
  const money = (n: number) => fmtMoney(n, sym);
  const qty = Math.max(1, Math.floor(options.quantity));
  const pieces = quote?.qty ?? qty;
  const selectedRow = files?.rows.find((r) => r.id === files.selectedId);
  const material = settings.materials.find((m) => m.id === options.materialId) ?? settings.materials[0];
  const isResin = material?.process === 'resin';
  const post = settings.postProcessing.find((p) => p.id === options.postProcessId);
  const urgency = settings.urgency.find((u) => u.id === options.urgencyId);
  const strength = STRENGTH.some((s) => s.value === String(options.infillPercent)) ? String(options.infillPercent) : '';
  const working = status.kind === 'working';
  const shownTotal = useTween(quote?.total ?? 0);

  const flash = (text: string) => {
    setNote(text);
    window.clearTimeout(noteTimer.current);
    noteTimer.current = window.setTimeout(() => setNote(''), 4500);
  };
  useEffect(() => () => window.clearTimeout(noteTimer.current), []);

  const copyText = async () => {
    if (!cq) return;
    try {
      await navigator.clipboard.writeText(customerQuoteText(cq));
      flash('Copied. Paste it into WhatsApp, email or chat.');
    } catch {
      flash('The browser blocked copying. Use Save PDF instead.');
    }
  };

  const shareLink = async () => {
    if (!cq) return;
    const url = shareUrl(await encodeCustomerQuote(cq));
    const touch = window.matchMedia?.('(pointer: coarse)').matches;
    if (touch && typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: `Quote ${cq.no}`, text: `${cq.shop.name ? `${cq.shop.name}: ` : ''}quote for ${cq.model}`, url });
        return;
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      flash('Link copied. Anyone with the link can view this quote.');
    } catch {
      window.prompt('Copy this link:', url);
    }
  };

  const filament = settings.materials.filter((m) => m.process !== 'resin');
  const resin = settings.materials.filter((m) => m.process === 'resin');

  return (
    <aside className="panel" aria-label="Quote">
      {/* Price */}
      <div ref={priceRef} className={`price${working ? ' price--pending' : ''}`} aria-busy={working}>
        <div className="price__status" role="status">
          {(quote || !problem) && <StatusBadge status={status} />}
        </div>
        {quote ? (
          <>
            <p className="visually-hidden" aria-live="polite">
              {working ? 'Estimated total ' : 'Total '}
              {money(quote.total)}
            </p>
            <p className="price__total" aria-hidden="true">
              {working && <span className="price__approx">≈</span>}
              {money(shownTotal)}
            </p>
            <p className="price__sub">
              {files ? `${files.rows.length} files · ${pieces} parts` : pieces > 1 ? `${money(quote.perUnit)} each · ${pieces} parts` : '1 part'}
              {quote.tax > 0 ? ` · incl. ${settings.taxPercent}% tax` : ''}
            </p>
            <ul className="price__facts" aria-label="Print details">
              {files ? (
                <>
                  <li>
                    <strong>{fmtNum(quote.totalGrams, quote.totalGrams < 10 ? 1 : 0)} g</strong> total
                  </li>
                  <li>
                    <strong>{fmtHours(quote.printHours)}</strong> print
                  </li>
                  <li>
                    <strong>{files.rows.length}</strong> files
                  </li>
                </>
              ) : (
                part && (
                  <>
                    <li>
                      <strong>{fmtNum(part.gramsPerPart, part.gramsPerPart < 10 ? 1 : 0)} g</strong>
                      {qty > 1 ? ' each' : ''}
                    </li>
                    <li>
                      <strong>{fmtHours(quote.printHours)}</strong> print
                    </li>
                    <li>
                      <strong>{part.layerCount.toLocaleString()}</strong> layers
                    </li>
                  </>
                )
              )}
            </ul>
          </>
        ) : quoteError ? (
          <p role="alert" className="callout callout--error">
            {quoteError}
          </p>
        ) : problem ? null : (
          <div className="price__skeleton" aria-hidden="true">
            <span className="skel skel--total" />
            <span className="skel skel--line" />
            <span className="skel-row">
              <span className="skel skel--pill" />
              <span className="skel skel--pill" />
              <span className="skel skel--pill" />
            </span>
          </div>
        )}
        {status.kind === 'working' && <WorkProgress step={status.step} pct={status.pct} stage={status.stage} queued={status.queued ?? 0} files={status.files} />}
      </div>

      {problem && (
        <p role="alert" className="callout callout--error">
          {problem}
        </p>
      )}

      {quote && quote.warnings.length > 0 && (
        <ul className="callout callout--warn warnings" aria-label="Warnings">
          {quote.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}

      {addNotice && (
        <p role="alert" className="callout callout--error">
          {addNotice}
        </p>
      )}

      {files && <FileList files={files} money={money} onAddFiles={onAddFiles} />}

      {/* Main options */}
      <form className="opts" onSubmit={(e) => e.preventDefault()} aria-label={selectedRow ? `Options for ${selectedRow.name}` : 'Options'}>
        {files && (
          <div className="opts__scope">
            <p className="opts__editing">
              Options for <strong title={selectedRow?.name}>{selectedRow?.name}</strong>
            </p>
            <Switch label="Same material & quality for all files" checked={files.linked} onChange={files.onLinked} />
            <p className="field__hint">{files.linked ? 'Material, quality, strength and finish apply to every file. Quantity and scale are per file.' : 'Each file has its own settings. Pick a file above to change it.'}</p>
          </div>
        )}
        <fieldset className="opt">
          <legend className="field__label">Material</legend>
          <MaterialGroup label={resin.length && filament.length ? 'Filament' : null} items={filament} selected={material?.id} onPick={(materialId) => onChange({ materialId })} />
          <MaterialGroup label={resin.length && filament.length ? 'Resin' : null} items={resin} selected={material?.id} onPick={(materialId) => onChange({ materialId })} />
        </fieldset>

        <Segmented
          legend="Quality"
          value={options.qualityId}
          onChange={(qualityId) => onChange({ qualityId })}
          options={QUALITY_PRESETS.map((q) => ({ value: q.id, label: q.name, hint: `${isResin ? q.resinLayerHeight : q.fdmLayerHeight} mm` }))}
        />

        {!isResin && <Segmented legend="Strength" value={strength} onChange={(v) => onChange({ infillPercent: Number(v) })} options={STRENGTH} />}

        <Stepper label="Quantity" value={qty} onChange={(quantity) => onChange({ quantity })} />

        <details className="more">
          <summary>
            More options
            <span className="more__summary">
              {[options.supports === 'none' ? 'no supports' : null, post && post.minutesPerPart > 0 ? post.name.toLowerCase() : null, urgency && urgency.multiplier !== 1 ? urgency.name.toLowerCase() : null, options.scalePercent !== 100 ? `${options.scalePercent}% scale` : null]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </summary>
          <div className="more__body">
            <Segmented
              legend="Supports"
              value={options.supports}
              onChange={(supports) => onChange({ supports })}
              options={[
                { value: 'auto', label: 'Where needed' },
                { value: 'none', label: 'None' },
              ]}
            />
            <div className="opts__pair">
              <SelectField label="Finish" value={options.postProcessId} onChange={(postProcessId) => onChange({ postProcessId })}>
                {settings.postProcessing.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </SelectField>
              <SelectField label="Turnaround" value={options.urgencyId} onChange={(urgencyId) => onChange({ urgencyId })}>
                {settings.urgency.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                    {u.multiplier !== 1 ? ` (${u.multiplier > 1 ? '+' : ''}${fmtNum((u.multiplier - 1) * 100, 0)}%)` : ''}
                  </option>
                ))}
              </SelectField>
            </div>
            <div className="opts__pair">
              {!isResin && <NumberField label="Infill" value={options.infillPercent} min={0} max={100} step={5} suffix="%" integer onChange={(infillPercent) => onChange({ infillPercent })} />}
              <NumberField label="Scale" value={options.scalePercent} min={1} max={2000} step={5} suffix="%" onChange={(scalePercent) => onChange({ scalePercent })} />
            </div>
            <div className="opts__pair">
              <SelectField label="File units" value={options.units} onChange={(v) => onChange({ units: v as FileUnits })}>
                <option value="mm">Millimetres</option>
                <option value="cm">Centimetres</option>
                <option value="in">Inches</option>
              </SelectField>
              <SelectField label="Up direction" value={up} onChange={(v) => onUp(v as UpAxis)}>
                <option value="z">Z is up</option>
                <option value="y">Y is up</option>
              </SelectField>
            </div>
          </div>
        </details>
      </form>

      {/* Breakdown */}
      {quote && cq && (
        <details className="more">
          <summary>Price breakdown</summary>
          <div className="more__body">
            <Switch label="Show my costs and profit" checked={ownerView} onChange={onOwnerView} />
            <table className="lines">
              <caption className="visually-hidden">Price breakdown</caption>
              <tbody>
                {ownerView && (
                  <>
                    {quote.lines.map((l) => (
                      <tr key={l.key}>
                        <th scope="row">
                          {l.label}
                          <small>{l.detail}</small>
                        </th>
                        <td>{money(l.amount)}</td>
                      </tr>
                    ))}
                    <tr className="lines__sub">
                      <th scope="row">Cost</th>
                      <td>{money(quote.productionCost)}</td>
                    </tr>
                    <tr>
                      <th scope="row">
                        Profit
                        <small>{settings.profitMarginPercent}% on cost</small>
                      </th>
                      <td>{money(quote.profit)}</td>
                    </tr>
                  </>
                )}
                {(ownerView ? adjustmentLines(quote, options, settings) : cq.lines).map(([label, detail, amount]) => (
                  <tr key={label} className={amount < 0 ? 'lines__good' : undefined}>
                    <th scope="row">
                      {label}
                      {detail && <small>{detail}</small>}
                    </th>
                    <td>
                      {amount < 0 ? '−' : ''}
                      {money(Math.abs(amount))}
                    </td>
                  </tr>
                ))}
                <tr className="lines__total">
                  <th scope="row">Total</th>
                  <td>{money(quote.total)}</td>
                </tr>
              </tbody>
            </table>
            {!ownerView && (
              <p className="lines__note">
                {settings.customerBreakdown === 'total' ? 'Customers see only the total.' : settings.customerBreakdown === 'full' ? 'Customers see this full breakdown.' : 'Customers see this short breakdown.'}{' '}
                <a href="#/settings/brand">Change</a>
              </p>
            )}
          </div>
        </details>
      )}

      <div className="panel__actions no-print">
        <button type="button" className="btn btn--primary" onClick={onPrint} disabled={!cq}>
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="M10 3v9m0 0-3.5-3.5M10 12l3.5-3.5M4 13v2.5A1.5 1.5 0 0 0 5.5 17h9a1.5 1.5 0 0 0 1.5-1.5V13" />
          </svg>
          Save PDF
        </button>
        <button type="button" className="btn btn--soft" onClick={shareLink} disabled={!cq}>
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="M8.5 11.5a3.5 3.5 0 0 0 5 0l2.5-2.5a3.5 3.5 0 0 0-5-5l-1 1M11.5 8.5a3.5 3.5 0 0 0-5 0L4 11a3.5 3.5 0 0 0 5 5l1-1" />
          </svg>
          Share link
        </button>
        <button type="button" className="btn btn--soft" onClick={copyText} disabled={!cq}>
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="M7 7V4.5A1.5 1.5 0 0 1 8.5 3h7A1.5 1.5 0 0 1 17 4.5v7a1.5 1.5 0 0 1-1.5 1.5H13M4.5 7h7A1.5 1.5 0 0 1 13 8.5v7a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 3 15.5v-7A1.5 1.5 0 0 1 4.5 7Z" />
          </svg>
          Copy text
        </button>
      </div>
      <p className="panel__status" role="status">
        {note}
      </p>

      {/* Phones: keep the price in view while scrolling through options */}
      <div className={`pricebar no-print${quote && !priceVisible ? ' pricebar--show' : ''}`} aria-hidden={!quote || priceVisible}>
        <button type="button" className="pricebar__price" tabIndex={quote && !priceVisible ? 0 : -1} onClick={() => priceRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>
          <span className="pricebar__total">
            {working && '≈ '}
            {money(shownTotal)}
          </span>
          <span className="pricebar__sub">
            {status.kind === 'working' ? 'Calculating exact price…' : status.kind === 'estimate' ? 'Estimate' : files ? `${files.rows.length} files · ${pieces} parts` : qty > 1 ? `${qty} parts · ${money(quote?.perUnit ?? 0)} each` : 'Exact price'}
          </span>
        </button>
        <button type="button" className="btn btn--primary" tabIndex={quote && !priceVisible ? 0 : -1} onClick={shareLink} disabled={!cq}>
          Share
        </button>
      </div>
    </aside>
  );
}

function MaterialGroup({ label, items, selected, onPick }: { label: string | null; items: Material[]; selected: string | undefined; onPick: (id: string) => void }) {
  if (!items.length) return null;
  return (
    <div className="mat-group">
      {label && (
        <span className="mat-group__label" aria-hidden="true">
          {label}
        </span>
      )}
      <div className="chips">
        {items.map((m) => (
          <label key={m.id} className="chip-opt">
            <input type="radio" name="material" value={m.id} checked={selected === m.id} onChange={() => onPick(m.id)} aria-label={label ? `${m.name} (${label.toLowerCase()})` : undefined} />
            <span>
              <span className="chip-opt__dot" style={{ background: m.color }} aria-hidden="true" />
              {m.name}
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}

const STEPS: { id: WorkStep; label: string }[] = [
  { id: 'upload', label: 'Upload' },
  { id: 'read', label: 'Read model' },
  { id: 'slice', label: 'Slice' },
];

/** PrusaSlicer's stage names, in words a customer understands. */
function friendlyStage(stage: string | undefined): string {
  const s = (stage ?? '').toLowerCase();
  if (!s || s.includes('waiting')) return 'Starting the slicer';
  if (s.includes('loading')) return 'Loading the model';
  if (s.includes('triangulated') || s.includes('slicing')) return 'Cutting the model into layers';
  if (s.includes('perimeter') && !s.includes('overhang')) return 'Tracing the walls';
  if (s.includes('infill') || s.includes('fill')) return 'Filling the inside';
  if (s.includes('support')) return 'Adding supports';
  if (s.includes('overhang') || s.includes('skirt') || s.includes('brim')) return 'Finishing touches';
  if (s.includes('g-code') || s.includes('gcode')) return 'Working out print time';
  if (s.includes('result') || s.includes('done')) return 'Almost done';
  return stage!;
}

function WorkProgress({ step, pct, stage, queued, files }: { step: WorkStep; pct?: number; stage?: string; queued: number; files?: { done: number; total: number } }) {
  const seconds = useStepClock(files ? 'files' : step);
  if (files) return <FilesProgress pct={pct ?? 0} done={files.done} total={files.total} seconds={seconds} />;
  const at = step === 'connect' ? 0 : STEPS.findIndex((s) => s.id === step);
  const percent = pct !== undefined && queued === 0 ? pct * 100 : null;

  const text =
    step === 'connect'
      ? 'Waking up the slicer'
      : step === 'upload'
        ? 'Uploading the model'
        : step === 'read'
          ? 'Reading the model'
          : queued > 0
            ? `Waiting for ${queued === 1 ? 'another model' : `${queued} other models`} to finish slicing`
            : friendlyStage(stage);
  const hint =
    step === 'connect' && seconds >= 4
      ? 'The free server sleeps when nobody uses it. The first quote can take up to a minute.'
      : step === 'slice' && queued > 0
        ? 'The server slices one model at a time. Yours is next in line.'
        : step === 'slice' && seconds >= 20
          ? 'Big or detailed models take a minute or two. The price above is a rough estimate until then.'
          : null;

  return (
    <div className="work">
      <ol className="work__steps" aria-label="Progress">
        {STEPS.map((s, i) => (
          <li key={s.id} data-state={i < at ? 'done' : i === at ? 'active' : 'todo'}>
            <span className="work__dot" aria-hidden="true" />
            {s.label}
            <span className="visually-hidden">{i < at ? ' (done)' : i === at ? ' (in progress)' : ''}</span>
          </li>
        ))}
      </ol>
      <div
        className="work__bar"
        role="progressbar"
        aria-label={text}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent !== null ? Math.round(percent) : undefined}
      >
        <span style={percent !== null ? { width: `${Math.max(3, percent)}%` } : undefined} className={percent !== null ? '' : 'is-indeterminate'} />
      </div>
      <p className="work__text">
        <span className="work__stage">{text}</span>
        <span className="work__meta">
          {percent !== null && <strong>{Math.floor(percent)}%</strong>}
          {seconds >= 2 && <span>{fmtClock(seconds)}</span>}
        </span>
      </p>
      {hint && <p className="work__hint">{hint}</p>}
    </div>
  );
}

function FilesProgress({ pct, done, total, seconds }: { pct: number; done: number; total: number; seconds: number }) {
  const percent = pct * 100;
  const text = `Pricing ${total} files · ${done} done`;
  return (
    <div className="work">
      <div className="work__bar" role="progressbar" aria-label={text} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}>
        <span style={{ width: `${Math.max(3, percent)}%` }} />
      </div>
      <p className="work__text">
        <span className="work__stage">{text}</span>
        <span className="work__meta">
          <strong>{Math.floor(percent)}%</strong>
          {seconds >= 2 && <span>{fmtClock(seconds)}</span>}
        </span>
      </p>
      {seconds >= 15 && <p className="work__hint">The server slices one file at a time. Each file's price appears below as soon as it's ready.</p>}
    </div>
  );
}

/** The files in the order: pick one to see it and change its options. */
function FileList({ files, money, onAddFiles }: { files: FilesProps; money: (n: number) => string; onAddFiles: (files: File[]) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <section className="files" aria-labelledby="files-title">
      <div className="files__head">
        <h2 id="files-title" className="files__title">
          Files <span className="files__count">{files.rows.length}</span>
        </h2>
        <button type="button" className="btn btn--link" onClick={() => inputRef.current?.click()}>
          + Add files
        </button>
        <input
          ref={inputRef}
          type="file"
          accept={UPLOAD_EXTENSIONS.join(',')}
          multiple
          className="visually-hidden"
          tabIndex={-1}
          aria-label="More model files"
          onChange={(e) => {
            const list = [...(e.target.files ?? [])];
            if (list.length) onAddFiles(list);
            e.target.value = '';
          }}
        />
      </div>
      {files.notice && (
        <p role="alert" className="callout callout--error">
          {files.notice}
        </p>
      )}
      <ul className="files__list">
        {files.rows.map((r) => {
          const current = r.id === files.selectedId;
          return (
            <li key={r.id} className={`file-row${current ? ' file-row--current' : ''}`}>
              <button type="button" className="file-row__main" aria-current={current ? 'true' : undefined} onClick={() => files.onSelect(r.id)}>
                <span className="file-row__dot" style={{ background: r.color }} aria-hidden="true" />
                <span className="file-row__text">
                  <span className="file-row__name" title={r.name}>
                    {r.name}
                  </span>
                  <span className="file-row__meta">
                    {r.qty} × {r.material}
                    {r.grams !== null ? ` · ${fmtNum(r.grams, r.grams < 10 ? 1 : 0)} g${r.qty > 1 ? ' each' : ''}` : ''}
                  </span>
                </span>
                <span className="file-row__end">
                  <FileState row={r} money={money} />
                </span>
              </button>
              <button type="button" className="file-row__remove" aria-label={`Remove ${r.name}`} title="Remove" onClick={() => files.onRemove(r.id)}>
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <path d="M6 6l8 8M14 6l-8 8" />
                </svg>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function FileState({ row, money }: { row: PartRow; money: (n: number) => string }) {
  const s = row.status;
  if (row.failed) return <span className="file-row__state file-row__state--bad">Can't read</span>;
  if (s.kind === 'working') {
    const label =
      s.step === 'connect'
        ? 'Waiting'
        : s.step === 'upload'
          ? `Uploading${s.pct !== undefined ? ` ${Math.floor(s.pct * 100)}%` : ''}`
          : s.step === 'read'
            ? 'Reading'
            : s.queued
              ? 'In line'
              : `Slicing${s.pct !== undefined ? ` ${Math.floor(s.pct * 100)}%` : ''}`;
    return (
      <span className="file-row__state">
        {row.price !== null && <span className="file-row__price file-row__price--approx">≈ {money(row.price)}</span>}
        <span className="file-row__work">
          <span className="spinner spinner--sm" aria-hidden="true" />
          {label}
        </span>
      </span>
    );
  }
  return (
    <span className="file-row__state">
      {row.price !== null && (
        <span className="file-row__price">
          {s.kind === 'estimate' && '≈ '}
          {money(row.price)}
        </span>
      )}
      {s.kind === 'estimate' && <span className="file-row__work file-row__work--warn">Estimate</span>}
      {row.qty > 1 && row.price !== null && s.kind !== 'estimate' && <span className="file-row__work">{money(row.price / row.qty)} each</span>}
    </span>
  );
}

function StatusBadge({ status }: { status: PriceStatus }) {
  switch (status.kind) {
    case 'exact':
      return (
        <span className="badge badge--ok">
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="m3.5 8.5 3 3 6-7" />
          </svg>
          Exact price · sliced with PrusaSlicer
        </span>
      );
    case 'working':
      return (
        <span className="badge badge--accent">
          <span className="spinner spinner--sm" aria-hidden="true" /> Working out the exact price
        </span>
      );
    case 'estimate':
      return (
        <span className="badge badge--warn" title={status.reason}>
          Estimate · {status.reason}
        </span>
      );
    case 'resin':
      return (
        <span className="badge badge--ok">
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="m3.5 8.5 3 3 6-7" />
          </svg>
          Calculated from model volume
        </span>
      );
  }
}

/** Seconds since `step` last changed, ticking once a second. */
function useStepClock(step: string): number {
  const [start, setStart] = useState(() => ({ step, t: Date.now() }));
  const [now, setNow] = useState(() => Date.now());
  if (start.step !== step) setStart({ step, t: Date.now() });
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return Math.max(0, Math.floor((now - start.t) / 1000));
}

function fmtClock(s: number): string {
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Smoothly counts from the old value to the new one (instant with reduced motion). */
function useTween(target: number, ms = 450): number {
  const [value, setValue] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    const start = from.current;
    if (start === target || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || start === 0) {
      from.current = target;
      setValue(target);
      return;
    }
    const t0 = performance.now();
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / ms);
      const eased = 1 - (1 - k) ** 3;
      const v = start + (target - start) * eased;
      from.current = v;
      setValue(v);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return value;
}

function useInView(ref: RefObject<HTMLElement | null>): boolean {
  const [inView, setInView] = useState(true);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver !== 'function') return;
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { rootMargin: '-60px 0px 0px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  return inView;
}
