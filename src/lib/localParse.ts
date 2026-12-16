import { analyzeTriangles, type MeshStats } from './geometry';
import { extensionOf, loadModelFile, orientToZUp, type UpAxis } from './loadModel';
import type { ParseRequest, ParseResponse } from './parse.worker';

export interface LocalModel {
  positions: Float32Array;
  stats: MeshStats;
  up: UpAxis;
}

/**
 * Parses a model for the preview. STL/OBJ run in a Web Worker; 3MF needs DOMParser,
 * which workers do not have, so it runs on the main thread (3MF files are zipped and small).
 */
export function parseLocally(file: File, up: UpAxis | null, overhangAngle: number): { promise: Promise<LocalModel>; cancel: () => void } {
  if (extensionOf(file.name) === '.3mf') {
    let cancelled = false;
    const promise = (async () => {
      await new Promise((r) => setTimeout(r, 0));
      const model = await loadModelFile(file);
      if (cancelled) throw new Error('cancelled');
      const axis = up ?? model.suggestedUp;
      const positions = orientToZUp(model.positions, axis);
      return { positions, stats: analyzeTriangles(positions, overhangAngle), up: axis };
    })();
    return { promise, cancel: () => (cancelled = true) };
  }

  const worker = new Worker(new URL('./parse.worker.ts', import.meta.url), { type: 'module' });
  const promise = new Promise<LocalModel>((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<ParseResponse>) => {
      worker.terminate();
      const d = e.data;
      if (d.ok) resolve({ positions: d.positions, stats: { ...d.stats, overhangMask: d.overhangMask }, up: d.up });
      else reject(new Error(d.error));
    };
    worker.onerror = (e) => {
      worker.terminate();
      reject(new Error(e.message || 'The preview could not be built (the browser may be out of memory).'));
    };
    const req: ParseRequest = { file, up, overhangAngle };
    worker.postMessage(req);
  });
  return { promise, cancel: () => worker.terminate() };
}
