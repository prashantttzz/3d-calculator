import { useId, useState, type ReactNode } from 'react';

interface NumberFieldProps {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  /** Unit shown after the input, e.g. "%", "mm", "/kg" */
  suffix?: string;
  hint?: ReactNode;
  /** Hide the label visually (still read by screen readers) – for table cells. */
  hideLabel?: boolean;
  integer?: boolean;
}

/**
 * Number input that lets people type freely ("0.", "", "-") and only commits
 * valid numbers, showing an inline message for invalid ones.
 */
export function NumberField({ label, value, onChange, min, max, step = 1, suffix, hint, hideLabel, integer }: NumberFieldProps) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? formatForInput(value);
  const error = draft === null ? null : validate(draft, min, max, integer);

  return (
    <div className={`field${hideLabel ? ' field--bare' : ''}`}>
      <label htmlFor={id} className={hideLabel ? 'visually-hidden' : 'field__label'}>
        {label}
      </label>
      <div className="field__control">
        <input
          id={id}
          type="text"
          inputMode={integer ? 'numeric' : 'decimal'}
          autoComplete="off"
          value={text}
          aria-invalid={error ? true : undefined}
          aria-describedby={error || hint ? `${id}-msg` : undefined}
          onFocus={() => setDraft(formatForInput(value))}
          onBlur={() => setDraft(null)}
          onChange={(e) => {
            const next = e.target.value;
            setDraft(next);
            if (!validate(next, min, max, integer)) onChange(Number(next.replace(',', '.')));
          }}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
            e.preventDefault();
            const dir = e.key === 'ArrowUp' ? 1 : -1;
            let next = roundTo(value + dir * step * (e.shiftKey ? 10 : 1), step);
            if (min !== undefined) next = Math.max(min, next);
            if (max !== undefined) next = Math.min(max, next);
            setDraft(formatForInput(next));
            onChange(next);
          }}
        />
        {suffix && <span className="field__suffix" aria-hidden="true">{suffix}</span>}
      </div>
      {(error || hint) && (
        <p id={`${id}-msg`} className={error ? 'field__error' : 'field__hint'}>
          {error ?? hint}
        </p>
      )}
    </div>
  );
}

function validate(text: string, min?: number, max?: number, integer?: boolean): string | null {
  const t = text.trim().replace(',', '.');
  if (t === '') return 'Enter a number.';
  if (!/^-?\d*\.?\d+$|^-?\d+\.?$/.test(t)) return 'Use digits only, like 12.5';
  const n = Number(t);
  if (integer && !Number.isInteger(n)) return 'Use a whole number.';
  if (min !== undefined && n < min) return `Must be at least ${min}.`;
  if (max !== undefined && n > max) return `Must be at most ${max}.`;
  return null;
}

function formatForInput(n: number): string {
  return Number.isFinite(n) ? String(Math.round(n * 1e6) / 1e6) : '';
}

function roundTo(n: number, step: number): number {
  const decimals = Math.max(0, -Math.floor(Math.log10(step)));
  return Number(n.toFixed(Math.min(decimals + 2, 8)));
}

interface TextFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hideLabel?: boolean;
  maxLength?: number;
  hint?: ReactNode;
  /** Several lines (a textarea). */
  rows?: number;
  placeholder?: string;
}

export function TextField({ label, value, onChange, hideLabel, maxLength = 80, hint, rows, placeholder }: TextFieldProps) {
  const id = useId();
  return (
    <div className={`field${hideLabel ? ' field--bare' : ''}`}>
      <label htmlFor={id} className={hideLabel ? 'visually-hidden' : 'field__label'}>
        {label}
      </label>
      <div className="field__control">
        {rows ? (
          <textarea id={id} value={value} rows={rows} maxLength={maxLength} placeholder={placeholder} aria-describedby={hint ? `${id}-msg` : undefined} onChange={(e) => onChange(e.target.value)} />
        ) : (
          <input id={id} type="text" value={value} maxLength={maxLength} placeholder={placeholder} autoComplete="off" aria-describedby={hint ? `${id}-msg` : undefined} onChange={(e) => onChange(e.target.value)} />
        )}
      </div>
      {hint && <p id={`${id}-msg`} className="field__hint">{hint}</p>}
    </div>
  );
}

interface SelectFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
  hint?: ReactNode;
  hideLabel?: boolean;
}

export function SelectField({ label, value, onChange, children, hint, hideLabel }: SelectFieldProps) {
  const id = useId();
  return (
    <div className={`field${hideLabel ? ' field--bare' : ''}`}>
      <label htmlFor={id} className={hideLabel ? 'visually-hidden' : 'field__label'}>
        {label}
      </label>
      <div className="field__control field__control--select">
        <select id={id} value={value} onChange={(e) => onChange(e.target.value)} aria-describedby={hint ? `${id}-msg` : undefined}>
          {children}
        </select>
      </div>
      {hint && <p id={`${id}-msg`} className="field__hint">{hint}</p>}
    </div>
  );
}

interface SegmentedProps<T extends string> {
  legend: string;
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string; hint?: string }[];
  disabled?: boolean;
}

/** A row of radio buttons styled as a segmented control. */
export function Segmented<T extends string>({ legend, value, onChange, options, disabled }: SegmentedProps<T>) {
  const name = useId();
  return (
    <fieldset className="segmented" disabled={disabled}>
      <legend className="field__label">{legend}</legend>
      <div className="segmented__options">
        {options.map((o) => (
          <label key={o.value} className="segmented__option">
            <input type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} />
            <span className="segmented__text">
              {o.label}
              {o.hint && <small>{o.hint}</small>}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

interface StepperProps {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
}

/** − [n] + control for small whole numbers like quantity. */
export function Stepper({ label, value, onChange, min = 1, max = 10000 }: StepperProps) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const set = (n: number) => onChange(Math.min(max, Math.max(min, Math.round(n))));
  return (
    <div className="stepper">
      <label htmlFor={id} className="field__label">
        {label}
      </label>
      <div className="stepper__control">
        <button type="button" className="stepper__btn" onClick={() => set(value - 1)} disabled={value <= min} aria-label={`Decrease ${label.toLowerCase()}`}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10" /></svg>
        </button>
        <input
          id={id}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={draft ?? String(value)}
          onFocus={(e) => {
            setDraft(String(value));
            e.target.select();
          }}
          onBlur={() => setDraft(null)}
          onChange={(e) => {
            const t = e.target.value.replace(/[^\d]/g, '');
            setDraft(t);
            if (t) set(Number(t));
          }}
        />
        <button type="button" className="stepper__btn" onClick={() => set(value + 1)} disabled={value >= max} aria-label={`Increase ${label.toLowerCase()}`}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10M8 3v10" /></svg>
        </button>
      </div>
    </div>
  );
}

interface SwitchProps {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

export function Switch({ label, checked, onChange }: SwitchProps) {
  return (
    <label className="switch">
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="switch__track" aria-hidden="true" />
      <span>{label}</span>
    </label>
  );
}
