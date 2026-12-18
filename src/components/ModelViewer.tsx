import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { Vec3 } from '../lib/geometry';

interface ModelViewerProps {
  /** Z-up triangle soup in file units */
  positions: Float32Array;
  overhangMask: Uint8Array;
  showOverhangs: boolean;
  color: string;
  /** file units → mm */
  scale: number;
  bed: Vec3;
  label: string;
  /** Camera preset; bump `n` to apply the same one again. */
  view: { name: ViewName; n: number };
  autoRotate: boolean;
  /**
   * Slicing animation: a layer plane rising through the model.
   * undefined = off, -1 = sweep (progress unknown), null = paused (queued), 0–1 = progress.
   */
  scan?: number | null;
}

export type ViewName = 'iso' | 'front' | 'side' | 'top';

const VIEW_DIRS: Record<ViewName, THREE.Vector3> = {
  iso: new THREE.Vector3(0.75, 0.55, 1).normalize(),
  front: new THREE.Vector3(0, 0.12, 1).normalize(),
  side: new THREE.Vector3(1, 0.12, 0).normalize(),
  top: new THREE.Vector3(0, 1, 0.0001).normalize(),
};

/** The mounted viewer's snapshot function, for the printed quote's thumbnail. */
export const viewerSnapshot: { current: (() => string | null) | null } = { current: null };

const OVERHANG_COLOR = new THREE.Color('#e0413a');

interface Stage {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  holder: THREE.Group; // rotates Z-up to three's Y-up
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> | null;
  bed: THREE.Group | null;
  render: () => void;
}

export function ModelViewer({ positions, overhangMask, showOverhangs, color, scale, bed, label, view, autoRotate, scan }: ModelViewerProps) {
  const scanRef = useRef(scan);
  useEffect(() => {
    scanRef.current = scan;
  }, [scan]);
  const scanning = scan !== undefined;
  const hostRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Stage | null>(null);
  const [webglError, setWebglError] = useState<string | null>(null);

  // Set up renderer, scene and controls once.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    } catch {
      setWebglError('3D preview is not available in this browser (WebGL is off). The price is still calculated.');
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0x666655, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.8);
    sun.position.set(1, 2, 1.5);
    scene.add(sun);
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100_000);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = false;
    const holder = new THREE.Group();
    holder.rotation.x = -Math.PI / 2;
    scene.add(holder);

    const render = () => renderer.render(scene, camera);
    controls.addEventListener('change', render);
    const stage: Stage = { renderer, scene, camera, controls, holder, mesh: null, bed: null, render };
    stageRef.current = stage;

    const resize = () => {
      const w = host.clientWidth || 1;
      const h = host.clientHeight || 1;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      render();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(host);
    resize();

    return () => {
      ro.disconnect();
      controls.dispose();
      stage.mesh?.geometry.dispose();
      stage.mesh?.material.dispose();
      disposeGroup(stage.bed);
      renderer.dispose();
      renderer.domElement.remove();
      stageRef.current = null;
    };
  }, []);

  // Geometry: rebuild when the model changes.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    const box = geometry.boundingBox!;
    // Centre on the bed: XY centre at origin, lowest point on the bed.
    geometry.translate(-(box.min.x + box.max.x) / 2, -(box.min.y + box.max.y) / 2, -box.min.z);
    geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(positions.length), 3));

    const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.05, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geometry, material);
    if (stage.mesh) {
      stage.holder.remove(stage.mesh);
      stage.mesh.geometry.dispose();
      stage.mesh.material.dispose();
    }
    stage.mesh = mesh;
    stage.holder.add(mesh);
    // Colours, scale & camera are applied by the effect below.
  }, [positions]);

  // Appearance, scale, bed and camera framing.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage?.mesh) return;
    const { mesh } = stage;

    const base = new THREE.Color(color);
    const colors = mesh.geometry.getAttribute('color') as THREE.BufferAttribute;
    const arr = colors.array as Float32Array;
    for (let t = 0; t < overhangMask.length; t++) {
      const c = showOverhangs && overhangMask[t] ? OVERHANG_COLOR : base;
      for (let k = 0; k < 3; k++) {
        const o = (t * 3 + k) * 3;
        arr[o] = c.r;
        arr[o + 1] = c.g;
        arr[o + 2] = c.b;
      }
    }
    colors.needsUpdate = true;
    mesh.scale.setScalar(scale);

    disposeGroup(stage.bed);
    if (stage.bed) stage.holder.remove(stage.bed);
    stage.bed = makeBed(bed);
    stage.holder.add(stage.bed);
  }, [color, overhangMask, showOverhangs, scale, bed]);

  // Re-frame the camera when the model, its size or the chosen view changes (not on colour changes).
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage?.mesh) return;
    frame(stage, scale, VIEW_DIRS[view.name]);
    stage.render();
  }, [positions, scale, view]);

  // Slow turntable spin.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !autoRotate) return;
    stage.controls.autoRotate = true;
    stage.controls.autoRotateSpeed = 1.6;
    let raf = 0;
    let last = performance.now();
    const tick = (t: number) => {
      stage.controls.update((t - last) / 1000); // fires 'change', which renders
      last = t;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      stage.controls.autoRotate = false;
    };
  }, [autoRotate]);

  // Slicing: a glowing layer plane that climbs the model as the slicer reports progress.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage?.mesh || !scanning) return;
    const mesh = stage.mesh;
    mesh.geometry.computeBoundingBox();
    const box = mesh.geometry.boundingBox!;
    const w = (box.max.x - box.min.x) * scale * 1.25 + 4;
    const d = (box.max.y - box.min.y) * scale * 1.25 + 4;
    const top = box.max.z * scale;
    const accent = new THREE.Color(getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#4f46e5');

    const group = new THREE.Group();
    const plane = new THREE.Mesh(
      new THREE.PlaneGeometry(w, d),
      new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false }),
    );
    const edge = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(w, d)), new THREE.LineBasicMaterial({ color: accent, transparent: true, opacity: 0.85 }));
    group.add(plane, edge);
    group.renderOrder = 2;
    stage.holder.add(group);

    let raf = 0;
    let h = 0;
    const t0 = performance.now();
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    // Redrawing a huge mesh every frame can starve slow devices: fewer frames for big models.
    const tris = positions.length / 9;
    const minGap = tris > 1_500_000 ? 250 : tris > 500_000 ? 120 : tris > 150_000 ? 50 : 33;
    let lastDraw = 0;
    const tick = (t: number) => {
      const s = scanRef.current;
      let target: number;
      if (s === null || s === undefined) target = h; // queued: hold still
      else if (s < 0) target = calm ? h : top * (0.5 - 0.5 * Math.cos(((t - t0) / 2200) * Math.PI)); // unknown: sweep up and down
      else target = top * Math.min(1, Math.max(0, s));
      h += (target - h) * (s !== null && s !== undefined && s < 0 ? 1 : 0.08);
      group.position.z = h + 0.05;
      const pulse = calm ? 0.15 : 0.12 + 0.06 * Math.sin((t - t0) / 300);
      (plane.material as THREE.MeshBasicMaterial).opacity = pulse;
      if (t - lastDraw >= minGap) {
        lastDraw = t;
        stage.render();
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      stage.holder.remove(group);
      disposeGroup(group);
      stage.render();
    };
  }, [scanning, positions, scale]);

  // Clean three-quarter shot without the bed, for the printed quote.
  useEffect(() => {
    const snap = () => {
      const stage = stageRef.current;
      if (!stage?.mesh) return null;
      const { camera, controls } = stage;
      const pos = camera.position.clone();
      const target = controls.target.clone();
      const near = camera.near;
      const far = camera.far;
      const { renderer } = stage;
      const size = renderer.getSize(new THREE.Vector2());
      const ratio = renderer.getPixelRatio();
      const aspect = camera.aspect;
      if (stage.bed) stage.bed.visible = false;
      // Square shot for the thumbnail.
      renderer.setPixelRatio(1);
      renderer.setSize(480, 480, false);
      camera.aspect = 1;
      frame(stage, scale, VIEW_DIRS.iso, 1.05);
      stage.render();
      let url: string | null = null;
      try {
        url = renderer.domElement.toDataURL('image/png');
      } catch {
        url = null;
      }
      if (stage.bed) stage.bed.visible = true;
      renderer.setPixelRatio(ratio);
      renderer.setSize(size.x, size.y, false);
      camera.aspect = aspect;
      camera.position.copy(pos);
      camera.near = near;
      camera.far = far;
      camera.updateProjectionMatrix();
      controls.target.copy(target);
      controls.update();
      stage.render();
      return url;
    };
    viewerSnapshot.current = snap;
    return () => {
      if (viewerSnapshot.current === snap) viewerSnapshot.current = null;
    };
  }, [scale]);

  useEffect(() => {
    stageRef.current?.render();
  });

  return (
    <div className="viewer">
      <div ref={hostRef} className="viewer__canvas" role="img" aria-label={`3D preview of ${label}. Drag to rotate, scroll to zoom.`} />
      {webglError && <p className="viewer__fallback">{webglError}</p>}
    </div>
  );
}

