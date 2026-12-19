import { useRef, useState } from 'react';
import type { Vec3 } from '../lib/geometry';
import { UPLOAD_EXTENSIONS } from '../lib/loadModel';
import { fmtBytes, fmtNum } from '../lib/pricing';
import { ModelViewer, type ViewName } from './ModelViewer';

export type PreviewState =
  | { status: 'loading' }
  | { status: 'ready'; positions: Float32Array; overhangMask: Uint8Array }
  | { status: 'none'; reason: string };

export type UploadState =
  | { status: 'uploading'; progress: number }
  | { status: 'measuring' }
  | { status: 'done' }
  | { status: 'error'; error: string }
  | { status: 'skipped' };

interface Props {
  name: string;
  bytes: number;
  preview: PreviewState;
  upload: UploadState;
  /** Set while the slicer works on this model; pct is 0–1 once it reports. */
  slicing: { pct?: number; queued: number } | null;
  dims: Vec3 | null;
  volumeCm3: number | null;
  watertight: boolean | null;
  triangles: number | null;
  color: string;
  scaleToMm: number;
  bed: Vec3;
  /** "2 of 5" when the order has several files. */
  position: { index: number; total: number } | null;
  onAdd: (files: File[]) => void;
  onClear: () => void;
}

export function ModelStage(p: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [showOverhangs, setShowOverhangs] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [view, setView] = useState<{ name: ViewName; n: number }>({ name: 'iso', n: 0 });
  const [spin, setSpin] = useState(false);
  const ready = p.preview.status === 'ready';

  return (
    <section
      className={`stage${dragging ? ' stage--over' : ''}`}
      aria-label="Model"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        const files = [...e.dataTransfer.files];
        if (files.length) p.onAdd(files);
      }}
    >
      {p.upload.status === 'uploading' && (
        <div className="stage__progress" role="progressbar" aria-label="Uploading model" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(p.upload.progress * 100)}>
          <span style={{ transform: `scaleX(${p.upload.progress})` }} />
        </div>
      )}

      <div className="stage__view">
        {p.preview.status === 'ready' ? (
          <ModelViewer
            positions={p.preview.positions}
            overhangMask={p.preview.overhangMask}
            showOverhangs={showOverhangs}
            color={p.color}
            scale={p.scaleToMm}
            bed={p.bed}
            label={p.name}
            view={view}
            autoRotate={spin}
            scan={p.slicing ? (p.slicing.queued ? null : (p.slicing.pct ?? -1)) : undefined}
          />
        ) : p.preview.status === 'loading' ? (
          <div className="stage__empty" role="status">
            <svg viewBox="0 0 48 48" aria-hidden="true" className="stage__cube stage__cube--pulse">
              <path d="M24 5 41 14.5v19L24 43 7 33.5v-19Z M7 14.5 24 24l17-9.5 M24 24v19" />
            </svg>
            <span>Building 3D preview…</span>
          </div>
        ) : (
          <div className="stage__empty">
            <svg viewBox="0 0 48 48" aria-hidden="true" className="stage__cube">
              <path d="M24 5 41 14.5v19L24 43 7 33.5v-19Z M7 14.5 24 24l17-9.5 M24 24v19" />
            </svg>
            <span>{p.preview.reason}</span>
          </div>
        )}
      </div>

      <div className="stage__top">
        <div className="stage__file">
          <span className="stage__name" title={p.name}>
            {p.name}
          </span>
          <span className="stage__meta">{p.position ? `File ${p.position.index} of ${p.position.total} · ` : ''}{fmtBytes(p.bytes)}{p.triangles ? ` · ${p.triangles.toLocaleString()} triangles` : ''}</span>
        </div>
        <div className="stage__actions">
          {ready && (
            <button type="button" className={`icon-btn${showOverhangs ? ' icon-btn--on' : ''}`} aria-pressed={showOverhangs} onClick={() => setShowOverhangs((v) => !v)} title="Highlight areas that need support">
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <path d="M3 6h14M6 6v11M14 6v11M3 17h14" />
              </svg>
              <span className="icon-btn__text">Supports</span>
            </button>
          )}
          <button type="button" className="icon-btn" onClick={() => inputRef.current?.click()} title="Add more files to this quote">
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="M10 4v12M4 10h12" />
            </svg>
            <span className="icon-btn__text">Add files</span>
          </button>
          <button type="button" className="icon-btn" onClick={p.onClear} aria-label="Close all files and start a new quote" title="New quote">
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="M5 5l10 10M15 5 5 15" />
            </svg>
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
              const files = [...(e.target.files ?? [])];
              if (files.length) p.onAdd(files);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      <div className="stage__bottom">
        <div className="stage__chips">
          {p.dims && (
            <span className="chip">
              {fmtNum(p.dims.x, 1)} × {fmtNum(p.dims.y, 1)} × {fmtNum(p.dims.z, 1)} mm
            </span>
          )}
          {p.volumeCm3 !== null && <span className="chip">{fmtNum(p.volumeCm3, 1)} cm³</span>}
          {p.watertight === false && <span className="chip chip--warn">Mesh has holes</span>}
          {p.upload.status === 'uploading' && <span className="chip chip--accent">Uploading {Math.round(p.upload.progress * 100)}%</span>}
          {p.upload.status === 'measuring' && <span className="chip chip--accent">Reading model on server…</span>}
          {p.slicing && (
            <span className="chip chip--accent">
              <span className="spinner spinner--sm" aria-hidden="true" />
              {p.slicing.queued ? 'Waiting to slice' : p.slicing.pct !== undefined ? `Slicing ${Math.floor(p.slicing.pct * 100)}%` : 'Slicing…'}
            </span>
          )}
          {showOverhangs && ready && (
            <span className="chip">
              <span className="swatch" aria-hidden="true" /> needs support
            </span>
          )}
        </div>
        {ready && (
          <div className="viewbar" role="group" aria-label="Camera">
            {(
              [
                ['iso', '3D'],
                ['front', 'Front'],
                ['side', 'Side'],
                ['top', 'Top'],
              ] as const
            ).map(([name, label]) => (
              <button key={name} type="button" className="viewbar__btn" aria-pressed={view.name === name} onClick={() => setView((v) => ({ name, n: v.n + 1 }))}>
                {label}
              </button>
            ))}
            <button type="button" className="viewbar__btn viewbar__btn--icon" aria-pressed={spin} onClick={() => setSpin((v) => !v)} aria-label="Turntable spin" title="Turntable spin">
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <path d="M16.5 10a6.5 6.5 0 1 1-2-4.7M16.5 3v3.5H13" />
              </svg>
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
