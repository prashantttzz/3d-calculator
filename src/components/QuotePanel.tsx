import { useState } from 'react';
import type { UpAxis } from '../lib/loadModel';
import { fmtHours, fmtMoney, fmtNum, type FileUnits, type Quote, type QuoteOptions } from '../lib/pricing';
import { QUALITY_PRESETS, type ShopSettings } from '../lib/settings';
import { NumberField, Segmented, SelectField, Stepper, Switch } from './fields';

export type PriceStatus =
  | { kind: 'exact'; slicer: string }
  | { kind: 'slicing' }
  | { kind: 'waiting'; text: string }
  | { kind: 'estimate'; reason: string }
  | { kind: 'resin' };

interface Props {
  quote: Quote | null;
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
  modelName: string;
}

const STRENGTH = [
  { value: '10', label: 'Light', hint: '10%' },
  { value: '20', label: 'Normal', hint: '20%' },
  { value: '40', label: 'Strong', hint: '40%' },
  { value: '100', label: 'Solid', hint: '100%' },
];

export function QuotePanel(props: Props) {
  const { quote, quoteError, status, problem, options, onChange, up, onUp, settings, ownerView, onOwnerView, modelName } = props;
  const [copied, setCopied] = useState('');
  const sym = settings.currencySymbol;
  const money = (n: number) => fmtMoney(n, sym);
  const qty = Math.max(1, Math.floor(options.quantity));
  const material = settings.materials.find((m) => m.id === options.materialId) ?? settings.materials[0];
  const isResin = material?.process === 'resin';
  const quality = QUALITY_PRESETS.find((q) => q.id === options.qualityId);
  const post = settings.postProcessing.find((p) => p.id === options.postProcessId);
  const urgency = settings.urgency.find((u) => u.id === options.urgencyId);
  const strength = STRENGTH.some((s) => s.value === String(options.infillPercent)) ? String(options.infillPercent) : '';
  const pending = status.kind === 'slicing' || status.kind === 'waiting';

  const copy = async () => {
    if (!quote) return;
    const text = [
      `3D print quote${settings.shopName ? ` · ${settings.shopName}` : ''}`,
      `Model: ${modelName}`,
      `${quote.material.name} · ${quality?.name ?? ''} (${quote.layerHeight} mm)${isResin ? '' : ` · ${options.infillPercent}% infill`}`,
      `Size: ${fmtNum(quote.size.x, 1)} × ${fmtNum(quote.size.y, 1)} × ${fmtNum(quote.size.z, 1)} mm`,
      `Weight: ${fmtNum(quote.gramsPerPart, 1)} g${qty > 1 ? ' each' : ''} · Print time: ${fmtHours(quote.printHours)}`,
      post && post.minutesPerPart > 0 ? `Finish: ${post.name}` : '',
      urgency && urgency.multiplier !== 1 ? `Turnaround: ${urgency.name}` : '',
      '',
      `Quantity: ${qty}`,
      qty > 1 ? `Price each: ${money(quote.perUnit)}` : '',
      quote.discount ? `Includes ${quote.discountPercent}% quantity discount` : '',
      quote.tax ? `Includes tax (${settings.taxPercent}%): ${money(quote.tax)}` : '',
      `Total: ${money(quote.total)}`,
    ]
      .filter((l, i, a) => l !== '' || a[i - 1] !== '')
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopied('Copied. Paste it into WhatsApp, email or chat.');
    } catch {
      setCopied('The browser blocked copying. Use Save PDF instead.');
    }
    window.setTimeout(() => setCopied(''), 4000);
  };

  return (
    <aside className="panel" aria-label="Quote">
      {/* Price */}
      <div className={`price${pending ? ' price--pending' : ''}`} aria-live="polite" aria-busy={pending}>
        {(quote || !problem) && <StatusBadge status={status} />}
        {quote ? (
          <>
            <p className="price__total">
              <span className="visually-hidden">Total: </span>
              {money(quote.total)}
            </p>
            <p className="price__sub">
              {qty > 1 ? `${money(quote.perUnit)} each · ${qty} parts` : '1 part'}
              {quote.tax > 0 ? ` · incl. ${settings.taxPercent}% tax` : ''}
            </p>
            <ul className="price__facts" aria-label="Print details">
              <li>
                <strong>{fmtNum(quote.gramsPerPart, quote.gramsPerPart < 10 ? 1 : 0)} g</strong>
                {qty > 1 ? ' each' : ''}
              </li>
              <li>
                <strong>{fmtHours(quote.printHours)}</strong> print
              </li>
              <li>
                <strong>{quote.layerCount.toLocaleString()}</strong> layers
              </li>
            </ul>
          </>
        ) : quoteError ? (
          <p role="alert" className="callout callout--error">
            {quoteError}
          </p>
        ) : problem ? null : (
          <p className="price__placeholder">Measuring the model…</p>
        )}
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

      {/* Main options */}
      <form className="opts" onSubmit={(e) => e.preventDefault()}>
        <fieldset className="opt">
          <legend className="field__label">Material</legend>
          <div className="chips">
            {settings.materials.map((m) => (
              <label key={m.id} className="chip-opt">
                <input type="radio" name="material" value={m.id} checked={material?.id === m.id} onChange={() => onChange({ materialId: m.id })} />
                <span>
                  <span className="chip-opt__dot" style={{ background: m.color }} aria-hidden="true" />
                  {m.name}
                  {m.process === 'resin' && <small>resin</small>}
                </span>
              </label>
            ))}
          </div>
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
      {quote && (
        <details className="more">
          <summary>Price breakdown</summary>
          <div className="more__body">
            <Switch label="Show my costs and profit" checked={ownerView} onChange={onOwnerView} />
            <table className="lines">
              <caption className="visually-hidden">Price breakdown</caption>
              <tbody>
                {ownerView ? (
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
                ) : (
                  <tr>
                    <th scope="row">
                      Printing
                      <small>
                        {quote.material.name}, {quality?.name.toLowerCase()} quality{post && post.minutesPerPart > 0 ? `, ${post.name.toLowerCase()}` : ''}
                      </small>
                    </th>
                    <td>{money(quote.productionCost + quote.profit)}</td>
                  </tr>
                )}
                {quote.urgencySurcharge > 0 && (
                  <tr>
                    <th scope="row">{urgency?.name ?? 'Express'}</th>
                    <td>{money(quote.urgencySurcharge)}</td>
                  </tr>
                )}
                {quote.discount > 0 && (
                  <tr className="lines__good">
                    <th scope="row">
                      Quantity discount
                      <small>{quote.discountPercent}% off</small>
                    </th>
                    <td>−{money(quote.discount)}</td>
                  </tr>
                )}
                {quote.minimumOrderTopUp > 0 && (
                  <tr>
                    <th scope="row">
                      Minimum order
                      <small>Orders start at {money(settings.minimumOrder)}</small>
                    </th>
                    <td>{money(quote.minimumOrderTopUp)}</td>
                  </tr>
                )}
                {quote.tax > 0 && (
                  <tr>
                    <th scope="row">Tax ({settings.taxPercent}%)</th>
                    <td>{money(quote.tax)}</td>
                  </tr>
                )}
                <tr className="lines__total">
                  <th scope="row">Total</th>
                  <td>{money(quote.total)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </details>
      )}

      <div className="panel__actions no-print">
        <button type="button" className="btn btn--primary" onClick={copy} disabled={!quote}>
          Copy quote
        </button>
        <button type="button" className="btn btn--soft" onClick={() => window.print()} disabled={!quote}>
          Save PDF
        </button>
      </div>
      <p className="panel__status" role="status">
        {copied}
      </p>
    </aside>
  );
}

function StatusBadge({ status }: { status: PriceStatus }) {
  switch (status.kind) {
    case 'exact':
      return (
        <span className="badge badge--ok" title={status.slicer}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="m3.5 8.5 3 3 6-7" />
          </svg>
          Exact · sliced with PrusaSlicer
        </span>
      );
    case 'slicing':
      return (
        <span className="badge">
          <span className="spinner spinner--sm" aria-hidden="true" /> Slicing…
        </span>
      );
    case 'waiting':
      return (
        <span className="badge">
          <span className="spinner spinner--sm" aria-hidden="true" /> {status.text}
        </span>
      );
    case 'estimate':
      return (
        <span className="badge badge--warn" title={status.reason}>
          Estimate · {status.reason}
        </span>
      );
    case 'resin':
      return <span className="badge badge--ok">Calculated from model volume</span>;
  }
}
