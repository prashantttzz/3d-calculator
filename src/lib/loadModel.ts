import * as THREE from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';

export type UpAxis = 'z' | 'y';

export interface LoadedModel {
  name: string;
  /** Triangle soup, 9 floats per triangle, in the file's own axes. */
  positions: Float32Array;
  /** Which axis the file most likely uses as "up". */
  suggestedUp: UpAxis;
  fileBytes: number;
}

/** Formats the browser can open for the 3D preview. */
export const PREVIEW_EXTENSIONS = ['.stl', '.obj', '.3mf'];
/** Formats the slicer server accepts. */
export const UPLOAD_EXTENSIONS = ['.stl', '.3mf', '.obj', '.step', '.stp', '.amf'];
/** Bigger files skip the in-browser preview (the server still measures and slices them). */
export const PREVIEW_LIMIT_BYTES = 150 * 1024 * 1024;

export function extensionOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i < 0 ? '' : name.slice(i).toLowerCase();
}

export async function loadModelFile(file: File): Promise<LoadedModel> {
  const ext = extensionOf(file.name);
  if (!PREVIEW_EXTENSIONS.includes(ext)) {
    throw new Error(`No preview for ${ext || 'this'} files.`);
  }

  let positions: Float32Array;
  let suggestedUp: UpAxis = 'z';
  try {
    if (ext === '.stl') {
      const geometry = new STLLoader().parse(await file.arrayBuffer());
      positions = geometryToSoup(geometry);
      geometry.dispose();
    } else if (ext === '.obj') {
      const group = new OBJLoader().parse(await file.text());
      positions = objectToSoup(group);
      suggestedUp = 'y'; // OBJ exports (Blender, most DCC tools) are usually Y-up
    } else {
      const group = new ThreeMFLoader().parse(await file.arrayBuffer());
      positions = objectToSoup(group);
    }
  } catch (err) {
    throw new Error(`Could not read "${file.name}". The file may be damaged or in an unsupported variant. (${err instanceof Error ? err.message : String(err)})`);
  }
  if (positions.length < 9) throw new Error(`"${file.name}" contains no printable triangles.`);
  return { name: file.name, positions, suggestedUp, fileBytes: file.size };
}

/** Returns a copy rotated so that the chosen axis becomes +Z. */
export function orientToZUp(positions: Float32Array, up: UpAxis): Float32Array {
  if (up === 'z') return positions;
  const out = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    out[i] = positions[i];
    out[i + 1] = -positions[i + 2];
    out[i + 2] = positions[i + 1];
  }
  return out;
}

function geometryToSoup(geometry: THREE.BufferGeometry, matrix?: THREE.Matrix4): Float32Array {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  const attr = g.getAttribute('position');
  const out = new Float32Array(attr.count * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < attr.count; i++) {
    v.fromBufferAttribute(attr, i);
    if (matrix) v.applyMatrix4(matrix);
    out[i * 3] = v.x;
    out[i * 3 + 1] = v.y;
    out[i * 3 + 2] = v.z;
  }
  if (g !== geometry) g.dispose();
  // Drop a trailing partial triangle if any
  return out.length % 9 === 0 ? out : out.slice(0, out.length - (out.length % 9));
}

function objectToSoup(root: THREE.Object3D): Float32Array {
  root.updateMatrixWorld(true);
  const parts: Float32Array[] = [];
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh && mesh.geometry) parts.push(geometryToSoup(mesh.geometry, mesh.matrixWorld));
  });
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/** A built-in sample (a 60 mm torus knot) as a binary STL file, so it goes through the same path as uploads. */
export function sampleModelFile(): File {
  const geometry = new THREE.TorusKnotGeometry(18, 6, 200, 24);
  geometry.rotateX(Math.PI / 2);
  const positions = geometryToSoup(geometry);
  geometry.dispose();
  return new File([toBinaryStl(positions)], 'sample-torus-knot.stl', { type: 'model/stl' });
}

export function toBinaryStl(positions: Float32Array): ArrayBuffer {
  const tris = positions.length / 9;
  const buf = new ArrayBuffer(84 + tris * 50);
  const view = new DataView(buf);
  view.setUint32(80, tris, true);
  for (let t = 0; t < tris; t++) {
    const o = 84 + t * 50;
    const p = t * 9;
    const ux = positions[p + 3] - positions[p], uy = positions[p + 4] - positions[p + 1], uz = positions[p + 5] - positions[p + 2];
    const vx = positions[p + 6] - positions[p], vy = positions[p + 7] - positions[p + 1], vz = positions[p + 8] - positions[p + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    view.setFloat32(o, nx / len, true);
    view.setFloat32(o + 4, ny / len, true);
    view.setFloat32(o + 8, nz / len, true);
    for (let k = 0; k < 9; k++) view.setFloat32(o + 12 + k * 4, positions[p + k], true);
  }
  return buf;
}
