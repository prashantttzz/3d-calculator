import { useRef, useState } from 'react';
import { UPLOAD_EXTENSIONS } from '../lib/loadModel';
import type { ServerState } from '../App';

interface Props {
  onFiles: (files: File[]) => void;
  onSample: () => void;
  server: ServerState;
  error: string | null;
}

export function UploadHero({ onFiles, onSample, server, error }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const limit = server.status === 'online' ? server.maxUploadMb : null;

  return (
    <section className="hero" aria-labelledby="hero-title">
      <ServerPill server={server} />
      <h1 id="hero-title" className="hero__title">
        Instant 3D print quotes
      </h1>
      <p className="hero__lead">Exact prices from your own slicer settings, ready to send to your customer.</p>

      <div
        className={`drop${dragging ? ' drop--over' : ''}`}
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
          if (files.length) onFiles(files);
        }}
      >
        <span className="drop__icon" aria-hidden="true">
          <svg viewBox="0 0 24 24">
            <path d="M12 16V4m0 0-4.5 4.5M12 4l4.5 4.5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
          </svg>
        </span>
        <p className="drop__title">Drop your models here</p>
        <p className="drop__sub">
          One or many files · STL, 3MF, OBJ or STEP{limit ? ` · up to ${limit >= 1024 ? `${(limit / 1024).toFixed(limit % 1024 ? 1 : 0)} GB` : `${limit} MB`}` : ''}
        </p>
        <button type="button" className="btn btn--primary" onClick={() => inputRef.current?.click()}>
          Choose files
        </button>
        <input
          ref={inputRef}
          type="file"
          accept={UPLOAD_EXTENSIONS.join(',')}
          multiple
          className="visually-hidden"
          tabIndex={-1}
          aria-label="Model files"
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            if (files.length) onFiles(files);
            e.target.value = '';
          }}
        />
      </div>

      {error && (
        <p role="alert" className="callout callout--error">
          {error}
        </p>
      )}

      <button type="button" className="btn btn--link" onClick={onSample}>
        No file handy? Try a sample model
      </button>

      <ol className="how" aria-label="How it works">
        <li>
          <span className="how__n" aria-hidden="true">
            1
          </span>
          <strong>Drop your models</strong>
          <span>One file or a whole set. Each is sliced with your printer profile.</span>
        </li>
        <li>
          <span className="how__n" aria-hidden="true">
            2
          </span>
          <strong>Pick material and quality</strong>
          <span>The price updates as you change options.</span>
        </li>
        <li>
          <span className="how__n" aria-hidden="true">
            3
          </span>
          <strong>Send the quote</strong>
          <span>Save a branded PDF or share a link.</span>
        </li>
      </ol>
    </section>
  );
}

export function ServerPill({ server }: { server: ServerState }) {
  if (server.status === 'checking') {
    return (
      <span className="pill" role="status">
        <span className="dot dot--idle" aria-hidden="true" /> Connecting to slicer…
      </span>
    );
  }
  if (server.status === 'offline') {
    return (
      <span className="pill pill--warn" role="status" title={server.error}>
        <span className="dot dot--warn" aria-hidden="true" /> Slicer offline: prices are estimates
      </span>
    );
  }
  return (
    <span className="pill" role="status">
      <span className="dot dot--ok" aria-hidden="true" /> PrusaSlicer connected
    </span>
  );
}
