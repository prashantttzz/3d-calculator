/**
 * Mesh analysis for print quoting.
 *
 * Input is a flat triangle soup: 9 floats per triangle (x0,y0,z0, x1,y1,z1, x2,y2,z2),
 * Z is "up" (build direction), units are whatever the file used (usually mm).
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface MeshStats {
  triangleCount: number;
  /** Enclosed volume (file units³). Only meaningful for closed meshes. */
  volume: number;
  /** Total surface area (file units²). */
  surfaceArea: number;
  /** Bounding-box size. */
  size: Vec3;
  /**
   * Volume of the vertical "columns" between down-facing overhangs and the bed
   * (file units³). Multiply by a support density to get support material.
   */
  supportColumnVolume: number;
  /** Projected (XY) area of faces that need support (file units²). */
  overhangArea: number;
  /** Footprint area of the bounding box (file units²). */
  footprintArea: number;
  /** false when the mesh has holes / non-manifold edges; null when not checked (very large meshes). */
  watertight: boolean | null;
  /** Count of edges not shared by exactly two triangles. */
  badEdges: number;
  /** 1 per triangle that is an overhang needing support (for preview colouring). */
  overhangMask: Uint8Array;
}

const WATERTIGHT_CHECK_LIMIT = 1_500_000; // triangles

/**
 * @param positions flat triangle soup, Z-up
 * @param overhangAngleDeg faces leaning more than this many degrees away from vertical
 *   (towards facing straight down) need support. Slicers usually default to 45–55°.
 */
export function analyzeTriangles(positions: Float32Array | number[], overhangAngleDeg = 50): MeshStats {
  const triCount = Math.floor(positions.length / 9);
  if (triCount === 0) throw new Error('The file contains no triangles.');

  // Bounding box
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < triCount * 9; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) throw new Error('The file contains invalid coordinates.');

  const size = { x: maxX - minX, y: maxY - minY, z: maxZ - minZ };
  // Anything closer to the bed than this is "touching the bed" and needs no support.
  const bedTolerance = Math.max(0.2, size.z * 0.002);

  let signedVolume = 0;
  let area = 0;
  // First pass: volume & area (origin shifted to bbox min for numeric stability).
  for (let t = 0; t < triCount; t++) {
    const o = t * 9;
    const ax = positions[o] - minX, ay = positions[o + 1] - minY, az = positions[o + 2] - minZ;
    const bx = positions[o + 3] - minX, by = positions[o + 4] - minY, bz = positions[o + 5] - minZ;
    const cx = positions[o + 6] - minX, cy = positions[o + 7] - minY, cz = positions[o + 8] - minZ;

    // signed tetra volume with origin: a · (b × c) / 6
    signedVolume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;

    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    area += Math.sqrt(nx * nx + ny * ny + nz * nz) / 2;
  }

  // If the winding is inside-out, normals point inwards: flip them for overhang detection.
  const orient = signedVolume < 0 ? -1 : 1;
  const threshold = -Math.sin((overhangAngleDeg * Math.PI) / 180);

  const overhangMask = new Uint8Array(triCount);
  let supportColumnVolume = 0;
  let overhangArea = 0;
  for (let t = 0; t < triCount; t++) {
    const o = t * 9;
    const ax = positions[o], ay = positions[o + 1], az = positions[o + 2];
    const e1x = positions[o + 3] - ax, e1y = positions[o + 4] - ay, e1z = positions[o + 5] - az;
    const e2x = positions[o + 6] - ax, e2y = positions[o + 7] - ay, e2z = positions[o + 8] - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = (e1x * e2y - e1y * e2x) * orient;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (len === 0) continue;
    if (nz / len >= threshold) continue; // not facing down steeply enough

    const centroidZ = (az + positions[o + 5] + positions[o + 8]) / 3 - minZ;
    if (centroidZ <= bedTolerance) continue; // resting on the bed

    const projected = Math.abs(nz) / 2; // |n_z| / 2 = triangle area projected on XY
    overhangMask[t] = 1;
    overhangArea += projected;
    supportColumnVolume += projected * centroidZ;
  }

  let watertight: boolean | null = null;
  let badEdges = 0;
  if (triCount <= WATERTIGHT_CHECK_LIMIT) {
    badEdges = countBadEdges(positions, triCount, Math.max(size.x, size.y, size.z));
    watertight = badEdges === 0;
  }

  return {
    triangleCount: triCount,
    volume: Math.abs(signedVolume),
    surfaceArea: area,
    size,
    supportColumnVolume,
    overhangArea,
    footprintArea: size.x * size.y,
    watertight,
    badEdges,
    overhangMask,
  };
}

/** Counts edges not shared by exactly two triangles (holes / non-manifold geometry). */
function countBadEdges(positions: Float32Array | number[], triCount: number, extent: number): number {
  // Weld vertices that are within ~1e-5 of the model size of each other.
  const q = 1 / Math.max(extent * 1e-5, 1e-9);
  const vertexIds = new Map<string, number>();
  const ids = new Uint32Array(triCount * 3);
  for (let v = 0; v < triCount * 3; v++) {
    const o = v * 3;
    const key = `${Math.round(positions[o] * q)},${Math.round(positions[o + 1] * q)},${Math.round(positions[o + 2] * q)}`;
    let id = vertexIds.get(key);
    if (id === undefined) {
      id = vertexIds.size;
      vertexIds.set(key, id);
    }
    ids[v] = id;
  }

  const n = vertexIds.size;
  const edgeUse = new Map<number, number>();
  for (let t = 0; t < triCount; t++) {
    const a = ids[t * 3], b = ids[t * 3 + 1], c = ids[t * 3 + 2];
    if (a === b || b === c || a === c) continue; // degenerate sliver
    for (const [p, r] of [[a, b], [b, c], [c, a]]) {
      const key = p < r ? p * n + r : r * n + p;
      edgeUse.set(key, (edgeUse.get(key) ?? 0) + 1);
    }
  }
  let bad = 0;
  for (const count of edgeUse.values()) if (count !== 2) bad++;
  return bad;
}
