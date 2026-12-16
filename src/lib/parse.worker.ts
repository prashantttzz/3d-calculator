/// <reference lib="webworker" />
// Parses and measures a model off the main thread so the page stays responsive.
import { analyzeTriangles } from './geometry';
import { loadModelFile, orientToZUp, type UpAxis } from './loadModel';

export interface ParseRequest {
  file: File;
  up: UpAxis | null; // null = use the format's usual up axis
  overhangAngle: number;
}

export type ParseResponse =
  | { ok: true; positions: Float32Array; overhangMask: Uint8Array; stats: Omit<ReturnType<typeof analyzeTriangles>, 'overhangMask'>; up: UpAxis }
  | { ok: false; error: string };

self.onmessage = async (e: MessageEvent<ParseRequest>) => {
  try {
    const model = await loadModelFile(e.data.file);
    const up = e.data.up ?? model.suggestedUp;
    const positions = orientToZUp(model.positions, up);
    const { overhangMask, ...stats } = analyzeTriangles(positions, e.data.overhangAngle);
    const msg: ParseResponse = { ok: true, positions, overhangMask, stats, up };
    (self as unknown as Worker).postMessage(msg, [positions.buffer, overhangMask.buffer]);
  } catch (err) {
    const msg: ParseResponse = { ok: false, error: err instanceof Error ? err.message : String(err) };
    (self as unknown as Worker).postMessage(msg);
  }
};
