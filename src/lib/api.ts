import type { Vec3 } from './geometry';
import type { SliceRequest, SliceResult } from './pricing';

/**
 * Where the slicer server lives. Empty = same origin (local dev via the Vite proxy, or one server).
 * On Vercel set VITE_API_URL to the Render URL, e.g. https://print-quote-slicer.onrender.com
 */
const API = (import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '');

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export interface Health {
  ok: boolean;
  slicer: string | null;
  maxUploadMb: number;
  formats: string[];
}

export interface ServerModelInfo {
  size: Vec3;
  volume: number;
  triangles: number;
  manifold: boolean;
  objects: number;
}

export interface UploadResult {
  id: string;
  bytes: number;
  info: ServerModelInfo;
}

async function parse<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(body?.error || `The server answered ${res.status}.`, res.status);
  return body as T;
}

export async function getHealth(signal?: AbortSignal): Promise<Health> {
  const res = await fetch(`${API}/api/health`, { signal });
  return parse<Health>(res);
}

/** Upload with progress (fetch cannot report upload progress, XHR can). */
export function uploadModel(file: File, onProgress: (fraction: number) => void): { promise: Promise<UploadResult>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<UploadResult>((resolve, reject) => {
    xhr.open('POST', `${API}/api/models?name=${encodeURIComponent(file.name)}`);
    xhr.setRequestHeader('content-type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let body: { error?: string } | null = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* not JSON */
      }
      if (xhr.status >= 200 && xhr.status < 300 && body) resolve(body as UploadResult);
      else reject(new ApiError(body?.error || `Upload failed (${xhr.status || 'no connection'}).`, xhr.status));
    };
    xhr.onerror = () => reject(new ApiError('Could not reach the quote server. Check that it is running.', 0));
    xhr.onabort = () => reject(new ApiError('Upload cancelled.', 499));
    xhr.send(file);
  });
  return { promise, abort: () => xhr.abort() };
}

/** `jobId` lets the app ask for live progress with getSliceProgress while this runs. */
export async function sliceModel(modelId: string, req: SliceRequest, profile: string | null, signal?: AbortSignal, jobId?: string): Promise<SliceResult> {
  const res = await fetch(`${API}/api/slice`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ modelId, ...req, profile, jobId }),
    signal,
  });
  return parse<SliceResult>(res);
}

export interface SliceProgress {
  /** 0–100, from PrusaSlicer's own progress reports */
  pct: number;
  /** PrusaSlicer's stage name, e.g. "Making infill" */
  stage: string;
  /** Place in the queue when another slice is running; 0 = slicing now */
  queued: number;
}

export async function getSliceProgress(jobId: string, signal?: AbortSignal): Promise<SliceProgress> {
  const res = await fetch(`${API}/api/slice/progress?job=${encodeURIComponent(jobId)}`, { signal, cache: 'no-store' });
  return parse<SliceProgress>(res);
}

export function newJobId(): string {
  return typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}
