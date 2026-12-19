import { useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { ServerState } from '../App';
import type { Vec3 } from '../lib/geometry';
import { fmtHours, fmtMoney } from '../lib/pricing';
import { DEFAULT_SETTINGS, isHexColor, mergeSettings, type CustomerBreakdown, type Material, type PostProcessOption, type Process, type QuantityDiscount, type ShopSettings, type UrgencyOption } from '../lib/settings';
import type { CustomerQuote } from '../lib/customerQuote';
import { NumberField, Segmented, SelectField, TextField } from './fields';
import { QuoteDocument } from './QuoteDocument';

interface Props {
  settings: ShopSettings;
  onChange: (next: ShopSettings | ((prev: ShopSettings) => ShopSettings)) => void;
  saveFailed: boolean;
  server: ServerState;
}

const TABS = [
  { id: 'pricing', label: 'Pricing' },
  { id: 'brand', label: 'Quote & brand' },
  { id: 'printers', label: 'Printers' },
  { id: 'materials', label: 'Materials' },
  { id: 'extras', label: 'Extras' },
  { id: 'slicer', label: 'Slicer' },
  { id: 'backup', label: 'Backup' },
] as const;
type TabId = (typeof TABS)[number]['id'];

type Undo = { label: string; restore: () => void };

export function SettingsPage({ settings, onChange, saveFailed, server }: Props) {
  const tab = useSettingsTab();
  const [undo, setUndo] = useState<Undo | null>(null);
  const [status, setStatus] = useState('');
  const sym = settings.currencySymbol;
  const set = (patch: Partial<ShopSettings>) => onChange((prev) => ({ ...prev, ...patch }));
  const setFdm = (patch: Partial<ShopSettings['fdm']>) => onChange((prev) => ({ ...prev, fdm: { ...prev.fdm, ...patch } }));
  const setResin = (patch: Partial<ShopSettings['resin']>) => onChange((prev) => ({ ...prev, resin: { ...prev.resin, ...patch } }));

  function removeAt<K extends 'materials' | 'postProcessing' | 'urgency' | 'quantityDiscounts'>(key: K, index: number, label: string) {
    const before = settings[key];
    onChange((prev) => ({ ...prev, [key]: prev[key].filter((_, i) => i !== index) }));
    setUndo({ label, restore: () => onChange((prev) => ({ ...prev, [key]: before })) });
  }

  function updateAt<K extends 'materials' | 'postProcessing' | 'urgency' | 'quantityDiscounts'>(key: K, index: number, patch: Partial<ShopSettings[K][number]>) {
    onChange((prev) => ({ ...prev, [key]: prev[key].map((item, i) => (i === index ? { ...item, ...patch } : item)) }));
  }

  return (
    <div className="settings">
      <header className="settings__head">
        <h1>Settings</h1>
        <p>Your rates and printers. Every quote uses these. {saveFailed ? '' : 'Changes save automatically.'}</p>
        {saveFailed && (
          <p role="alert" className="callout callout--error">
            This browser is blocking storage, so changes last only until you close the tab. Use Backup → Export to keep them.
          </p>
        )}
      </header>

      <nav className="settings__tabs" aria-label="Settings sections">
        {TABS.map((t) => (
          <a key={t.id} href={`#/settings/${t.id}`} aria-current={tab === t.id ? 'page' : undefined}>
            {t.label}
          </a>
        ))}
      </nav>

      <div className="settings__body">
        <div role="status" className="settings__toast">
          {undo && (
            <p className="toast">
              Removed {undo.label}.
              <button
                type="button"
                className="btn btn--link"
                onClick={() => {
                  undo.restore();
                  setUndo(null);
                }}
              >
                Undo
              </button>
            </p>
          )}
          {status && <p className="toast">{status}</p>}
        </div>

        {tab === 'pricing' && (
          <>
            <Card title="Business">
              <TextField label="Currency symbol" value={settings.currencySymbol} maxLength={4} onChange={(currencySymbol) => set({ currencySymbol })} />
              <NumberField label="Profit margin" suffix="%" value={settings.profitMarginPercent} min={0} max={1000} onChange={(profitMarginPercent) => set({ profitMarginPercent })} hint="Added on top of your cost." />
              <NumberField label="Minimum order" suffix={sym} value={settings.minimumOrder} min={0} onChange={(minimumOrder) => set({ minimumOrder })} />
              <NumberField label="Tax / GST" suffix="%" value={settings.taxPercent} min={0} max={100} onChange={(taxPercent) => set({ taxPercent })} hint="0 leaves tax out." />
            </Card>
            <Card title="Labour & running costs">
              <NumberField label="Labour rate" suffix={`${sym}/h`} value={settings.labourRatePerHour} min={0} onChange={(labourRatePerHour) => set({ labourRatePerHour })} />
              <NumberField label="Setup per job" suffix="min" value={settings.setupMinutesPerJob} min={0} onChange={(setupMinutesPerJob) => set({ setupMinutesPerJob })} hint="Checking the file, slicing, preparing the printer." />
              <NumberField label="Electricity" suffix={`${sym}/kWh`} value={settings.electricityPricePerKwh} min={0} step={0.5} onChange={(electricityPricePerKwh) => set({ electricityPricePerKwh })} />
              <NumberField label="Failed-print buffer" suffix="%" value={settings.failureRiskPercent} min={0} max={100} onChange={(failureRiskPercent) => set({ failureRiskPercent })} hint="Covers reprints." />
              <NumberField label="Material waste" suffix="%" value={settings.wastePercent} min={0} max={100} onChange={(wastePercent) => set({ wastePercent })} hint="Purge lines, spool ends, spilled resin." />
            </Card>
          </>
        )}

        {tab === 'brand' && <BrandTab settings={settings} set={set} onStatus={setStatus} />}

        {tab === 'printers' && (
          <>
            <Card title="FDM printer" description="Weight and time come from the slicer. These cover running cost and handling.">
              <NumberField
                label="Max flow (hot end)"
                suffix="mm³/s"
                value={settings.fdm.maxFlow}
                min={0.5}
                max={200}
                step={0.5}
                onChange={(maxFlow) => setFdm({ maxFlow })}
                hint="How much plastic your hot end can melt per second. Stock hot ends ≈ 12–15, high-flow ≈ 25–35. Sets how fast the slicer prints."
              />
              <NumberField
                label="Print time adjustment"
                suffix="%"
                value={settings.fdm.timeAdjustPercent}
                min={-50}
                max={200}
                step={1}
                onChange={(timeAdjustPercent) => setFdm({ timeAdjustPercent })}
                hint={<TimeAdjustHint pct={settings.fdm.timeAdjustPercent} />}
              />
              <NumberField label="Power draw" suffix="W" value={settings.fdm.printerWatts} min={0} onChange={(printerWatts) => setFdm({ printerWatts })} hint="Average while printing." />
              <NumberField label="Machine cost" suffix={`${sym}/h`} value={settings.fdm.machineCostPerHour} min={0} onChange={(machineCostPerHour) => setFdm({ machineCostPerHour })} hint="Printer price ÷ lifetime hours + upkeep." />
              <NumberField label="Handling per part" suffix="min" value={settings.fdm.handlingMinutesPerPart} min={0} onChange={(handlingMinutesPerPart) => setFdm({ handlingMinutesPerPart })} hint="Removing, cleaning supports, packing." />
              <NumberField label="Heat-up per plate" suffix="min" value={settings.fdm.heatupMinutes} min={0} onChange={(heatupMinutes) => setFdm({ heatupMinutes })} />
              <BuildVolume value={settings.fdm.buildVolume} onChange={(buildVolume) => setFdm({ buildVolume })} />
              <NumberField label="Support overhang angle" suffix="°" value={settings.overhangAngle} min={1} max={89} onChange={(overhangAngle) => set({ overhangAngle })} hint="Slopes leaning out more than this get supports." />
            </Card>
            <Card title="Resin printer" description="Resin print time depends on height, so it's worked out from the layer count.">
              <NumberField label="Power draw" suffix="W" value={settings.resin.printerWatts} min={0} onChange={(printerWatts) => setResin({ printerWatts })} />
              <NumberField label="Machine cost" suffix={`${sym}/h`} value={settings.resin.machineCostPerHour} min={0} onChange={(machineCostPerHour) => setResin({ machineCostPerHour })} hint="Include FEP and screen wear." />
              <NumberField label="Handling per part" suffix="min" value={settings.resin.handlingMinutesPerPart} min={0} onChange={(handlingMinutesPerPart) => setResin({ handlingMinutesPerPart })} hint="Washing, curing, support removal." />
              <NumberField label="Time per layer" suffix="s" value={settings.resin.secondsPerLayer} min={0.5} step={0.5} onChange={(secondsPerLayer) => setResin({ secondsPerLayer })} hint="Exposure + lift + retract." />
              <BuildVolume value={settings.resin.buildVolume} onChange={(buildVolume) => setResin({ buildVolume })} />
              <NumberField label="Usable plate area" suffix="0–1" value={settings.resin.plateUsage} min={0.05} max={1} step={0.05} onChange={(plateUsage) => setResin({ plateUsage })} />
              <NumberField label="Support density" suffix="0–1" value={settings.resin.supportDensity} min={0} max={1} step={0.01} onChange={(supportDensity) => setResin({ supportDensity })} />
            </Card>
            <Card title="Fallback estimate (slicer offline)" description="Only used when the slicer server can't be reached.">
              <NumberField label="Average speed" suffix="mm/s" value={settings.fdm.printSpeed} min={1} onChange={(printSpeed) => setFdm({ printSpeed })} />
              <NumberField label="Walls" value={settings.fdm.wallCount} min={1} max={20} integer onChange={(wallCount) => setFdm({ wallCount })} />
              <NumberField label="Line width" suffix="mm" value={settings.fdm.lineWidth} min={0.1} max={2} step={0.05} onChange={(lineWidth) => setFdm({ lineWidth })} />
              <NumberField label="Time overhead" suffix="×" value={settings.fdm.travelOverhead} min={1} max={5} step={0.05} onChange={(travelOverhead) => setFdm({ travelOverhead })} />
            </Card>
          </>
        )}

        {tab === 'materials' && (
          <Card title="Materials" description="Price is per gram (a 1 kg spool at 1,100 is 1.10/g). Max flow is how fast the material can be melted, in mm³/s: the slicer slows down for materials like TPU, and never goes past your printer's own max flow." wide>
            <div className="table-wrap">
              <table className="edit-table">
                <thead>
                  <tr>
                    <th scope="col">
                      <span className="visually-hidden">Colour</span>
                    </th>
                    <th scope="col">Name</th>
                    <th scope="col">Type</th>
                    <th scope="col">Density g/cm³</th>
                    <th scope="col">Price {sym}/g</th>
                    <th scope="col">Max flow</th>
                    <th scope="col">Power ×</th>
                    <th scope="col">
                      <span className="visually-hidden">Remove</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {settings.materials.map((m, i) => {
                    const name = m.name || `Material ${i + 1}`;
                    const upd = (patch: Partial<Material>) => updateAt('materials', i, patch);
                    return (
                      <tr key={m.id}>
                        <td>
                          <label className="color-input">
                            <span className="visually-hidden">{name} colour</span>
                            <input type="color" value={m.color} onChange={(e) => upd({ color: e.target.value })} />
                          </label>
                        </td>
                        <td className="edit-table__name">
                          <TextField hideLabel label={`Material ${i + 1} name`} value={m.name} onChange={(v) => upd({ name: v })} />
                        </td>
                        <td>
                          <SelectField hideLabel label={`${name} type`} value={m.process} onChange={(v) => upd({ process: v as Process })}>
                            <option value="fdm">FDM</option>
                            <option value="resin">Resin</option>
                          </SelectField>
                        </td>
                        <td>
                          <NumberField hideLabel label={`${name} density`} value={m.density} min={0.1} max={25} step={0.01} onChange={(v) => upd({ density: v })} />
                        </td>
                        <td>
                          <NumberField hideLabel label={`${name} price per gram`} value={m.pricePerGram} min={0} max={10000} step={0.05} onChange={(v) => upd({ pricePerGram: v })} />
                        </td>
                        <td>
                          <NumberField hideLabel label={`${name} max flow`} value={m.maxFlow} min={0.5} max={200} step={0.5} onChange={(v) => upd({ maxFlow: v })} />
                        </td>
                        <td>
                          <NumberField hideLabel label={`${name} power factor`} value={m.powerFactor} min={0} max={5} step={0.1} onChange={(v) => upd({ powerFactor: v })} />
                        </td>
                        <td>
                          <RemoveButton label={name} disabled={settings.materials.length <= 1} onClick={() => removeAt('materials', i, name)} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <button
              type="button"
              className="btn btn--soft"
              onClick={() => set({ materials: [...settings.materials, { id: newId('mat'), name: 'New material', process: 'fdm', density: 1.24, pricePerGram: 1, maxFlow: 12, powerFactor: 1, color: '#8b8b96' }] })}
            >
              Add material
            </button>
          </Card>
        )}

        {tab === 'extras' && (
          <>
            <Card title="Finishing" description="Extra work customers can choose." wide>
              <SimpleTable headers={['Name', 'Minutes per part', `Supplies ${sym}/part`]}>
                {settings.postProcessing.map((p, i) => {
                  const name = p.name || `Option ${i + 1}`;
                  const upd = (patch: Partial<PostProcessOption>) => updateAt('postProcessing', i, patch);
                  return (
                    <tr key={p.id}>
                      <td className="edit-table__name">
                        <TextField hideLabel label={`Finishing option ${i + 1} name`} value={p.name} onChange={(v) => upd({ name: v })} />
                      </td>
                      <td>
                        <NumberField hideLabel label={`${name} minutes per part`} value={p.minutesPerPart} min={0} onChange={(v) => upd({ minutesPerPart: v })} />
                      </td>
                      <td>
                        <NumberField hideLabel label={`${name} supplies per part`} value={p.materialCostPerPart} min={0} onChange={(v) => upd({ materialCostPerPart: v })} />
                      </td>
                      <td>
                        <RemoveButton label={name} disabled={settings.postProcessing.length <= 1} onClick={() => removeAt('postProcessing', i, name)} />
                      </td>
                    </tr>
                  );
                })}
              </SimpleTable>
              <button type="button" className="btn btn--soft" onClick={() => set({ postProcessing: [...settings.postProcessing, { id: newId('post'), name: 'New finish', minutesPerPart: 10, materialCostPerPart: 0 }] })}>
                Add finish
              </button>
            </Card>
            <Card title="Turnaround" description="Price multiplier for faster delivery.">
              <SimpleTable headers={['Name', 'Price ×']}>
                {settings.urgency.map((u, i) => {
                  const name = u.name || `Option ${i + 1}`;
                  const upd = (patch: Partial<UrgencyOption>) => updateAt('urgency', i, patch);
                  return (
                    <tr key={u.id}>
                      <td className="edit-table__name">
                        <TextField hideLabel label={`Turnaround option ${i + 1} name`} value={u.name} onChange={(v) => upd({ name: v })} />
                      </td>
                      <td>
                        <NumberField hideLabel label={`${name} price multiplier`} value={u.multiplier} min={0.1} max={10} step={0.05} onChange={(v) => upd({ multiplier: v })} />
                      </td>
                      <td>
                        <RemoveButton label={name} disabled={settings.urgency.length <= 1} onClick={() => removeAt('urgency', i, name)} />
                      </td>
                    </tr>
                  );
                })}
              </SimpleTable>
              <button type="button" className="btn btn--soft" onClick={() => set({ urgency: [...settings.urgency, { id: newId('urg'), name: 'Same day', multiplier: 1.6 }] })}>
                Add option
              </button>
            </Card>
            <Card title="Quantity discounts" description="The biggest matching tier applies.">
              <SimpleTable headers={['From qty', 'Discount %']}>
                {settings.quantityDiscounts.length === 0 && (
                  <tr>
                    <td colSpan={3} className="edit-table__empty">
                      No discounts yet.
                    </td>
                  </tr>
                )}
                {settings.quantityDiscounts.map((d, i) => {
                  const upd = (patch: Partial<QuantityDiscount>) => updateAt('quantityDiscounts', i, patch);
                  return (
                    <tr key={i}>
                      <td>
                        <NumberField hideLabel label={`Tier ${i + 1} from quantity`} value={d.minQty} min={2} integer onChange={(v) => upd({ minQty: v })} />
                      </td>
                      <td>
                        <NumberField hideLabel label={`Tier ${i + 1} discount`} value={d.percent} min={0} max={100} onChange={(v) => upd({ percent: v })} />
                      </td>
                      <td>
                        <RemoveButton label={`the ${d.minQty}+ tier`} onClick={() => removeAt('quantityDiscounts', i, `the ${d.minQty}+ tier`)} />
                      </td>
                    </tr>
                  );
                })}
              </SimpleTable>
              <button
                type="button"
                className="btn btn--soft"
                onClick={() => {
                  const last = settings.quantityDiscounts.reduce((m, d) => Math.max(m, d.minQty), 0);
                  set({ quantityDiscounts: [...settings.quantityDiscounts, { minQty: last ? last * 2 : 5, percent: 5 }] });
                }}
              >
                Add tier
              </button>
            </Card>
          </>
        )}

        {tab === 'slicer' && <SlicerTab settings={settings} set={set} server={server} onStatus={setStatus} />}

        {tab === 'backup' && <BackupTab settings={settings} onChange={onChange} onStatus={setStatus} onUndo={setUndo} />}
      </div>
    </div>
  );
}

function SlicerTab({ settings, set, server, onStatus }: { settings: ShopSettings; set: (p: Partial<ShopSettings>) => void; server: ServerState; onStatus: (s: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const profile = settings.slicerProfile;

  const load = async (file: File) => {
    setError(null);
    if (file.size > 2 * 1024 * 1024) return setError('That file is too big to be a PrusaSlicer config (over 2 MB).');
    const text = await file.text();
    if (!/^\s*layer_height\s*=/m.test(text) || !/^\s*nozzle_diameter\s*=/m.test(text)) {
      return setError(`"${file.name}" doesn't look like a PrusaSlicer config. In PrusaSlicer use File → Export → Export Config.`);
    }
    set({ slicerProfile: { name: file.name.replace(/\.ini$/i, ''), ini: text } });
    onStatus(`Using ${file.name} for all quotes.`);
  };

  return (
    <>
      <Card title="Slicer server">
        <dl className="kv">
          <div>
            <dt>Status</dt>
            <dd>
              {server.status === 'online' ? (
                <span className="badge badge--ok">Connected</span>
              ) : server.status === 'checking' ? (
                <span className="badge">Checking…</span>
              ) : (
                <span className="badge badge--warn">Offline</span>
              )}
            </dd>
          </div>
          {server.status === 'online' && (
            <>
              <div>
                <dt>Slicer</dt>
                <dd>{server.slicer.replace(/ based on.*/, '')}</dd>
              </div>
              <div>
                <dt>Largest upload</dt>
                <dd>{server.maxUploadMb >= 1024 ? `${(server.maxUploadMb / 1024).toFixed(1)} GB` : `${server.maxUploadMb} MB`}</dd>
              </div>
            </>
          )}
        </dl>
        {server.status === 'offline' && (
          <p className="callout callout--warn">
            {server.error} Start it with <code>npm run server</code>. Until then, prices are estimates.
          </p>
        )}
      </Card>

      <Card title="Printer profile" description="For exact quotes, give the slicer the same profile you print with.">
        <div className="profile">
          <div className="profile__now">
            <span className="profile__label">In use</span>
            <strong>{profile ? profile.name : 'Built-in profile'}</strong>
            <span className="profile__sub">{profile ? 'Your exported PrusaSlicer config' : 'Typical 0.4 mm nozzle printer, 3 walls, gyroid infill'}</span>
          </div>
          <div className="profile__actions">
            <button type="button" className="btn btn--primary" onClick={() => ref.current?.click()}>
              {profile ? 'Replace profile' : 'Upload profile (.ini)'}
            </button>
            {profile && (
              <button type="button" className="btn btn--soft" onClick={() => set({ slicerProfile: null })}>
                Use built-in
              </button>
            )}
          </div>
          <input
            ref={ref}
            type="file"
            accept=".ini,text/plain"
            className="visually-hidden"
            tabIndex={-1}
            aria-label="PrusaSlicer config file"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) load(f);
              e.target.value = '';
            }}
          />
        </div>
        {error && (
          <p role="alert" className="callout callout--error">
            {error}
          </p>
        )}
        <ol className="steps">
          <li>Open PrusaSlicer and pick your printer, print and filament settings.</li>
          <li>
            Go to <strong>File → Export → Export Config</strong> and save the <code>.ini</code> file.
          </li>
          <li>Upload it here. Layer height, infill, supports and material are still set per quote.</li>
        </ol>
      </Card>
    </>
  );
}

function BackupTab({ settings, onChange, onStatus, onUndo }: { settings: ShopSettings; onChange: Props['onChange']; onStatus: (s: string) => void; onUndo: (u: Undo) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <Card title="Backup" description="Move your settings to another computer or browser.">
      <div className="row-actions">
        <button
          type="button"
          className="btn btn--soft"
          onClick={() => {
            const url = URL.createObjectURL(new Blob([JSON.stringify(settings, null, 2)], { type: 'application/json' }));
            const a = document.createElement('a');
            a.href = url;
            a.download = 'print-quote-settings.json';
            a.click();
            URL.revokeObjectURL(url);
            onStatus('Settings file downloaded.');
          }}
        >
          Export settings
        </button>
        <button type="button" className="btn btn--soft" onClick={() => ref.current?.click()}>
          Import settings
        </button>
        <button
          type="button"
          className="btn btn--danger"
          onClick={() => {
            if (!window.confirm('Reset every rate, material and option to the defaults?')) return;
            const before = settings;
            onChange(structuredClone(DEFAULT_SETTINGS));
            onUndo({ label: 'your settings', restore: () => onChange(before) });
          }}
        >
          Reset to defaults
        </button>
        <input
          ref={ref}
          type="file"
          accept="application/json,.json"
          className="visually-hidden"
          tabIndex={-1}
          aria-label="Settings file"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            try {
              onChange(mergeSettings(JSON.parse(await f.text())));
              onStatus(`Settings loaded from ${f.name}.`);
            } catch {
              onStatus(`Couldn't read ${f.name}. Pick a file exported from this app.`);
            }
          }}
        />
      </div>
    </Card>
  );
}

function Card({ title, description, children, wide }: { title: string; description?: string; children: ReactNode; wide?: boolean }) {
  const id = `card-${title.toLowerCase().replace(/[^a-z]+/g, '-')}`;
  return (
    <section className={`card${wide ? ' card--wide' : ''}`} aria-labelledby={id}>
      <h2 id={id} className="card__title">
        {title}
      </h2>
      {description && <p className="card__desc">{description}</p>}
      <div className="card__grid">{children}</div>
    </section>
  );
}

function SimpleTable({ headers, children }: { headers: string[]; children: ReactNode }) {
  return (
    <div className="table-wrap">
      <table className="edit-table">
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
            <th scope="col">
              <span className="visually-hidden">Remove</span>
            </th>
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function RemoveButton({ label, onClick, disabled }: { label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="icon-btn icon-btn--plain" onClick={onClick} disabled={disabled} aria-label={`Remove ${label}`} title={`Remove ${label}`}>
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path d="M5 6h10M8 6V4.5h4V6M6.5 6l.6 9.5h5.8l.6-9.5" />
      </svg>
    </button>
  );
}

function BuildVolume({ value, onChange }: { value: Vec3; onChange: (v: Vec3) => void }) {
  return (
    <fieldset className="build-volume">
      <legend className="field__label">Build volume (mm)</legend>
      <div className="build-volume__row">
        {(['x', 'y', 'z'] as const).map((axis) => (
          <NumberField key={axis} label={axis.toUpperCase()} value={value[axis]} min={1} onChange={(v) => onChange({ ...value, [axis]: v })} />
        ))}
      </div>
    </fieldset>
  );
}

function newId(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}

function subscribe(cb: () => void) {
  window.addEventListener('hashchange', cb);
  return () => window.removeEventListener('hashchange', cb);
}

function useSettingsTab(): TabId {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash);
  const id = hash.split('/')[2];
  return (TABS.find((t) => t.id === id)?.id ?? 'pricing') as TabId;
}

const BREAKDOWN_HINT: Record<CustomerBreakdown, string> = {
  total: 'Customers see one price, with no lines. Applies to the quote screen, PDF, share link and copied text.',
  summary: 'One printing line, plus any rush fee, discount, minimum order top-up and tax.',
  full: 'Material, printing time, electricity, handling and more. Each line includes your margin, so your costs and profit stay private.',
};

/** Example lines for the settings preview; each set adds up to 240. */
const SAMPLE_LINES: Record<CustomerBreakdown, [string, string, number][]> = {
  total: [],
  summary: [['3D printing', 'PLA, standard quality', 240]],
  full: [
    ['Material · PLA', '48 g', 66],
    ['Printing', '2 h 30 min of printer time', 48.75],
    ['Electricity', '0.38 kWh', 3.9],
    ['Setup & handling', '20 min of hands-on work', 108.33],
    ['Reprint allowance', 'Covers prints that fail', 13.02],
  ],
};

function TimeAdjustHint({ pct }: { pct: number }) {
  if (!pct) return <>If prints take longer than the slicer says, enter how much. Example: slicer says 2 h, real print takes 2 h 12 min → 10.</>;
  return (
    <>
      A 2 h slicer estimate is charged as {fmtHours(2 * (1 + pct / 100))}.
    </>
  );
}

const BRAND_PRESETS = ['#4f46e5', '#2563eb', '#0891b2', '#059669', '#ea580c', '#e11d48', '#9333ea', '#27272a'];

function BrandTab({ settings, set, onStatus }: { settings: ShopSettings; set: (patch: Partial<ShopSettings>) => void; onStatus: (s: string) => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [logoError, setLogoError] = useState('');
  const [hexDraft, setHexDraft] = useState<string | null>(null);

  const pickLogo = async (file: File) => {
    setLogoError('');
    try {
      const logo = await logoDataUrl(file);
      set({ logo });
      onStatus('Logo updated.');
    } catch (e) {
      setLogoError(e instanceof Error ? e.message : 'Could not read that image.');
    }
  };

  const sample: CustomerQuote = {
    v: 1,
    no: 'Q-000000-DEMO',
    date: new Date().toISOString().slice(0, 10),
    validDays: Math.max(0, Math.round(settings.quoteValidDays)),
    shop: { name: settings.shopName.trim(), contact: settings.shopContact.trim(), color: settings.brandColor },
    model: 'bracket.stl',
    specs: [
      ['Material', 'PLA'],
      ['Quality', 'Standard · 0.2 mm layers'],
      ['Print time', '2 h 30 min'],
    ],
    qty: 1,
    currency: settings.currencySymbol,
    lines: SAMPLE_LINES[settings.customerBreakdown],
    total: 240,
    perUnit: 240,
    exact: true,
    notes: settings.quoteNotes.trim(),
  };

  return (
    <>
      <Card title="Shop details" description="Printed at the top of every customer quote and PDF.">
        <TextField label="Shop name" value={settings.shopName} onChange={(shopName) => set({ shopName })} />
        <TextField label="Contact" value={settings.shopContact} maxLength={160} placeholder="Phone, email or address" onChange={(shopContact) => set({ shopContact })} />
        <div className="field logo-field">
          <span className="field__label" id="logo-label">
            Logo
          </span>
          <div className="logo-field__row">
            <span className="logo-field__preview">{settings.logo ? <img src={settings.logo} alt="Current logo" width="48" height="48" /> : <span aria-hidden="true">{(settings.shopName.trim() || 'P').charAt(0).toUpperCase()}</span>}</span>
            <button type="button" className="btn btn--soft" onClick={() => fileRef.current?.click()} aria-describedby="logo-label">
              {settings.logo ? 'Change' : 'Upload'}
            </button>
            {settings.logo && (
              <button type="button" className="btn btn--link" onClick={() => set({ logo: '' })}>
                Remove
              </button>
            )}
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/svg+xml"
              className="visually-hidden"
              tabIndex={-1}
              aria-label="Logo image"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) pickLogo(f);
                e.target.value = '';
              }}
            />
          </div>
          {logoError ? (
            <p className="field__error" role="alert">
              {logoError}
            </p>
          ) : (
            <p className="field__hint">PNG, JPG, WebP or SVG. Square works best.</p>
          )}
        </div>
      </Card>

      <Card title="Brand colour" description="Used for buttons in the app and the accents on printed quotes.">
        <fieldset className="brand-colors">
          <legend className="visually-hidden">Brand colour</legend>
          <div className="swatches">
            {BRAND_PRESETS.map((c) => (
              <label key={c} className="swatch-opt" title={c}>
                <input type="radio" name="brand" value={c} checked={settings.brandColor.toLowerCase() === c} onChange={() => {
                    setHexDraft(null);
                    set({ brandColor: c });
                  }} />
                <span style={{ background: c }}>
                  <span className="visually-hidden">{c}</span>
                </span>
              </label>
            ))}
            <label className="swatch-opt swatch-opt--custom" title="Custom colour">
              <input type="color" value={settings.brandColor} onChange={(e) => {
                  setHexDraft(null);
                  set({ brandColor: e.target.value });
                }} />
              <span className="visually-hidden">Custom colour</span>
            </label>
          </div>
          <div className="brand-colors__hex">
            <TextField
              label="Hex"
              value={hexDraft ?? settings.brandColor}
              maxLength={7}
              onChange={(v) => {
                const hex = v.startsWith('#') ? v : `#${v}`;
                setHexDraft(v);
                if (isHexColor(hex)) set({ brandColor: hex.toLowerCase() });
              }}
            />
            {settings.brandColor !== DEFAULT_SETTINGS.brandColor && (
              <button
                type="button"
                className="btn btn--link"
                onClick={() => {
                  setHexDraft(null);
                  set({ brandColor: DEFAULT_SETTINGS.brandColor });
                }}
              >
                Reset
              </button>
            )}
          </div>
        </fieldset>
      </Card>

      <Card title="Customer quotes">
        <div className="card__full breakdown-pick">
          <Segmented<CustomerBreakdown>
            legend="Price breakdown customers see"
            value={settings.customerBreakdown}
            onChange={(customerBreakdown) => set({ customerBreakdown })}
            options={[
              { value: 'total', label: 'Total only' },
              { value: 'summary', label: 'Short' },
              { value: 'full', label: 'Full' },
            ]}
          />
          <p className="field__hint">{BREAKDOWN_HINT[settings.customerBreakdown]}</p>
          <table className="lines breakdown-pick__sample">
            <caption className="visually-hidden">Example of what customers see</caption>
            <tbody>
              {sample.lines.map(([label, detail, amount]) => (
                <tr key={label}>
                  <th scope="row">
                    {label}
                    {detail && <small>{detail}</small>}
                  </th>
                  <td>{fmtMoney(amount, settings.currencySymbol)}</td>
                </tr>
              ))}
              <tr className="lines__total">
                <th scope="row">Total</th>
                <td>{fmtMoney(sample.total, settings.currencySymbol)}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <NumberField label="Valid for" suffix="days" value={settings.quoteValidDays} min={0} max={365} integer onChange={(quoteValidDays) => set({ quoteValidDays })} hint="0 leaves the expiry date off." />
        <div className="card__full">
          <TextField label="Notes and terms" rows={3} maxLength={600} value={settings.quoteNotes} onChange={(quoteNotes) => set({ quoteNotes })} hint="Printed at the bottom of the quote." />
        </div>
      </Card>

      <section className="card" aria-labelledby="card-preview">
        <h2 id="card-preview" className="card__title">
          Preview
        </h2>
        <p className="card__desc">How the top of a customer quote looks.</p>
        <div className="brand-preview" aria-hidden="true">
          <QuoteDocument cq={sample} logo={settings.logo || undefined} className="quote-doc--screen quote-doc--mini" />
        </div>
      </section>
    </>
  );
}

/** Reads a logo and shrinks raster images to 256 px so settings stay small. */
async function logoDataUrl(file: File): Promise<string> {
  const okTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];
  if (!okTypes.includes(file.type)) throw new Error('Use a PNG, JPG, WebP or SVG image.');
  if (file.type === 'image/svg+xml') {
    if (file.size > 100 * 1024) throw new Error('That SVG is over 100 KB. Use a simpler file or a PNG.');
    return await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(new Error('Could not read that image.'));
      r.readAsDataURL(file);
    });
  }
  if (file.size > 10 * 1024 * 1024) throw new Error('That image is over 10 MB.');
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error('Could not read that image.');
  });
  const k = Math.min(1, 256 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * k));
  canvas.height = Math.max(1, Math.round(bitmap.height * k));
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/png');
}