function frame(stage: Stage, scale: number, dir: THREE.Vector3, tight = 1.4) {
  const mesh = stage.mesh!;
  mesh.geometry.computeBoundingSphere();
  const sphere = mesh.geometry.boundingSphere!;
  const radius = Math.max(sphere.radius * scale, 5);
  const target = new THREE.Vector3(0, sphere.center.z * scale, 0); // holder maps Z→Y
  const dist = (radius / Math.sin(THREE.MathUtils.degToRad(stage.camera.fov / 2))) * tight;
  stage.camera.position.copy(target).add(dir.clone().multiplyScalar(dist));
  stage.camera.near = dist / 100;
  stage.camera.far = dist * 100;
  stage.camera.updateProjectionMatrix();
  stage.controls.target.copy(target);
  stage.controls.update();
}

function makeBed(bed: Vec3): THREE.Group {
  const group = new THREE.Group();
  const plate = new THREE.Mesh(
    new THREE.PlaneGeometry(bed.x, bed.y),
    new THREE.MeshBasicMaterial({ color: 0x888888, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false }),
  );
  plate.position.z = -0.01;
  group.add(plate);
  const grid = new THREE.GridHelper(Math.max(bed.x, bed.y), Math.round(Math.max(bed.x, bed.y) / 10), 0x8a8a8a, 0xb5b5b5);
  grid.rotation.x = Math.PI / 2;
  grid.scale.set(bed.x / Math.max(bed.x, bed.y), 1, bed.y / Math.max(bed.x, bed.y));
  (grid.material as THREE.Material).transparent = true;
  (grid.material as THREE.Material).opacity = 0.45;
  group.add(grid);
  const frame = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(bed.x, bed.y, bed.z)),
    new THREE.LineBasicMaterial({ color: 0x9a9a9a, transparent: true, opacity: 0.35 }),
  );
  frame.position.z = bed.z / 2;
  group.add(frame);
  return group;
}

function disposeGroup(group: THREE.Group | null) {
  group?.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose();
    const mat = m.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
    else mat?.dispose();
  });
}
