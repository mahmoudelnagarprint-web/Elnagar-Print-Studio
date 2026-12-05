/**
 * Elnagar Print Laser Studio - 3D Assembly Viewport Engine
 *
 * Two rendering contracts:
 *  - Native generators: Part2D[] → part2DToMesh() with normalised winding,
 *    centre-based extrusion and exact six-face assembly transforms.
 *  - Python-engine generators: the exact raw SVG through Three.js' official
 *    SVGLoader, extruded as a flat sheet on the wood bed.
 */

import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { SVGLoader } from 'three/examples/jsm/loaders/SVGLoader.js';
import { Box, Layers, MousePointerClick } from 'lucide-react';
import type { Contour2D, Part2D, Point2D, JointRect } from '../engine-2d/types';
import { partLocalToWorld, rectPolygon } from '../engine-2d/joinery-engine';
import { countSvgParts, formatMm, getSvgSizeMm } from '../engine-2d/raw-svg';
import { computeGrounding, gridPlan, type GroundingPlacement } from './grounding';

/**
 * One PREVIEW-ONLY move added on top of a part's seated assembly pose.
 * Assembly space (mm, radians). Consumed by `Viewer3DProps.partMoves` so a panel
 * can animate movable mechanisms (calendar rings, captive sliders) without
 * touching the `parts` array: no mesh rebuild, no export/DXF/nesting change and
 * no grounding change.
 */
export interface PartPreviewMove {
  /** Extra translation in assembly/world millimetres (z-up in assembly space, same as assemblyTransform.position). */
  translate?: [number, number, number];
  /** Optional rotation about an assembly-space axis through the part's own bounds centre. */
  axis?: [number, number, number];
  angle?: number;
}

export interface Viewer3DProps {
  parts: Part2D[];
  materialThickness: number;
  boxDimensions: { width: number; depth: number; height: number };
  /** 0 (closed) to 1 (fully exploded). */
  separation?: number;
  /** 0 (closed lid) to 1 (lid pivoted 90° about its back hinge edge). */
  lidOpening?: number;
  /**
   * 0 (drawers seated) to 1 (fully pulled out). Drives every part that declares
   * `kinematics: { type: 'slide' }` — the DeskOrganizer pulls its bottom and
   * shelf-converted drawers forward by 70 % of their own depth at 100 %.
   */
  drawerPreview?: number;
  selectedPartId?: string | null;
  onSelectPart?: (id: string | null) => void;
  /**
   * Fired when the user CLICKS (never on an orbit drag) a native part in the
   * scene, with that part's `Part2D.id`. Purely informational — the viewer does
   * not move or select anything by itself.
   */
  onPartClick?: (partId: string) => void;
  showLid?: boolean;
  /** Exact unmodified SVG from the Python engine (flat sheet preview). */
  rawSvg?: string | null;
  /**
   * LIVE JOINERY INSPECTOR (default OFF). When ON, every `JointRecord` rect is
   * baked into thin emerald (male tab) / cyan (female slot) seam lines attached
   * to the real panel meshes, so they follow the exploded view and the lid
   * hinge automatically.
   */
  showJoinery?: boolean;
  /**
   * Mating guides (only meaningful while `showJoinery` is ON **and** the
   * exploded view is active): dashed lines connecting each male tab world
   * centre to its mating female slot world centre.
   */
  showJointGuides?: boolean;
  /** One-click toggle rendered in the 3D navigation HUD (optional). */
  onToggleJoinery?: () => void;
  /**
   * Interactive click-to-open drawers & hinged lids/doors (default ON). When
   * the model declares drawer/hinge metadata, clicking any mechanism part
   * toggles that mechanism; orbit-dragging is guarded against misfires.
   */
  interactiveDrawers?: boolean;
  /**
   * Master presentation opening 0..1 (`معاينة فتح البوكس بالكامل`). Choreographs
   * lid → doors → drawers for the luxury gift box showcase.
   */
  showcaseOpening?: number;
  /**
   * VISUAL-ONLY translucent paper-towel reference cylinder. Never part of the
   * 2D cut list, SVG, DXF or nesting — it exists purely so the user sees the
   * real roll scale and the guaranteed radial clearance.
   */
  paperRoll?: {
    center: [number, number, number];
    axis: 'x' | 'y';
    diameter: number;
    length: number;
  } | null;
  /**
   * PREVIEW-ONLY per-part pose deltas keyed by `Part2D.id` (calendar rings /
   * captive sliders). Damped toward the target every frame. Never affects the
   * `parts` array, export, DXF, nesting or grounding.
   */
  partMoves?: Record<string, PartPreviewMove> | null;
  /**
   * VISUAL-ONLY warm LED preview (wooden house lamp). Draws a subtle amber
   * `PointLight` plus translucent diffuser panes in every window / photo hole
   * of a part carrying `meta.ledGlow`. Never exported to SVG / DXF / nesting.
   */
  showLedPreview?: boolean;
  /** 3-D preview finish preset (wood + overlay colours only). */
  finishScheme?: 'rose_white' | 'black_white' | 'natural_walnut';
}

/** Preview finish palettes (visual only — never part of the cut layout). */
const FINISH_PALETTES: Record<
  'rose_white' | 'black_white' | 'natural_walnut',
  { wood: number; acrylic: number }
> = {
  rose_white: { wood: 0xf0a9bd, acrylic: 0xfcf8f3 },
  black_white: { wood: 0x22232a, acrylic: 0xf4f4f2 },
  natural_walnut: { wood: 0xc49567, acrylic: 0xf0e2cb },
};

/* ── Preview pose channel (module-scope per-frame temporaries) ───────────── */

/**
 * Reusable temporaries for the PREVIEW-ONLY pose channel so the hot
 * `applyTransforms` loop never allocates (one Vector3/Quaternion reused for
 * every part).
 */
const PREVIEW_AXIS_TMP = new THREE.Vector3();
const PREVIEW_QUAT_TMP = new THREE.Quaternion();

/* ── Joinery inspector constants / helpers ──────────────────────────────── */

const JOINT_MALE_COLOR = 0x34d399;
const JOINT_MALE_WARN_COLOR = 0xfbbf24;
const JOINT_FEMALE_COLOR = 0x22d3ee;
const JOINT_GUIDE_COLOR = 0x94a3b8;

/** One dashed male-tab → female-slot mating guide. */
interface JointSeamGuide {
  line: THREE.Line;
  maleGroup: THREE.Object3D | null;
  femaleGroup: THREE.Object3D | null;
  /** Tab/slot centre in the male/female panel's own mesh-local frame (mm). */
  maleLocal: THREE.Vector3;
  femaleLocal: THREE.Vector3;
  malePart: Part2D;
  femalePart: Part2D;
  maleCentre: Point2D;
  femaleCentre: Point2D;
}

/**
 * Panel mesh that owns the part-local millimetre frame. For plain panels the
 * group itself is the mesh; for hinge pivots the mesh is nested inside.
 */
function panelHostFor(group: THREE.Object3D): THREE.Object3D {
  if ((group as THREE.Mesh).isMesh) return group;
  let host: THREE.Object3D | null = null;
  group.traverse((child) => {
    if (!host && (child as THREE.Mesh).isMesh) host = child;
  });
  return host ?? group;
}

/**
 * One closed seam line for a joint rect, expressed in the panel's mesh-local
 * frame (bounds-centred, millimetres) and lifted to the front cap plane.
 */
function jointRectLine(
  rect: JointRect,
  cx: number,
  cy: number,
  z: number,
  color: number
): THREE.LineLoop {
  const verts: number[] = [];
  for (const point of rectPolygon(rect)) verts.push(point[0] - cx, point[1] - cy, z);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  const material = new THREE.LineBasicMaterial({
    color,
    linewidth: 1,
    transparent: true,
    opacity: 0.95,
    depthWrite: false
  });
  const line = new THREE.LineLoop(geometry, material);
  line.frustumCulled = false;
  line.userData.isJointSeam = true;
  return line;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Native Part2D → centred extruded mesh                                     */
/* ────────────────────────────────────────────────────────────────────────── */

function contourArea(points: readonly [number, number][]): number {
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area / 2;
}

function cleanContour(points: readonly [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const p of points) {
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    const last = out[out.length - 1];
    if (!last || Math.hypot(last[0] - p[0], last[1] - p[1]) > 1e-7) out.push([p[0], p[1]]);
  }
  if (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-7) out.pop();
  }
  return out;
}

/**
 * Build crisp laser-cut outlines directly from the part contours.
 *
 * We deliberately do NOT use `EdgesGeometry` on the extrusion: earcut's hole
 * bridging leaves non-manifold coplanar triangles on the caps, which
 * `EdgesGeometry` then emits as long dark lines across otherwise flat faces.
 * Drawing the real contour loops at both cap planes plus the true vertical
 * corner edges is exact and artefact-free.
 */
function buildPanelOutline(
  part: Part2D,
  depth: number,
  cx: number,
  cy: number
): THREE.BufferGeometry {
  const verts: number[] = [];
  const half = depth / 2;
  const vert = (p: Point2D) => [p[0] - cx, p[1] - cy] as const;

  for (const contour of part.contours) {
    const pts = cleanContour(contour.points);
    if (pts.length < 2) continue;
    const n = pts.length;
    const segCount = contour.closed ? n : n - 1;

    for (let i = 0; i < segCount; i++) {
      const [ax, ay] = vert(pts[i]);
      const [bx, by] = vert(pts[(i + 1) % n]);
      // Both cap faces carry the exact cut outline.
      verts.push(ax, ay, half, bx, by, half);
      verts.push(ax, ay, -half, bx, by, -half);
    }

    // Vertical corner edges only at real corners (skip collinear vertices).
    const first = contour.closed ? 0 : 1;
    const last = contour.closed ? n : n - 1;
    for (let i = first; i < last; i++) {
      const prev = pts[(i - 1 + n) % n];
      const cur = pts[i];
      const next = pts[(i + 1) % n];
      const cross =
        (cur[0] - prev[0]) * (next[1] - cur[1]) -
        (cur[1] - prev[1]) * (next[0] - cur[0]);
      if (Math.abs(cross) <= 1e-9) continue;
      const [px, py] = vert(cur);
      verts.push(px, py, half, px, py, -half);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  return geometry;
}

function pointInPolygon2D(point: Point2D, polygon: Point2D[]): boolean {
  const [px, py] = point;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    const intersects = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/**
 * Build one extrudable shape per outer contour. Letters (e.g. "AB") and flex
 * strips expose several independent outers in a single Part2D; each hole is
 * assigned to the smallest outer that actually contains it.
 */
function shapesFromContours(part: Part2D): THREE.Shape[] {
  const outers: { contour: Contour2D; points: Point2D[]; area: number }[] = [];
  for (const contour of part.contours) {
    // Engrave contours are decorative scribe lines, not through-cuts: skip them
    // during extrusion so they never punch holes in the 3D model.
    if (contour.layer === 'engrave') continue;
    if (contour.isHole || contour.points.length < 3) continue;
    const points = cleanContour(contour.points);
    if (points.length < 3) continue;
    if (contourArea(points) < 0) points.reverse();
    outers.push({ contour, points, area: Math.abs(contourArea(points)) });
  }
  if (outers.length === 0) {
    // Fallback for a non-closed single contour: treat its points as an outer.
    const first = part.contours[0];
    if (!first) return [];
    const points = cleanContour(first.points);
    if (points.length < 3) return [];
    if (contourArea(points) < 0) points.reverse();
    outers.push({ contour: first, points, area: Math.abs(contourArea(points)) });
  }

  const shapes = outers.map((outer) => ({
    outer,
    shape: new THREE.Shape(outer.points.map(([x, y]) => new THREE.Vector2(x, y))),
  }));

  for (const hole of part.contours) {
    if (hole.layer === 'engrave') continue;
    if (!hole.isHole || hole.points.length < 3) continue;
    const holePoints = cleanContour(hole.points);
    if (holePoints.length < 3) continue;
    // Three.js expects clockwise hole winding.
    if (contourArea(holePoints) > 0) holePoints.reverse();

    const probe = holePoints[0];
    let best: (typeof shapes)[number] | null = null;
    for (const candidate of shapes) {
      if (!pointInPolygon2D(probe, candidate.outer.points)) continue;
      if (!best || candidate.outer.area < best.outer.area) best = candidate;
    }
    if (!best) continue;
    best.shape.holes.push(
      new THREE.Path(holePoints.map(([x, y]) => new THREE.Vector2(x, y)))
    );
  }

  return shapes.map((s) => s.shape);
}

/** Concatenate non-indexed geometries (position/normal/uv) into one. */
function mergeGeometries(geometries: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  if (geometries.length === 0) return null;
  if (geometries.length === 1) return geometries[0];

  const names = ['position', 'normal', 'uv'] as const;
  const merged = new THREE.BufferGeometry();

  for (const name of names) {
    const items = geometries.filter((g) => g.getAttribute(name));
    if (items.length === 0) continue;
    const itemSize = items[0].getAttribute(name).itemSize;
    const total = items.reduce(
      (sum, g) => sum + (g.getAttribute(name).array as ArrayLike<number>).length,
      0
    );
    const array = new Float32Array(total);
    let offset = 0;
    for (const g of items) {
      const source = g.getAttribute(name).array as ArrayLike<number>;
      array.set(source as unknown as ArrayLike<number>, offset);
      offset += source.length;
    }
    merged.setAttribute(name, new THREE.BufferAttribute(array, itemSize));
  }

  return merged;
}

/**
 * Build one panel: normalise winding, extrude along +Z by `thickness`, then
 * translate so the local origin is the panel's exact bounding-box centre.
 */
/**
 * Render a living-hinge flex wrap as a smooth 3D ribbon that follows its real
 * bend path, instead of a flat plank. The flat strip (with its kerf slit
 * lattice) stays the manufacturing truth in the 2D cut layout; this is preview
 * geometry only, built from `meta.curvedBand3D`.
 */
export function buildCurvedRibbon(part: Part2D, thickness: number, selected: boolean): THREE.Group | null {
  const spec = part.meta?.curvedBand3D;
  if (!spec || spec.pathPoints.length < 2) return null;
  const h = Math.max(spec.height, 0.1);
  const isAcrylic = part.material === 'acrylic';
  const isWalnut = part.meta?.surfaceTone === 'walnut' || spec.woodTone === 'walnut';
  const color = selected ? 0xf97316 : isWalnut ? 0x4a2f1b : isAcrylic ? 0x9fd8e8 : 0xd2a679;
  const mat = new THREE.MeshStandardMaterial({
    color,
    roughness: isAcrylic ? 0.16 : 0.68,
    metalness: isAcrylic ? 0.02 : 0.04,
    transparent: isAcrylic,
    opacity: isAcrylic ? 0.62 : 1,
    side: THREE.DoubleSide,
  });
  const group = new THREE.Group();
  group.name = part.id;
  group.userData.partId = part.id;
  const src = spec.pathPoints;
  const pts: [number, number][] = src.map(([x, y]) => [x, y]);
  // Closed bands (the stadium perimeter wrap) need an explicit final segment
  // back to the first point; the 2D path deliberately omits the duplicate.
  if (spec.closed && pts.length > 2) {
    const [fx, fy] = pts[0];
    const [lx, ly] = pts[pts.length - 1];
    if (Math.hypot(lx - fx, ly - fy) > 1e-6) pts.push([fx, fy]);
  }
  const openings = (spec.openings ?? [])
    .map((o) => ({
      s0: Math.max(0, Math.min(o.s0, o.s1)),
      s1: Math.max(o.s0, o.s1),
      y0: Math.max(0, Math.min(o.y0, o.y1)),
      y1: Math.min(h, Math.max(o.y0, o.y1)),
    }))
    .filter((o) => o.s1 - o.s0 > 1e-6 && o.y1 - o.y0 > 1e-6);
  const yBase = spec.plane === 'xz_extrude_y' ? spec.yBottom ?? 0 : (spec.zCenter ?? 0) - h / 2;
  // Closed perimeter wraps are modelled on the OUTER perimeter path. Their
  // material must grow inward by t so the outside face stays flush with the
  // base bottom instead of sticking out by half a thickness.
  let inwardSign = 0;
  if (spec.closed && spec.plane === 'xz_extrude_y') {
    let area = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      area += a[0] * b[1] - b[0] * a[1];
    }
    inwardSign = area >= 0 ? 1 : -1;
  }
  const addChunk = (
    sx: number,
    sz: number,
    ex: number,
    ez: number,
    y0: number,
    y1: number,
    segLen: number
  ) => {
    if (segLen < 1e-4 || y1 - y0 < 1e-4) return;
    const dx = ex - sx;
    const dz = ez - sz;
    let cx = (sx + ex) / 2;
    let cz = (sz + ez) / 2;
    if (inwardSign !== 0) {
      const inv = 1 / Math.max(1e-9, Math.hypot(dx, dz));
      cx += inwardSign * (-dz * inv) * (thickness / 2);
      cz += inwardSign * (dx * inv) * (thickness / 2);
    }
    let mesh: THREE.Mesh;
    if (spec.plane === 'xz_extrude_y') {
      mesh = new THREE.Mesh(new THREE.BoxGeometry(segLen, y1 - y0, thickness), mat);
      mesh.position.set(cx, yBase + (y0 + y1) / 2, cz);
      mesh.rotation.y = -Math.atan2(dz, dx);
    } else {
      mesh = new THREE.Mesh(new THREE.BoxGeometry(segLen, thickness, y1 - y0), mat);
      mesh.position.set(cx, (sz + ez) / 2, yBase + (y0 + y1) / 2);
      mesh.rotation.z = Math.atan2(dz, dx);
    }
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  let runS = 0;
  for (let i = 1; i < pts.length; i++) {
    const [x0, z0] = pts[i - 1];
    const [x1, z1] = pts[i];
    const dx = x1 - x0;
    const dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) continue;
    const segStart = runS;
    const segEnd = runS + len;
    runS = segEnd;
    // Split this segment wherever an opening starts or ends, so holes land on
    // exact s-boundaries instead of rattling between coarse path samples.
    const cuts = [segStart, segEnd];
    for (const o of openings) {
      if (o.s0 > segStart && o.s0 < segEnd) cuts.push(o.s0);
      if (o.s1 > segStart && o.s1 < segEnd) cuts.push(o.s1);
    }
    cuts.sort((a, b) => a - b);
    const uniq: number[] = [];
    for (const c of cuts) if (!uniq.length || c - uniq[uniq.length - 1] > 1e-6) uniq.push(c);
    if (uniq.length < 2) uniq.push(segEnd);
    for (let c = 1; c < uniq.length; c++) {
      const sA = uniq[c - 1];
      const sB = uniq[c];
      if (sB - sA < 1e-4) continue;
      const midS = (sA + sB) / 2;
      const fA = (sA - segStart) / len;
      const fB = (sB - segStart) / len;
      const ax = x0 + dx * fA;
      const az = z0 + dz * fA;
      const bx = x0 + dx * fB;
      const bz = z0 + dz * fB;
      const subLen = sB - sA;
      const blocked = openings
        .filter((o) => midS > o.s0 && midS < o.s1)
        .map((o) => [o.y0, o.y1] as [number, number])
        .sort((a, b) => a[0] - b[0]);
      let cursor = 0;
      for (const [by0, by1] of blocked) {
        if (by0 > cursor + 1e-6) addChunk(ax, az, bx, bz, cursor, by0, subLen);
        cursor = Math.max(cursor, by1);
      }
      if (cursor < h - 1e-6) addChunk(ax, az, bx, bz, cursor, h, subLen);
    }
  }
  return group;
}

export function part2DToMesh(
  part: Part2D,
  thickness: number,
  selected = false
): THREE.Mesh | null {
  const shapes = shapesFromContours(part);
  if (shapes.length === 0) return null;

  const depth = Math.max(part.extrudeDepth ?? thickness, 0.1);
  let pieces: THREE.ExtrudeGeometry[] = [];
  let geometry: THREE.BufferGeometry | null = null;
  try {
    pieces = shapes.map(
      (shape) =>
        new THREE.ExtrudeGeometry(shape, {
          depth,
          bevelEnabled: false,
          steps: 1,
          curveSegments: 24
        })
    );
    geometry = mergeGeometries(pieces);
  } catch {
    geometry = null;
  } finally {
    // mergeGeometries copies the attribute arrays; the per-shape buffers are
    // no longer needed and must be disposed to avoid GPU memory growth.
    for (const piece of pieces) {
      piece.dispose();
    }
  }
  if (!geometry) return null;

  geometry.computeBoundingBox();
  const bb = geometry.boundingBox;
  if (!bb) {
    geometry.dispose();
    return null;
  }
  const cx = (bb.min.x + bb.max.x) / 2;
  const cy = (bb.min.y + bb.max.y) / 2;
  geometry.translate(-cx, -cy, -depth / 2);
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();

  const isDivider = part.id.startsWith('divider-');
  const isLetter = part.id.includes('letter');
  // CollageFrame layers: the openwork Front Face is natural MDF, the raised
  // 3D overlay (word + frame bezels) is a gold accent layer, and the backing
  // silhouette is a deep charcoal so every opening reads as a real shadow
  // relief — never a flat uniform slab. The openwork holes themselves are
  // real geometry, so the viewer never fills a see-through cavity.
  const isCollageBack = part.id === 'cf-back';
  const isCollageOverlay = part.id === 'cf-overlay';
  const isAcrylic = part.material === 'acrylic';
  const isWalnut = part.meta?.surfaceTone === 'walnut' || part.meta?.curvedBand3D?.woodTone === 'walnut';
  const isGoldOverlay = /-decor-acrylic-\d+$/.test(part.id);
  const defaultColor = isGoldOverlay
    ? 0xd4af37
    : isWalnut
      ? 0x4a2f1b
      : isAcrylic
        ? 0x9fd8e8
        : isCollageBack
          ? 0x2e2218
          : isCollageOverlay
            ? 0xe0a95a
            : isDivider
              ? 0xb58957
              : isLetter
                ? 0xe29d52
                : 0xd2a679;
  const isMetal = isGoldOverlay;
  const material = new THREE.MeshStandardMaterial({
    color: selected ? 0xf97316 : defaultColor,
    roughness: isMetal ? 0.24 : isAcrylic ? 0.16 : 0.68,
    metalness: isMetal ? 0.82 : isAcrylic ? 0.02 : 0.04,
    transparent: isAcrylic && !isMetal,
    opacity: isAcrylic && !isMetal ? 0.62 : 1,
    side: THREE.DoubleSide
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.name = part.id;
  mesh.userData.partId = part.id;
  mesh.userData.baseColor = defaultColor;
  mesh.userData.isAcrylic = isAcrylic;
  mesh.userData.isRenderOnly = Boolean(part.renderOnly);
  // Drawer hit-testing: every mesh of one drawer shares its drawerId, so a
  // click on any panel (front, handle, side, bottom) toggles the whole drawer.
  if (part.meta?.drawerId) mesh.userData.drawerId = part.meta.drawerId;
  if (part.meta?.hingeGroupId) mesh.userData.hingeGroupId = part.meta.hingeGroupId;
  if (part.meta?.liftGroupId) mesh.userData.liftGroupId = part.meta.liftGroupId;

  const edgesMaterial = new THREE.LineBasicMaterial({
    color: selected ? 0xffffff : 0x4a3520,
    linewidth: 1
  });
  const edges = new THREE.LineSegments(
    buildPanelOutline(part, depth, cx, cy),
    edgesMaterial
  );
  edges.userData.isPanelEdge = true;
  edges.userData.baseEdgeColor = 0x4a3520;
  mesh.add(edges);

  return mesh;
}

/**
 * Build a continuous swept wall shell from a centreline in world XZ. Used by
 * the Shape2Box living-hinge mode so the flat strip appears WRAPPED around the
 * silhouette as a closed vertical shell instead of a floating flat panel.
 */
function buildShellMesh(spec: {
  path: Point2D[];
  yBottom: number;
  yTop: number;
  thickness: number;
  slits?: { x: number; y0: number; y1: number }[];
  slitWidth?: number;
}): { mesh: THREE.Mesh; radius: number } | null {
  const raw = spec.path.filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (raw.length < 2) return null;
  const closed =
    raw.length > 2 &&
    Math.hypot(raw[0][0] - raw[raw.length - 1][0], raw[0][1] - raw[raw.length - 1][1]) < 1e-6;
  const pts = closed ? raw.slice(0, -1) : raw.slice();
  const n = pts.length;
  if (n < 2) return null;

  const halfT = Math.max(0.05, spec.thickness) / 2;
  const yB = spec.yBottom;
  const yT = spec.yTop;
  if (!(yT > yB)) return null;

  // Per-vertex tangent (central difference) → outward normal in the XZ plane.
  const outer: [number, number][] = [];
  const inner: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    let tx: number;
    let tz: number;
    if (closed) {
      const a = pts[(i - 1 + n) % n];
      const b = pts[(i + 1) % n];
      tx = b[0] - a[0];
      tz = b[1] - a[1];
    } else if (i === 0) {
      tx = pts[1][0] - pts[0][0];
      tz = pts[1][1] - pts[0][1];
    } else if (i === n - 1) {
      tx = pts[n - 1][0] - pts[n - 2][0];
      tz = pts[n - 1][1] - pts[n - 2][1];
    } else {
      tx = pts[i + 1][0] - pts[i - 1][0];
      tz = pts[i + 1][1] - pts[i - 1][1];
    }
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    const nx = tz;
    const nz = -tx;
    outer.push([pts[i][0] + nx * halfT, pts[i][1] + nz * halfT]);
    inner.push([pts[i][0] - nx * halfT, pts[i][1] - nz * halfT]);
  }

  const verts: number[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[]) => {
    verts.push(...a, ...b, ...c);
    verts.push(...a, ...c, ...d);
  };
  const P = (p: [number, number], y: number): [number, number, number] => [p[0], y, p[1]];

  const segCount = closed ? n : n - 1;
  for (let i = 0; i < segCount; i++) {
    const j = (i + 1) % n;
    const oi = P(outer[i], yB);
    const oj = P(outer[j], yB);
    const oiT = P(outer[i], yT);
    const ojT = P(outer[j], yT);
    const ii = P(inner[i], yB);
    const ij = P(inner[j], yB);
    const iiT = P(inner[i], yT);
    const ijT = P(inner[j], yT);
    quad(oi, oj, ojT, oiT); // outer wall
    quad(ij, ii, iiT, ijT); // inner wall
    quad(ii, ij, oj, oi); // bottom cap
    quad(oiT, ojT, ijT, iiT); // top cap
  }
  if (!closed) {
    const o0 = P(outer[0], yB);
    const o0T = P(outer[0], yT);
    const i0 = P(inner[0], yB);
    const i0T = P(inner[0], yT);
    quad(i0, o0, o0T, i0T);
    const oL = P(outer[n - 1], yB);
    const oLT = P(outer[n - 1], yT);
    const iL = P(inner[n - 1], yB);
    const iLT = P(inner[n - 1], yT);
    quad(oL, iL, iLT, oLT);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();

  const material = new THREE.MeshStandardMaterial({
    color: 0xd2a679,
    roughness: 0.68,
    metalness: 0.04,
    side: THREE.DoubleSide
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.baseColor = 0xd2a679;

  // Crisp top/bottom rim outlines for the CAD look.
  const edgeMaterial = new THREE.LineBasicMaterial({ color: 0x4a3520, linewidth: 1 });
  const rimVerts: number[] = [];
  for (let i = 0; i < segCount; i++) {
    const j = (i + 1) % n;
    for (const y of [yB, yT]) {
      rimVerts.push(...P(outer[i], y), ...P(outer[j], y));
    }
  }
  const rim = new THREE.LineSegments(
    new THREE.BufferGeometry().setAttribute(
      'position',
      new THREE.Float32BufferAttribute(rimVerts, 3)
    ),
    edgeMaterial
  );
  rim.userData.baseEdgeColor = 0x4a3520;
  mesh.add(rim);

  const bb = geometry.boundingBox;
  const radius = bb
    ? Math.max(1, Math.abs(bb.min.x), Math.abs(bb.max.x), Math.abs(bb.min.z), Math.abs(bb.max.z))
    : 1;

  // ── Living-hinge kerf slits ──────────────────────────────────────────────
  // Crisp dark slit boxes mapped around the perimeter at the exact arc-length
  // positions, slightly thicker than the shell so they read as real laser cuts
  // on BOTH faces of the wrapped wall.
  if (spec.slits && spec.slits.length > 0) {
    const cum: number[] = [0];
    for (let i = 1; i < n; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const total = closed
      ? cum[n - 1] + Math.hypot(pts[n - 1][0] - pts[0][0], pts[n - 1][1] - pts[0][1])
      : cum[n - 1];
    const frameAt = (s: number): { p: [number, number]; tx: number; tz: number } | null => {
      if (!(total > 0)) return null;
      const x = ((s % total) + total) % total;
      let i = 1;
      while (i < n - 1 && cum[i] < x) i++;
      const a = pts[i - 1];
      const b = pts[i];
      const segLen = cum[i] - cum[i - 1] || 1;
      const f = (x - cum[i - 1]) / segLen;
      return {
        p: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f],
        tx: (b[0] - a[0]) / segLen,
        tz: (b[1] - a[1]) / segLen,
      };
    };
    const hw = Math.max(0.08, (spec.slitWidth ?? 0.35) / 2);
    const dn = halfT + 0.03;
    const slitVerts: number[] = [];
    const boxQuad = (
      c: [number, number, number],
      du: [number, number, number],
      dv: [number, number, number],
      dw: [number, number, number]
    ) => {
      const P2 = (a: number, b: number, d: number): [number, number, number] => [
        c[0] + du[0] * a + dv[0] * b + dw[0] * d,
        c[1] + du[1] * a + dv[1] * b + dw[1] * d,
        c[2] + du[2] * a + dv[2] * b + dw[2] * d,
      ];
      const A = P2(-1, -1, -1), B = P2(1, -1, -1), C = P2(1, 1, -1), D = P2(-1, 1, -1);
      const A2 = P2(-1, -1, 1), B2 = P2(1, -1, 1), C2 = P2(1, 1, 1), D2 = P2(-1, 1, 1);
      const quads = [
        [A, B, C, D], [A2, D2, C2, B2], [A, D, D2, A2], [B, B2, C2, C], [C, C2, D2, D], [A, A2, B2, B],
      ];
      for (const q of quads) {
        slitVerts.push(...q[0], ...q[1], ...q[2]);
        slitVerts.push(...q[0], ...q[2], ...q[3]);
      }
    };
    for (const slit of spec.slits) {
      const frame = frameAt(slit.x);
      if (!frame) continue;
      const nx = frame.tz;
      const nz = -frame.tx;
      const ym = (slit.y0 + slit.y1) / 2;
      const h = Math.max(0.2, (slit.y1 - slit.y0) / 2);
      boxQuad(
        [frame.p[0], ym, frame.p[1]],
        [frame.tx * hw, 0, frame.tz * hw],
        [0, h, 0],
        [nx * dn, 0, nz * dn]
      );
    }
    const slitGeometry = new THREE.BufferGeometry();
    slitGeometry.setAttribute('position', new THREE.Float32BufferAttribute(slitVerts, 3));
    slitGeometry.computeVertexNormals();
    const slitMaterial = new THREE.MeshStandardMaterial({
      color: 0x1c140c,
      roughness: 0.95,
      metalness: 0.0,
      side: THREE.DoubleSide
    });
    const slitMesh = new THREE.Mesh(slitGeometry, slitMaterial);
    slitMesh.castShadow = false;
    slitMesh.userData.baseColor = 0x1c140c;
    mesh.add(slitMesh);
  }

  return { mesh, radius };
}

/** Exact centre-based face transforms from the Task 2 assembly contract. */
const BOX_FACE_TRANSFORMS: Record<
  string,
  { position: [number, number, number]; rotation: [number, number, number]; normal: [number, number, number] }
> = {
  'panel-bottom': { position: [0, 0, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, -1, 0] },
  'panel-top': { position: [0, 0, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, 1, 0] },
  'panel-front': { position: [0, 0, 0], rotation: [0, 0, 0], normal: [0, 0, 1] },
  'panel-back': { position: [0, 0, 0], rotation: [0, Math.PI, 0], normal: [0, 0, -1] },
  'panel-right': { position: [0, 0, 0], rotation: [0, Math.PI / 2, 0], normal: [1, 0, 0] },
  'panel-left': { position: [0, 0, 0], rotation: [0, -Math.PI / 2, 0], normal: [-1, 0, 0] }
};

function faceTransform(id: string, W: number, D: number, H: number, t: number) {
  const base = BOX_FACE_TRANSFORMS[id];
  if (!base) return null;
  switch (id) {
    case 'panel-bottom':
      return { ...base, position: [0, -(H - t) / 2, 0] as [number, number, number] };
    case 'panel-top':
      return { ...base, position: [0, (H - t) / 2, 0] as [number, number, number] };
    case 'panel-front':
      return { ...base, position: [0, 0, (D - t) / 2] as [number, number, number] };
    case 'panel-back':
      return { ...base, position: [0, 0, -(D - t) / 2] as [number, number, number] };
    case 'panel-right':
      return { ...base, position: [(W - t) / 2, 0, 0] as [number, number, number] };
    case 'panel-left':
      return { ...base, position: [-(W - t) / 2, 0, 0] as [number, number, number] };
    default:
      return base;
  }
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Raw engine SVG → flat extruded sheet (official SVGLoader)                 */
/* ────────────────────────────────────────────────────────────────────────── */

interface ContourRecord {
  points: THREE.Vector2[];
  area: number;
  depth: number;
}

function signedArea(points: THREE.Vector2[]): number {
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const j = (i + 1) % points.length;
    area += points[i].x * points[j].y - points[j].x * points[i].y;
  }
  return area / 2;
}

function pointInPolygon(x: number, y: number, poly: THREE.Vector2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Remove duplicate / closing points so THREE.Shape closes the loop itself. */
function cleanPoints(input: THREE.Vector2[]): THREE.Vector2[] {
  const out: THREE.Vector2[] = [];
  for (const p of input) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const last = out[out.length - 1];
    if (!last || Math.hypot(last.x - p.x, last.y - p.y) > 1e-6) out.push(p);
  }
  if (out.length > 2) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first.x - last.x, first.y - last.y) <= 1e-6) out.pop();
  }
  return out;
}

function isScoreStroke(stroke: string): boolean {
  const s = stroke.toLowerCase().replace(/\s+/g, '');
  return (
    s.includes('0,255,0') ||
    s.includes('0,255,255') ||
    s === '#00ff00' ||
    s === '#0f0' ||
    s === '#00ffff' ||
    s === '#0ff'
  );
}

function isAnnotationStroke(stroke: string): boolean {
  const s = stroke.toLowerCase().replace(/\s+/g, '');
  return s.includes('255,0,0') || s === '#ff0000' || s === '#f00';
}

interface BuiltRawSheet {
  group: THREE.Group;
  width: number;
  height: number;
  partCount: number;
}

function buildRawSheet(rawSvg: string, thickness: number): BuiltRawSheet | null {
  let data: ReturnType<SVGLoader['parse']>;
  try {
    data = new SVGLoader().parse(rawSvg);
  } catch {
    return null;
  }

  const contours: ContourRecord[] = [];
  const openLines: THREE.Vector2[][] = [];

  for (const path of data.paths) {
    const style = (path.userData?.style ?? {}) as Record<string, unknown>;
    const stroke = String(style.stroke ?? '');

    if (isScoreStroke(stroke) || isAnnotationStroke(stroke)) {
      for (const sub of path.subPaths) {
        const pts = cleanPoints(sub.getPoints(24));
        if (pts.length >= 2) openLines.push(pts);
      }
      continue;
    }

    let shapes: THREE.Shape[] = [];
    try {
      shapes = SVGLoader.createShapes(path);
    } catch {
      shapes = [];
    }

    for (const shape of shapes) {
      let extracted: { shape: THREE.Vector2[]; holes: THREE.Vector2[][] };
      try {
        extracted = shape.extractPoints(24);
      } catch {
        continue;
      }
      const outer = cleanPoints(extracted.shape);
      if (outer.length < 3) continue;
      const area = Math.abs(signedArea(outer));
      if (area < 1e-3) continue;
      contours.push({ points: outer, area, depth: 0 });

      for (const hole of extracted.holes) {
        const hp = cleanPoints(hole);
        if (hp.length < 3) continue;
        const hArea = Math.abs(signedArea(hp));
        if (hArea < 1e-3) continue;
        contours.push({ points: hp, area: hArea, depth: 0 });
      }
    }

    for (const sub of path.subPaths) {
      if (sub.autoClose) continue;
      const pts = cleanPoints(sub.getPoints(24));
      if (pts.length >= 2) openLines.push(pts);
    }
  }

  if (contours.length === 0) return null;

  for (let i = 0; i < contours.length; i++) {
    let depth = 0;
    const probe = contours[i].points[0];
    for (let j = 0; j < contours.length; j++) {
      if (i === j) continue;
      if (contours[j].area <= contours[i].area) continue;
      if (pointInPolygon(probe.x, probe.y, contours[j].points)) depth++;
    }
    contours[i].depth = depth;
  }

  const outerContours = contours.filter((c) => c.depth % 2 === 0);
  const holeContours = contours.filter((c) => c.depth % 2 === 1);

  const outerShapes = new Map<ContourRecord, THREE.Shape>();
  for (const outer of outerContours) {
    const pts = outer.points.slice();
    if (signedArea(pts) < 0) pts.reverse();
    outerShapes.set(outer, new THREE.Shape(pts));
  }

  for (const hole of holeContours) {
    let parent: ContourRecord | null = null;
    for (const outer of outerContours) {
      if (outer.area <= hole.area) continue;
      if (!pointInPolygon(hole.points[0].x, hole.points[0].y, outer.points)) continue;
      if (!parent || outer.area < parent.area) parent = outer;
    }
    if (!parent) continue;
    const pts = hole.points.slice();
    if (signedArea(pts) > 0) pts.reverse();
    const shape = outerShapes.get(parent);
    if (shape) shape.holes.push(new THREE.Path(pts));
  }

  const root = new THREE.Group();
  root.name = 'raw-engine-sheet';
  root.scale.y = -1;
  root.rotation.x = -Math.PI / 2;

  const woodMaterial = new THREE.MeshStandardMaterial({
    color: 0xd2a679,
    roughness: 0.68,
    metalness: 0.04,
    side: THREE.DoubleSide
  });
  const edgeMaterial = new THREE.LineBasicMaterial({ color: 0x4a3520 });
  const cutLineMaterial = new THREE.LineBasicMaterial({ color: 0x241407 });

  outerShapes.forEach((shape) => {
    if (shape.getPoints(8).length < 3) return;
    let geometry: THREE.ExtrudeGeometry;
    try {
      geometry = new THREE.ExtrudeGeometry(shape, {
        depth: Math.max(thickness, 0.2),
        bevelEnabled: false,
        steps: 1
      });
    } catch {
      return;
    }
    const mesh = new THREE.Mesh(geometry, woodMaterial);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 15), edgeMaterial));
    root.add(mesh);
  });

  for (const line of openLines) {
    if (line.length < 2) continue;
    const verts: THREE.Vector3[] = [];
    for (let i = 0; i < line.length - 1; i++) {
      verts.push(new THREE.Vector3(line[i].x, line[i].y, thickness + 0.12));
      verts.push(new THREE.Vector3(line[i + 1].x, line[i + 1].y, thickness + 0.12));
    }
    if (verts.length === 0) continue;
    const geom = new THREE.BufferGeometry().setFromPoints(verts);
    root.add(new THREE.LineSegments(geom, cutLineMaterial));
  }

  root.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(root);
  const center = bounds.getCenter(new THREE.Vector3());
  root.position.x -= center.x;
  root.position.z -= center.z;
  root.position.y -= bounds.min.y;

  const width = bounds.max.x - bounds.min.x;
  const height = bounds.max.z - bounds.min.z;
  const sheet = getSvgSizeMm(rawSvg);

  return {
    group: root,
    width: Number.isFinite(width) && width > 0 ? width : sheet.width,
    height: Number.isFinite(height) && height > 0 ? height : sheet.height,
    partCount: countSvgParts(rawSvg)
  };
}

function disposeObject(obj: THREE.Object3D) {
  obj.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(material)) material.forEach((m) => m.dispose());
    else if (material) material.dispose();
  });
}

/**
 * Recolour an already-built part for selection without rebuilding geometry.
 * Traverses hinge pivot groups as well as plain meshes.
 */
function applySelection(root: THREE.Object3D, selected: boolean) {
  root.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.isMesh && mesh.material) {
      const material = mesh.material as THREE.MeshStandardMaterial;
      if (material.color) {
        const base = typeof mesh.userData.baseColor === 'number' ? mesh.userData.baseColor : 0xd2a679;
        material.color.setHex(selected ? 0xf97316 : base);
      }
      return;
    }
    const line = child as THREE.LineSegments;
    if (line.isLineSegments && line.material) {
      const material = line.material as THREE.LineBasicMaterial;
      if (material.color) {
        const base = typeof line.userData.baseEdgeColor === 'number' ? line.userData.baseEdgeColor : 0x4a3520;
        material.color.setHex(selected ? 0xffffff : base);
      }
    }
  });
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Viewer component                                                          */
/* ────────────────────────────────────────────────────────────────────────── */

interface PlacedPart {
  group: THREE.Object3D;
  initialPos: THREE.Vector3;
  normal: THREE.Vector3;
  lidPivot?: THREE.Group;
  /** Hinge opening angle in radians (defaults to 90°). */
  openAngle?: number;
  hingeAxis?: 'x' | 'y' | 'z';
  /** Set for a swept hinge shell: explode by radial scaling about the origin. */
  shellRadius?: number;
  /** Set for a sliding mechanism (drawer): world-space travel direction × distance. */
  slide?: THREE.Vector3;
  /** Optional radial explosion for a curved band (`explodeMode` metadata). */
  explodeMode?: 'normal' | 'radial_xz' | 'radial_xy';
  explodeOrigin?: [number, number];
  /** Optional per-part explosion direction from the generator (3-D preview only). */
  explodeVector?: THREE.Vector3;
  /** Interactive drawer id (groups every panel mesh of one drawer). */
  drawerId?: string;
  /** Full 100 % travel vector for meta-driven click-to-open drawers. */
  drawerTravel?: THREE.Vector3;
  /** Rotational hinge mechanism id (lid / door). */
  hingeGroupId?: string;
  /** Vertical lift mechanism id (rigid lift-off roof). */
  liftGroupId?: string;
  /** Continuous turntable / spinner group id (rotates about +Y). */
  spinGroupId?: string;
  /**
   * Seated local orientation of a PLAIN part (assembly space). Restored every
   * frame before the preview rotation is premultiplied, so the pose pass is
   * idempotent. Absent for pivot/spin groups — those own their orientation.
   */
  baseQuat?: THREE.Quaternion;
}

export const Viewer3D: React.FC<Viewer3DProps> = ({
  parts,
  materialThickness,
  boxDimensions,
  separation = 0,
  lidOpening = 0,
  drawerPreview = 0,
  selectedPartId = null,
  onSelectPart,
  onPartClick,
  showLid = true,
  rawSvg = null,
  showJoinery = false,
  showJointGuides = false,
  onToggleJoinery,
  interactiveDrawers = true,
  showcaseOpening = 0,
  paperRoll = null,
  partMoves = null,
  showLedPreview = false,
  finishScheme = 'natural_walnut'
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const rawGroupRef = useRef<THREE.Group | null>(null);
  const rawBedRef = useRef<THREE.Mesh | null>(null);
  const gridRef = useRef<THREE.GridHelper | null>(null);
  const meshesMapRef = useRef<Map<string, PlacedPart>>(new Map());
  const lidFrameRef = useRef<{ position: THREE.Vector3; target: THREE.Vector3 } | null>(null);
  /** Scene-level group holding the dashed mating guides of the inspector. */
  const jointOverlayRef = useRef<THREE.Group | null>(null);
  /** Male-tab → female-slot pairs whose guides must follow the render state. */
  const jointGuidesRef = useRef<JointSeamGuide[]>([]);

  /** Root group of the native assembly: carries the grounding offset. */
  const assemblyRootRef = useRef<THREE.Group | null>(null);
  /** Grounding result for the last built model (grid size / camera centre). */
  const groundingRef = useRef<GroundingPlacement | null>(null);
  /** Grounded model centre (x = z = 0, y = height / 2). */
  const modelCenterRef = useRef(new THREE.Vector3(0, 0, 0));
  /** Live slider values read by the render loop (never stale). */
  const viewStateRef = useRef({ separation, lidOpening, drawerPreview });
  /**
   * PREVIEW-ONLY pose targets keyed by part id (calendar rings / captive
   * sliders). Synced from props and read every frame — never part of `parts`.
   */
  const partMovesRef = useRef<Record<string, PartPreviewMove> | null>(partMoves);
  /**
   * Smoothed per-part offsets (assembly mm), ONE Vector3 per moved part. The
   * authoritative pass lerps these toward the requested translation each frame
   * and snaps back to zero when a move is withdrawn.
   */
  const partMoveOffsetsRef = useRef<Map<string, THREE.Vector3>>(new Map());
  /** Frame delta time (s) captured by the rAF loop for the pose damper. */
  const frameDtRef = useRef(1 / 60);
  /** Latest `onPartClick` handler (the scene effect binds its listeners once). */
  const onPartClickRef = useRef<typeof onPartClick>(onPartClick);
  onPartClickRef.current = onPartClick;
  /** Per-drawer animated open amount 0..1 (independent of the global slider). */
  const drawerStateRef = useRef<Map<string, { value: number; target: number }>>(new Map());
  /** Rotational hinge groups: pivot group + animation state. */
  const hingeGroupsRef = useRef<
    Map<
      string,
      {
        pivot: THREE.Group;
        axis: THREE.Vector3;
        maxAngle: number;
        direction: 1 | -1;
        value: number;
        target: number;
      }
    >
  >(new Map());
  /** Vertical lift groups (rigid lift-off lids). */
  const liftGroupsRef = useRef<
    Map<string, { pivot: THREE.Group; distance: number; value: number; target: number }>
  >(new Map());
  /** Continuous spinner groups (turntable / rotating lantern). */
  const spinGroupsRef = useRef<
    Map<string, { pivot: THREE.Group; rpm: number; axis: THREE.Vector3 }>
  >(new Map());
  /** Accumulated animation time for continuous spinners. */
  const spinTimeRef = useRef(0);
  /** Last hovered mechanism (`drawer:<id>` / `hinge:<id>`). */
  const hoveredDrawerRef = useRef<string | null>(null);
  /** Pointer gesture record used for the click-vs-orbit guard. */
  const pointerRef = useRef<{ x: number; y: number; down: boolean } | null>(null);
  /** Set by the component on every render; called from the rAF loop. */
  const applyTransformsRef = useRef<() => void>(() => {});
  /** Latest master showcase value (read when rebuilding a model). */
  const showcaseRef = useRef(showcaseOpening);
  const raycasterRef = useRef(new THREE.Raycaster());

  const [activeCameraView, setActiveCameraView] = useState<'iso' | 'top' | 'front'>('iso');
  const [hoveredDrawer, setHoveredDrawer] = useState<string | null>(null);

  /** Every drawer this model exposes (front/side/bottom/handle all count). */
  const drawerIds = useMemo(() => {
    const ids = new Set<string>();
    for (const part of parts) {
      if (part.meta?.drawerId) ids.add(part.meta.drawerId);
    }
    return ids;
  }, [parts]);
  const hingeGroupIds = useMemo(() => {
    const ids = new Set<string>();
    for (const part of parts) {
      if (part.meta?.hingeGroupId) ids.add(part.meta.hingeGroupId);
    }
    return ids;
  }, [parts]);
  const hasInteractiveDrawers =
    interactiveDrawers && !rawSvg && (drawerIds.size > 0 || hingeGroupIds.size > 0);
  showcaseRef.current = showcaseOpening;

  // Initialize Three.js Scene
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const width = container.clientWidth;
    const height = container.clientHeight;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0f131a);
    sceneRef.current = scene;

    const camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 5000);
    const maxDim = Math.max(boxDimensions.width, boxDimensions.depth, boxDimensions.height, 160);
    camera.position.set(maxDim * 1.5, maxDim * 1.2, maxDim * 1.8);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    rendererRef.current = renderer;
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.05;
    controls.target.set(0, 0, 0);
    controls.update();
    controlsRef.current = controls;

    const ambientLight = new THREE.AmbientLight(0xffffff, 1.2);
    scene.add(ambientLight);

    const hemiLight = new THREE.HemisphereLight(0xffeedd, 0x080820, 1.0);
    scene.add(hemiLight);

    const dirLight1 = new THREE.DirectionalLight(0xffffff, 1.8);
    dirLight1.position.set(maxDim * 2, maxDim * 3, maxDim * 2);
    dirLight1.castShadow = true;
    dirLight1.shadow.mapSize.width = 2048;
    dirLight1.shadow.mapSize.height = 2048;
    scene.add(dirLight1);

    const dirLight2 = new THREE.DirectionalLight(0xaaccff, 0.8);
    dirLight2.position.set(-maxDim * 2, maxDim * 1.5, -maxDim * 2);
    scene.add(dirLight2);

    const grid = new THREE.GridHelper(maxDim * 3, 30, 0x334155, 0x1e293b);
    // Closed product rests at y = 0; the grid sits 0.05 mm below it to kill
    // Z-fighting between the bottom wood face and the grid lines.
    grid.position.y = -0.05;
    gridRef.current = grid;
    scene.add(grid);

    // Every native part lives under this root group, which carries the exact
    // ground offset (min.y = 0, centre.x = centre.z = 0).
    const assemblyRoot = new THREE.Group();
    assemblyRoot.name = 'native-assembly-root';
    scene.add(assemblyRoot);
    assemblyRootRef.current = assemblyRoot;

    /* ── Interactive drawer picking ─────────────────────────────────────── */
    const canvas = renderer.domElement;
    const raycaster = raycasterRef.current;

    /** Raycast the native assembly at a client position (shared picking core). */
    const castAt = (clientX: number, clientY: number): THREE.Intersection[] => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return [];
      const ndc = new THREE.Vector2(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1
      );
      raycaster.setFromCamera(ndc, camera);
      return raycaster.intersectObjects(assemblyRoot.children, true);
    };

    const pickDrawer = (clientX: number, clientY: number): string | null => {
      for (const hit of castAt(clientX, clientY)) {
        let obj: THREE.Object3D | null = hit.object;
        while (obj) {
          const hingeId = obj.userData?.hingeGroupId;
          if (typeof hingeId === 'string' && hingeId.length > 0) return `hinge:${hingeId}`;
          const liftId = obj.userData?.liftGroupId;
          if (typeof liftId === 'string' && liftId.length > 0) return `lift:${liftId}`;
          const drawerId = obj.userData?.drawerId;
          if (typeof drawerId === 'string' && drawerId.length > 0) return `drawer:${drawerId}`;
          obj = obj.parent;
        }
      }
      return null;
    };

    /**
     * Resolve the `Part2D.id` under the pointer. Every native part mesh (and
     * curved-ribbon group) is tagged with `userData.partId` at build time, so
     * this works for plain parts, hinge/spin group children and shells alike.
     */
    const pickPart = (clientX: number, clientY: number): string | null => {
      for (const hit of castAt(clientX, clientY)) {
        let obj: THREE.Object3D | null = hit.object;
        while (obj) {
          const partId = obj.userData?.partId;
          if (typeof partId === 'string' && partId.length > 0) return partId;
          obj = obj.parent;
        }
      }
      return null;
    };

    const applyHover = (id: string | null) => {
      if (hoveredDrawerRef.current === id) {
        canvas.style.cursor = id ? 'pointer' : '';
        return;
      }
      hoveredDrawerRef.current = id;
      setHoveredDrawer(id);
      canvas.style.cursor = id ? 'pointer' : '';
      meshesMapRef.current.forEach((entry) => {
        const active = Boolean(
          id &&
            ((id.startsWith('drawer:') && entry.drawerId === id.slice(7)) ||
              (id.startsWith('hinge:') && entry.hingeGroupId === id.slice(6)) ||
              (id.startsWith('lift:') && entry.liftGroupId === id.slice(5)))
        );
        entry.group.traverse((child) => {
          const mesh = child as THREE.Mesh;
          if (!mesh.isMesh) return;
          const mat = mesh.material as THREE.MeshStandardMaterial | undefined;
          if (mat && mat.emissive) {
            mat.emissive.setHex(active ? 0x6b3400 : 0x000000);
            mat.emissiveIntensity = active ? 0.9 : 1;
          }
        });
      });
    };

    const onPointerDown = (event: PointerEvent) => {
      pointerRef.current = { x: event.clientX, y: event.clientY, down: true };
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!interactiveDrawers) return;
      // Never churn hover while the user is orbiting/panning the camera.
      if (pointerRef.current?.down) return;
      applyHover(pickDrawer(event.clientX, event.clientY));
    };
    const onPointerUp = (event: PointerEvent) => {
      const start = pointerRef.current;
      pointerRef.current = null;
      if (!start) return;
      // CLICK vs ORBIT-DRAG GUARD: a drag of ≥ 5 px never toggles a drawer and
      // never fires a part click.
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 5) return;
      // Mechanism clicks (drawers / hinged lids & doors) keep priority.
      if (interactiveDrawers) {
        const id = pickDrawer(event.clientX, event.clientY);
        if (id) {
          if (id.startsWith('drawer:')) {
            const drawerId = id.slice(7);
            const state = drawerStateRef.current.get(drawerId) ?? { value: 0, target: 0 };
            state.target = state.target > 0.5 ? 0 : 1;
            drawerStateRef.current.set(drawerId, state);
          } else if (id.startsWith('lift:')) {
            const group = liftGroupsRef.current.get(id.slice(5));
            if (group) group.target = group.target > 0.5 ? 0 : 1;
          } else {
            const group = hingeGroupsRef.current.get(id.slice(6));
            if (group) group.target = group.target > 0.5 ? 0 : 1;
          }
          applyHover(id);
          return;
        }
      }
      // Plain part click → panel-level handler (preview pose authoring).
      const handler = onPartClickRef.current;
      if (handler) {
        const partId = pickPart(event.clientX, event.clientY);
        if (partId) handler(partId);
      }
    };
    const onPointerLeave = () => applyHover(null);

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerleave', onPointerLeave);
    window.addEventListener('pointerup', onPointerUp);

    const clock = new THREE.Clock();
    /** Damped lerp per drawer / hinge (~300–400 ms settle, ease-out feel). */
    const stepMechanismAnimation = (dt: number) => {
      const k = 1 - Math.exp(-Math.min(dt, 0.05) / 0.085);
      const step = (state: { value: number; target: number }) => {
        const diff = state.target - state.value;
        if (Math.abs(diff) < 1e-4) {
          state.value = state.target;
          return;
        }
        state.value += diff * k;
        if (Math.abs(state.target - state.value) < 5e-4) state.value = state.target;
      };
      drawerStateRef.current.forEach(step);
      hingeGroupsRef.current.forEach((group) => step(group));
    };

    let animId: number;
    const animate = () => {
      animId = requestAnimationFrame(animate);
      const dt = clock.getDelta();
      // The authoritative transform pass reads this for the preview pose damper.
      frameDtRef.current = dt;
      stepMechanismAnimation(dt);
      // Continuous turntable rotation (~6 RPM by default).
      spinTimeRef.current += dt;
      const spinSeconds = spinTimeRef.current;
      spinGroupsRef.current.forEach((group) => {
        const angle = (group.rpm / 60) * Math.PI * 2 * spinSeconds;
        group.pivot.quaternion.setFromAxisAngle(group.axis, angle);
      });
      applyTransformsRef.current();
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    const handleResize = () => {
      if (!container || !renderer || !camera) return;
      const w = container.clientWidth;
      const h = container.clientHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };

    window.addEventListener('resize', handleResize);

    return () => {
      cancelAnimationFrame(animId);
      window.removeEventListener('resize', handleResize);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      window.removeEventListener('pointerup', onPointerUp);
      renderer.dispose();
      if (container.contains(renderer.domElement)) {
        container.removeChild(renderer.domElement);
      }
    };
    // Scene is created once; parts are rebuilt in the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Refresh the inspector's dashed mating guides from the LIVE world matrices,
   * so they follow the exploded view and the lid hinge. Only visible while the
   * inspector is ON and the assembly is actually exploded (`separation > 0`).
   */
  const syncJointGuides = useCallback(
    (sep: number) => {
      const guides = jointGuidesRef.current;
      if (guides.length === 0) return;
      const visible = sep > 0.001 && showJoinery && showJointGuides;
      if (!visible) {
        for (const guide of guides) guide.line.visible = false;
        return;
      }
      sceneRef.current?.updateMatrixWorld(true);
      for (const guide of guides) {
        // `partLocalToWorld` is the documented viewer convention and is used
        // when a part has no placed group (e.g. a hidden lid).
        const maleWorld = guide.maleGroup
          ? guide.maleGroup.localToWorld(guide.maleLocal.clone())
          : new THREE.Vector3(...partLocalToWorld(guide.malePart, guide.maleCentre));
        const femaleWorld = guide.femaleGroup
          ? guide.femaleGroup.localToWorld(guide.femaleLocal.clone())
          : new THREE.Vector3(...partLocalToWorld(guide.femalePart, guide.femaleCentre));
        const position = guide.line.geometry.getAttribute(
          'position'
        ) as THREE.BufferAttribute;
        position.setXYZ(0, maleWorld.x, maleWorld.y, maleWorld.z);
        position.setXYZ(1, femaleWorld.x, femaleWorld.y, femaleWorld.z);
        position.needsUpdate = true;
        guide.line.geometry.computeBoundingSphere();
        guide.line.computeLineDistances();
        guide.line.visible = true;
      }
    },
    [showJoinery, showJointGuides]
  );

  // Rebuild meshes for the current design.
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;

    meshesMapRef.current.forEach(({ group }) => {
      group.removeFromParent();
      disposeObject(group);
    });
    meshesMapRef.current.clear();
    // Drop the previous model's smoothed preview pose offsets too.
    partMoveOffsetsRef.current.clear();
    // Drop the previous model's rotational hinge pivots.
    hingeGroupsRef.current.forEach((group) => group.pivot.removeFromParent());
    hingeGroupsRef.current.clear();
    // Drop the previous model's lift pivots.
    liftGroupsRef.current.forEach((group) => group.pivot.removeFromParent());
    liftGroupsRef.current.clear();
    // Drop the previous model's continuous spinner pivots.
    spinGroupsRef.current.forEach((group) => group.pivot.removeFromParent());
    spinGroupsRef.current.clear();
    spinTimeRef.current = 0;
    // Drop the previous model's preview-only LED light (it lives directly on
    // the assembly root, not in the mesh map, so it needs its own cleanup).
    const rootForCleanup = assemblyRootRef.current;
    if (rootForCleanup) {
      for (const child of [...rootForCleanup.children]) {
        if (child.userData?.isLedLight) child.removeFromParent();
      }
    }

    if (rawGroupRef.current) {
      scene.remove(rawGroupRef.current);
      disposeObject(rawGroupRef.current);
      rawGroupRef.current = null;
    }
    if (rawBedRef.current) {
      scene.remove(rawBedRef.current);
      rawBedRef.current.geometry.dispose();
      (rawBedRef.current.material as THREE.Material).dispose();
      rawBedRef.current = null;
    }

    // Drop the previous joinery inspector guides (scene-level overlay). Seam
    // lines attached to part meshes are disposed with those meshes above.
    if (jointOverlayRef.current) {
      scene.remove(jointOverlayRef.current);
      disposeObject(jointOverlayRef.current);
      jointOverlayRef.current = null;
    }
    jointGuidesRef.current = [];

    // Python-engine source of truth: exact raw SVG → flat wood sheet.
    if (rawSvg) {
      const built = buildRawSheet(rawSvg, materialThickness);
      if (!built) return;

      const bedGeom = new THREE.BoxGeometry(built.width + 80, 2, built.height + 80);
      const bedMat = new THREE.MeshStandardMaterial({
        color: 0x4a3523,
        roughness: 0.95,
        metalness: 0.02
      });
      const bed = new THREE.Mesh(bedGeom, bedMat);
      bed.position.y = -1;
      bed.receiveShadow = true;
      scene.add(bed);
      rawBedRef.current = bed;

      scene.add(built.group);
      rawGroupRef.current = built.group;

      // Adaptive grid under the flat sheet (bed top is y = 0).
      const plan = gridPlan(Math.max(built.width, built.height));
      if (gridRef.current) {
        scene.remove(gridRef.current);
        gridRef.current.geometry.dispose();
        (gridRef.current.material as THREE.Material).dispose();
      }
      const grid = new THREE.GridHelper(plan.size, plan.divisions, 0x334155, 0x1e293b);
      grid.position.y = -2.1;
      scene.add(grid);
      gridRef.current = grid;
      modelCenterRef.current.set(0, 0, 0);
      return;
    }

    const assemblyRoot = assemblyRootRef.current;
    if (!assemblyRoot) return;
    const { width: W, depth: D, height: H } = boxDimensions;
    const t = materialThickness;

    parts.forEach((part) => {
      if (part.id === 'panel-top' && !showLid) return;

      const isSelected = part.id === selectedPartId;

      // Shape2Box living-hinge strip: render the wrapped shell, not the flat
      // piece. The flat strip still exists in `parts` for the 2D cut layout.
      const shellSpec = part.assemblyTransform?.shell;
      if (shellSpec) {
        const built = buildShellMesh(shellSpec);
        if (built) {
          if (isSelected) applySelection(built.mesh, true);
          assemblyRoot.add(built.mesh);
          meshesMapRef.current.set(part.id, {
            group: built.mesh,
            initialPos: new THREE.Vector3(0, 0, 0),
            normal: new THREE.Vector3(0, 0, 0),
            shellRadius: built.radius
          });
          return;
        }
      }

      // Living-hinge flex wraps render as smooth 3D ribbons that follow their
      // real bend path; everything else renders from its flat cut geometry.
      const builtMesh = buildCurvedRibbon(part, t, isSelected) ?? part2DToMesh(part, t, isSelected);
      if (!builtMesh) return;
      const mesh: THREE.Object3D = builtMesh;

      // ── VISUAL-ONLY warm LED diffuser panes (wooden house lamp) ───────────
      // Every real window / photo hole in a `ledGlow` part gets a faint amber
      // plane. These planes are generated on the fly and NEVER exported.
      if (showLedPreview && part.meta?.ledGlow) {
        const b = part.bounds;
        const cx = (b.minX + b.maxX) / 2;
        const cy = (b.minY + b.maxY) / 2;
        const paneMat = new THREE.MeshBasicMaterial({
          color: 0xffae42,
          transparent: true,
          opacity: 0.24,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        });
        const ledGroup = new THREE.Group();
        ledGroup.name = `${part.id}-led-panes`;
        for (const contour of part.contours) {
          if (contour.layer === 'engrave' || !contour.isHole || contour.points.length < 3) continue;
          const shape = new THREE.Shape(
            contour.points.map(([x, y]) => new THREE.Vector2(x - cx, y - cy))
          );
          const pane = new THREE.Mesh(new THREE.ShapeGeometry(shape), paneMat);
          pane.userData.isLedPane = true;
          pane.renderOrder = 3;
          ledGroup.add(pane);
        }
        if (ledGroup.children.length > 0) mesh.add(ledGroup);
      }
      // The preview-only photo pane glows warm instead of staying plain glass.
      if (showLedPreview && part.renderOnly && part.meta?.ledGlow) {
        mesh.traverse((obj) => {
          if (!(obj instanceof THREE.Mesh)) return;
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (m instanceof THREE.MeshStandardMaterial) {
              m.color.setHex(0xffd7a8);
              m.emissive = new THREE.Color(0xffae42);
              m.emissiveIntensity = 1.1;
              m.opacity = 0.55;
            }
          }
        });
      }

      const exact = faceTransform(part.id, W, D, H, t);
      const position: [number, number, number] =
        exact?.position ?? part.assemblyTransform?.position ?? [0, 0, 0];
      const rotation: [number, number, number] =
        exact?.rotation ?? part.assemblyTransform?.rotation ?? [0, 0, 0];
      const normalArray: [number, number, number] =
        exact?.normal ??
        (part.assemblyTransform?.normal as [number, number, number] | undefined) ??
        [0, 1, 0];
      const normal = new THREE.Vector3(...normalArray);
      const initialPos = new THREE.Vector3(...position);

      // Any lid may declare exact hinge kinematics. The standard six-panel
      // box's `panel-top` gets the same treatment implicitly (back-top edge).
      const kinematics = part.assemblyTransform?.kinematics;
      let hingeOrigin: [number, number, number] | null = null;
      let openAngle = Math.PI / 2;
      let hingeAxis: 'x' | 'y' | 'z' = 'x';
      let slide: THREE.Vector3 | undefined;
      if (kinematics && kinematics.type === 'slide') {
        const axis = kinematics.axis ?? [0, 0, 1];
        slide = new THREE.Vector3(axis[0], axis[1], axis[2]).multiplyScalar(
          kinematics.distance ?? 0
        );
      } else if (kinematics && kinematics.type === 'hinge') {
        hingeOrigin = kinematics.origin as [number, number, number];
        openAngle = kinematics.openAngle ?? Math.PI / 2;
        const axis = kinematics.axis ?? [1, 0, 0];
        const ax = Math.abs(axis[0]);
        const ay = Math.abs(axis[1]);
        const az = Math.abs(axis[2]);
        hingeAxis = ax >= ay && ax >= az ? 'x' : ay >= az ? 'y' : 'z';
      } else if (part.id === 'panel-top') {
        hingeOrigin = [0, H / 2, -D / 2];
      }

      // Interactive drawer metadata (click-to-open / per-drawer animation).
      const drawerId = part.meta?.drawerId;
      const metaDir = part.meta?.slideDirection;
      const metaDistance = part.meta?.maxSlideDistance;
      const drawerTravel =
        drawerId && metaDir && metaDistance && metaDistance > 0
          ? new THREE.Vector3(metaDir[0], metaDir[1], metaDir[2]).multiplyScalar(metaDistance)
          : undefined;

      // Vertical lift group (rigid lift-off roof): the whole lid is parented to
      // one pivot group that translates straight up by `liftDistanceMm`.
      const metaLiftId = part.meta?.liftGroupId;
      if (metaLiftId && !part.meta?.hingeGroupId) {
        let liftGroup = liftGroupsRef.current.get(metaLiftId);
        if (!liftGroup) {
          const pivot = new THREE.Group();
          pivot.name = `${metaLiftId}-lift`;
          assemblyRoot.add(pivot);
          const show = THREE.MathUtils.clamp(showcaseRef.current, 0, 1);
          const seed = THREE.MathUtils.clamp((show - 0.15) / 0.85, 0, 1);
          liftGroup = {
            pivot,
            distance: Math.max(0, part.meta?.liftDistanceMm ?? 80),
            value: seed,
            target: seed,
          };
          liftGroupsRef.current.set(metaLiftId, liftGroup);
        }
        mesh.rotation.set(rotation[0], rotation[1], rotation[2]);
        mesh.position.set(position[0], position[1], position[2]);
        liftGroup.pivot.add(mesh);
        meshesMapRef.current.set(part.id, {
          group: mesh,
          initialPos: new THREE.Vector3(...position),
          normal,
          liftGroupId: metaLiftId,
        });
        return;
      }

      // Meta-driven rotational hinge (lid / doors): every part sharing the
      // hingeGroupId becomes a child of ONE pivot group.
      const metaHingeId = part.meta?.hingeGroupId;
      const metaPivot = part.meta?.hingePivotWorld;
      const metaAxis = part.meta?.hingeAxis;
      if (metaHingeId && metaPivot && metaAxis) {
        let hingeGroup = hingeGroupsRef.current.get(metaHingeId);
        if (!hingeGroup) {
          const pivot = new THREE.Group();
          pivot.name = `${metaHingeId}-pivot`;
          // Optional NESTED hinge (e.g. the hasp bar rides the roof lid): the
          // child pivot is parented to the parent hinge's pivot with a relative
          // offset, so it follows the primary rotation and adds its own.
          const parentId = part.meta?.hingeParentGroupId;
          const parentGroup = parentId ? hingeGroupsRef.current.get(parentId) : undefined;
          if (parentGroup) {
            pivot.position.set(
              metaPivot[0] - parentGroup.pivot.position.x,
              metaPivot[1] - parentGroup.pivot.position.y,
              metaPivot[2] - parentGroup.pivot.position.z
            );
            parentGroup.pivot.add(pivot);
          } else {
            pivot.position.set(metaPivot[0], metaPivot[1], metaPivot[2]);
            assemblyRoot.add(pivot);
          }
          const show = THREE.MathUtils.clamp(showcaseRef.current, 0, 1);
          const seedTarget =
            metaHingeId === 'house-latch'
              ? THREE.MathUtils.clamp(show / 0.2, 0, 1)
              : metaHingeId === 'house-roof-lid'
                ? THREE.MathUtils.clamp((show - 0.15) / 0.85, 0, 1)
                : metaHingeId === 'top-lid'
                  ? THREE.MathUtils.clamp(show / 0.35, 0, 1)
                  : THREE.MathUtils.clamp((show - 0.2) / 0.45, 0, 1);
          hingeGroup = {
            pivot,
            axis: new THREE.Vector3(metaAxis[0], metaAxis[1], metaAxis[2]).normalize(),
            maxAngle: THREE.MathUtils.degToRad(part.meta?.maxOpenAngleDeg ?? 90),
            direction: (part.meta?.hingeDirection ?? 1) as 1 | -1,
            value: seedTarget,
            target: seedTarget,
          };
          hingeGroupsRef.current.set(metaHingeId, hingeGroup);
        }
        mesh.rotation.set(rotation[0], rotation[1], rotation[2]);
        mesh.position.set(
          position[0] - metaPivot[0],
          position[1] - metaPivot[1],
          position[2] - metaPivot[2]
        );
        hingeGroup.pivot.add(mesh);
        meshesMapRef.current.set(part.id, {
          group: mesh,
          initialPos: new THREE.Vector3(...position),
          normal,
          hingeGroupId: metaHingeId,
        });
        return;
      }

      // Continuous turntable / spinner metadata: every part sharing the
      // spinGroupId becomes a child of ONE vertical-axis pivot group. The
      // pivot sits at the assembly's centred X/Z axis (0, 0) and is advanced
      // every frame by the render loop at `spinRpm`.
      const metaSpinId = part.meta?.spinGroupId;
      if (metaSpinId) {
        const axisArr = part.meta?.spinAxisDir ?? [0, 1, 0];
        const pivotArr = part.meta?.spinAxisWorld ?? [0, 0, 0];
        let spinGroup = spinGroupsRef.current.get(metaSpinId);
        if (!spinGroup) {
          const pivot = new THREE.Group();
          pivot.name = `${metaSpinId}-pivot`;
          pivot.position.set(pivotArr[0], pivotArr[1], pivotArr[2]);
          assemblyRoot.add(pivot);
          spinGroup = {
            pivot,
            rpm: THREE.MathUtils.clamp(part.meta?.spinRpm ?? 6, 0.5, 30),
            axis: new THREE.Vector3(axisArr[0], axisArr[1], axisArr[2]).normalize(),
          };
          spinGroupsRef.current.set(metaSpinId, spinGroup);
        }
        mesh.rotation.set(rotation[0], rotation[1], rotation[2]);
        // Children are stored PIVOT-LOCAL so the spinner rotates in place.
        // The pivot itself already sits at the ungrounded world axis.
        const localPos = new THREE.Vector3(
          initialPos.x - pivotArr[0],
          initialPos.y - pivotArr[1],
          initialPos.z - pivotArr[2]
        );
        mesh.position.copy(localPos);
        spinGroup.pivot.add(mesh);
        meshesMapRef.current.set(part.id, {
          group: mesh,
          initialPos: localPos,
          normal,
          spinGroupId: metaSpinId,
        });
        return;
      }

      if (hingeOrigin) {
        // The lid pivots around its hinge edge, not its centre.
        const pivot = new THREE.Group();
        pivot.name = `${part.id}-hinge`;
        pivot.position.set(hingeOrigin[0], hingeOrigin[1], hingeOrigin[2]);
        mesh.rotation.set(rotation[0], rotation[1], rotation[2]);
        mesh.position.set(
          position[0] - hingeOrigin[0],
          position[1] - hingeOrigin[1],
          position[2] - hingeOrigin[2]
        );
        pivot.add(mesh);
        assemblyRoot.add(pivot);
        meshesMapRef.current.set(part.id, {
          group: pivot,
          initialPos: pivot.position.clone(),
          normal,
          lidPivot: pivot,
          openAngle,
          hingeAxis
        });
      } else {
        mesh.rotation.set(rotation[0], rotation[1], rotation[2]);
        mesh.position.copy(initialPos);
        assemblyRoot.add(mesh);
        meshesMapRef.current.set(part.id, {
          group: mesh,
          initialPos,
          normal,
          slide,
          drawerId,
          drawerTravel,
          explodeMode: part.meta?.curvedBand3D?.explodeMode,
          explodeOrigin: part.meta?.curvedBand3D?.explodeOrigin,
          explodeVector: part.meta?.explodeVector
            ? new THREE.Vector3(
                part.meta.explodeVector[0],
                part.meta.explodeVector[1],
                part.meta.explodeVector[2]
              )
            : undefined,
          // Seated orientation (restored each frame by the preview pose pass).
          // Native geometries are bounds-centred, so rotating this group about
          // its own origin is a rotation about the part's own bounds centre.
          baseQuat: mesh.quaternion.clone()
        });
      }
    });

    // ── EXACT GROUND-GRID ALIGNMENT (closed assembly) ───────────────────────
    // Compute the true assembled bounds from the RENDERED part geometries and
    // their world transforms, then offset the whole root group so:
    //   min.y = 0  (bottom face exactly on the grid plane)
    //   center.x = center.z = 0  (perfectly centred on the grid)
    // The offset is fixed for the seated assembly; drawers slide inside it and
    // never move the product vertically or sideways.
    const renderedParts = parts.filter((part) => !(part.id === 'panel-top' && !showLid));
    const grounding = computeGrounding(renderedParts, t);
    assemblyRoot.position.set(
      grounding.offset[0],
      grounding.offset[1],
      grounding.offset[2]
    );
    groundingRef.current = grounding;
    modelCenterRef.current.set(
      grounding.groundedBounds.centerX,
      grounding.groundedBounds.centerY,
      grounding.groundedBounds.centerZ
    );

    // Adaptive reference grid: always comfortably beyond the footprint, 0.05 mm
    // below the grounded base to eliminate Z-fighting.
    const plan = gridPlan(
      Math.max(
        grounding.bounds.width || boxDimensions.width,
        grounding.bounds.depth || boxDimensions.depth
      )
    );
    if (gridRef.current) {
      scene.remove(gridRef.current);
      gridRef.current.geometry.dispose();
      (gridRef.current.material as THREE.Material).dispose();
    }
    const grid = new THREE.GridHelper(plan.size, plan.divisions, 0x334155, 0x1e293b);
    grid.position.y = plan.y;
    scene.add(grid);
    gridRef.current = grid;

    // ── VISUAL-ONLY warm interior LED glow (house lamp preview) ─────────────
    if (showLedPreview) {
      const ledLight = new THREE.PointLight(
        0xffae42,
        Math.max(1.4, 2.4),
        Math.max(grounding.bounds.width, grounding.bounds.depth, grounding.bounds.height) * 2.4,
        1.6
      );
      ledLight.name = 'house-led-light';
      ledLight.userData.isLedLight = true;
      ledLight.position.set(0, H * 0.6, 0);
      assemblyRoot.add(ledLight);
    }

    // ── VISUAL-ONLY paper-towel reference cylinder ──────────────────────────
    // Everything (outer roll, cardboard core, both end rings) is built inside
    // ONE group centred exactly on the X-spindle. Rotating the GROUP — instead
    // of the cylinder mesh with world-space children — is what removes the old
    // floating horizontal rings for the X-axis previews.
    if (paperRoll && paperRoll.diameter > 0 && paperRoll.length > 0) {
      const outerR = paperRoll.diameter / 2;
      const coreR = Math.max(8, Math.min(outerR * 0.34, 22.5));
      const len = paperRoll.length;
      const rollGroup = new THREE.Group();
      rollGroup.name = 'paper-roll-preview';
      rollGroup.position.set(paperRoll.center[0], paperRoll.center[1], paperRoll.center[2]);
      if (paperRoll.axis === 'x') rollGroup.rotation.z = Math.PI / 2;

      const rollMesh = new THREE.Mesh(
        new THREE.CylinderGeometry(outerR, outerR, len, 56, 1, false),
        new THREE.MeshStandardMaterial({
          color: 0xf2e7d5,
          roughness: 0.85,
          metalness: 0.0,
          transparent: true,
          opacity: 0.32,
          depthWrite: false,
          side: THREE.DoubleSide,
        })
      );
      rollMesh.renderOrder = 2;
      rollGroup.add(rollMesh);

      const coreMesh = new THREE.Mesh(
        new THREE.CylinderGeometry(coreR, coreR, len + 0.4, 36, 1, false),
        new THREE.MeshStandardMaterial({
          color: 0xb08b5e,
          roughness: 0.95,
          transparent: true,
          opacity: 0.55,
        })
      );
      rollGroup.add(coreMesh);

      const ringMat = new THREE.MeshStandardMaterial({
        color: 0xd9b98a,
        roughness: 0.72,
        metalness: 0.04,
      });
      for (const yEnd of [-len / 2, len / 2]) {
        const ring = new THREE.Mesh(
          new THREE.TorusGeometry(outerR, Math.max(0.35, t * 0.22), 8, 64),
          ringMat
        );
        ring.rotation.x = Math.PI / 2;
        ring.position.y = yEnd;
        rollGroup.add(ring);
        const coreRing = new THREE.Mesh(
          new THREE.TorusGeometry(coreR, Math.max(0.25, t * 0.16), 8, 44),
          ringMat
        );
        coreRing.rotation.x = Math.PI / 2;
        coreRing.position.y = yEnd;
        rollGroup.add(coreRing);
      }
      assemblyRoot.add(rollGroup);
    }

    // ── Per-drawer interactive state ────────────────────────────────────────
    // Drop stale drawers from a previous model and seed every drawer of this
    // model at the current global preview amount.
    const showcaseSeed = THREE.MathUtils.clamp(showcaseRef.current, 0, 1);
    const drawerSeed =
      showcaseSeed > 0 ? THREE.MathUtils.clamp((showcaseSeed - 0.5) / 0.5, 0, 1) : 0;
    const seed = Math.max(THREE.MathUtils.clamp(drawerPreview, 0, 1), drawerSeed);
    for (const id of [...drawerStateRef.current.keys()]) {
      if (!drawerIds.has(id)) drawerStateRef.current.delete(id);
    }
    drawerIds.forEach((id) => {
      if (!drawerStateRef.current.has(id)) {
        drawerStateRef.current.set(id, { value: seed, target: seed });
      }
    });

    // ── LIVE JOINERY INSPECTOR — engagement seams + mating guides ──────────
    // Baking the seams per toggle is intentional (deps below). Every rect is
    // attached as a child of its own panel mesh, so explosion / hinge / drawer
    // kinematics move it for free. Guides live at scene level and are refreshed
    // by `syncJointGuides`.
    if (showJoinery && !rawSvg) {
      const overlay = new THREE.Group();
      overlay.name = 'joinery-mating-guides';
      scene.add(overlay);
      jointOverlayRef.current = overlay;

      const partsById = new Map(parts.map((part) => [part.id, part] as const));
      const guides: JointSeamGuide[] = [];
      const seenRecords = new Set<string>();

      parts.forEach((part) => {
        const records = part.joints;
        if (!records || records.length === 0) return;
        // Wrapped living-hinge shells use their own swept frame — skip.
        if (part.assemblyTransform?.shell) return;
        const placed = meshesMapRef.current.get(part.id);
        if (!placed) return;

        const host = panelHostFor(placed.group);
        const cx = (part.bounds.minX + part.bounds.maxX) / 2;
        const cy = (part.bounds.minY + part.bounds.maxY) / 2;
        const depth = Math.max(part.extrudeDepth ?? materialThickness, 0.1);
        const frontZ = depth / 2 + Math.max(0.15, depth * 0.012);

        for (const record of records) {
          // Draw ONLY the rect that lives in this panel's own local frame.
          if (record.malePartId === part.id && record.maleRect) {
            host.add(
              jointRectLine(
                record.maleRect,
                cx,
                cy,
                frontZ,
                record.status === 'ok' ? JOINT_MALE_COLOR : JOINT_MALE_WARN_COLOR
              )
            );
          }
          if (record.femalePartId === part.id && record.femaleRect) {
            host.add(
              jointRectLine(record.femaleRect, cx, cy, frontZ, JOINT_FEMALE_COLOR)
            );
          }

          // Guide: one per mating record, created from the male side.
          if (part.id !== record.malePartId) continue;
          if (record.malePartId === record.femalePartId) continue;
          if (seenRecords.has(record.id)) continue;
          const femalePart = partsById.get(record.femalePartId);
          if (!femalePart) continue;
          seenRecords.add(record.id);

          const femalePlaced = meshesMapRef.current.get(record.femalePartId);
          const femaleHost = femalePlaced ? panelHostFor(femalePlaced.group) : null;
          const femaleCx = (femalePart.bounds.minX + femalePart.bounds.maxX) / 2;
          const femaleCy = (femalePart.bounds.minY + femalePart.bounds.maxY) / 2;
          const femaleDepth = Math.max(femalePart.extrudeDepth ?? materialThickness, 0.1);
          const femaleFrontZ = femaleDepth / 2 + Math.max(0.15, femaleDepth * 0.012);

          const maleCentre: Point2D = record.maleRect
            ? [record.maleRect.x + record.maleRect.w / 2, record.maleRect.y + record.maleRect.h / 2]
            : record.maleLocalCenter;
          const femaleCentre: Point2D = record.femaleRect
            ? [
                record.femaleRect.x + record.femaleRect.w / 2,
                record.femaleRect.y + record.femaleRect.h / 2
              ]
            : record.femaleLocalCenter;

          const material = new THREE.LineDashedMaterial({
            color: JOINT_GUIDE_COLOR,
            dashSize: Math.max(1.5, materialThickness * 0.8),
            gapSize: Math.max(1, materialThickness * 0.55),
            transparent: true,
            opacity: 0.55,
            depthWrite: false
          });
          const geometry = new THREE.BufferGeometry();
          geometry.setAttribute(
            'position',
            new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0], 3)
          );
          const line = new THREE.Line(geometry, material);
          line.visible = false;
          line.frustumCulled = false;
          overlay.add(line);

          guides.push({
            line,
            maleGroup: host,
            femaleGroup: femaleHost,
            maleLocal: new THREE.Vector3(maleCentre[0] - cx, maleCentre[1] - cy, frontZ),
            femaleLocal: new THREE.Vector3(
              femaleCentre[0] - femaleCx,
              femaleCentre[1] - femaleCy,
              femaleFrontZ
            ),
            malePart: part,
            femalePart,
            maleCentre,
            femaleCentre
          });
        }
      });

      jointGuidesRef.current = guides;
      syncJointGuides(separation);
    }

    // Selection is handled by the lightweight recolour effect below; it must
    // never be a dependency here or picking a part would rebuild every mesh.
  }, [parts, rawSvg, boxDimensions, materialThickness, showLid, showJoinery, showJointGuides, syncJointGuides, paperRoll, showLedPreview]);

  // Recolour only, on selection changes.
  useEffect(() => {
    meshesMapRef.current.forEach((entry, partId) => {
      applySelection(entry.group, partId === selectedPartId);
    });
  }, [selectedPartId, parts]);

  // 3-D FINISH PRESETS (visual only): wood body + acrylic overlay colours.
  useEffect(() => {
    const palette = FINISH_PALETTES[finishScheme] ?? FINISH_PALETTES.natural_walnut;
    meshesMapRef.current.forEach((entry) => {
      entry.group.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        if (obj.userData.isLedPane) return;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (!(m instanceof THREE.MeshStandardMaterial)) continue;
          if (obj.userData.isAcrylic) m.color.setHex(palette.acrylic);
          else if (!obj.userData.isRenderOnly) m.color.setHex(palette.wood);
        }
      });
    });
  }, [finishScheme, parts, showLedPreview]);

  // ── Authoritative transform pass (called from the rAF loop every frame) ────
  const applyTransforms = useCallback(() => {
    const { separation: sep, lidOpening: lid } = viewStateRef.current;
    const maxDim = Math.max(boxDimensions.width, boxDimensions.depth, boxDimensions.height, 40);
    const explodeDist = sep * maxDim * 0.6;
    // The grid follows the explosion downward but rests 0.05 mm under the
    // grounded base when closed (anti-Z-fighting).
    if (gridRef.current) {
      gridRef.current.position.y = -0.05 - explodeDist;
    }
    // Preview pose damper: same ease-out feel as the drawers/hinges, a touch
    // softer (0.10 s) so ring/slider moves read as deliberate, not snappy.
    const dt = Math.min(Math.max(frameDtRef.current, 0), 0.05);
    const moveK = 1 - Math.exp(-dt / 0.1);
    const moves = partMovesRef.current;
    meshesMapRef.current.forEach((placed, partId) => {
      const {
        group,
        initialPos,
        normal,
        lidPivot,
        openAngle,
        hingeAxis,
        shellRadius,
        slide,
        drawerId,
        drawerTravel,
        hingeGroupId,
        spinGroupId,
        explodeMode,
        explodeOrigin,
        explodeVector,
        baseQuat
      } = placed;
      // Meta hinge parts are positioned by their shared pivot group below.
      if (hingeGroupId) return;
      // Continuous spinners (turntable + lantern) live in a pivot group placed
      // at the axis. Their stored position is PIVOT-LOCAL, so never re-apply
      // the world position here (that would double the offset and orbit the
      // lantern). Explode radially about the spinner's own vertical axis.
      if (spinGroupId) {
        // Lantern + turntable lift straight up along the spin axis (never
        // orbit sideways): the child is stored pivot-local, so +Y is world +Y.
        group.position.set(initialPos.x, initialPos.y + explodeDist, initialPos.z);
        group.scale.set(1, 1, 1);
        return;
      }
      if (shellRadius !== undefined) {
        // Wrapped hinge shell: expand radially outward about the centred origin.
        const s = 1 + explodeDist / Math.max(40, shellRadius);
        group.position.copy(initialPos);
        group.scale.set(s, 1, s);
        return;
      }
      if (explodeMode === 'radial_xz' || explodeMode === 'radial_xy') {
        // Bands (stadium wrap / crescent flex ribbons) explode outward about
        // their own axis/origin instead of sliding off to −X or +Z.
        const s = 1 + sep * 0.35;
        const [ox, oy] = explodeOrigin ?? [0, 0];
        if (explodeMode === 'radial_xz') {
          group.position.set(ox * (1 - s), initialPos.y, oy * (1 - s));
          group.scale.set(s, 1, s);
        } else {
          group.position.set(ox * (1 - s), oy * (1 - s), initialPos.z);
          group.scale.set(s, s, 1);
        }
        return;
      }
      const explodeDir = explodeVector ?? normal;
      group.position.copy(initialPos).addScaledVector(explodeDir, explodeDist);
      if (drawerId && drawerTravel) {
        // Per-drawer click state (also seeded by the global preview slider).
        const amount = drawerStateRef.current.get(drawerId)?.value ?? 0;
        group.position.addScaledVector(drawerTravel, THREE.MathUtils.clamp(amount, 0, 1));
      } else if (slide) {
        // Legacy kinematics without metadata: follow the preview/lid channel.
        const travel = THREE.MathUtils.clamp(lid, 0, 1);
        group.position.addScaledVector(slide, travel);
      }

      // ── PREVIEW-ONLY per-part pose channel (calendar rings / sliders) ─────
      // IDEMPOTENT BY CONSTRUCTION: the seated pose above is rebuilt from
      // `initialPos` (and `baseQuat` below) on EVERY frame, so this pass only
      // ADDS a smoothed delta on top — it never accumulates onto last frame.
      // Explosion and drawer travel therefore still compose exactly.
      const move = moves?.[partId];
      const targetX = move?.translate?.[0] ?? 0;
      const targetY = move?.translate?.[1] ?? 0;
      const targetZ = move?.translate?.[2] ?? 0;
      const hasTarget = targetX !== 0 || targetY !== 0 || targetZ !== 0;
      let offset = partMoveOffsetsRef.current.get(partId);
      if (offset || hasTarget) {
        if (!offset) {
          offset = new THREE.Vector3();
          partMoveOffsetsRef.current.set(partId, offset);
        }
        // Damped lerp toward the requested translation (zero when withdrawn).
        offset.x += (targetX - offset.x) * moveK;
        offset.y += (targetY - offset.y) * moveK;
        offset.z += (targetZ - offset.z) * moveK;
        if (!hasTarget && offset.lengthSq() < 1e-8) {
          // Settled back onto the seated pose: snap exactly, stop tracking.
          offset.set(0, 0, 0);
          partMoveOffsetsRef.current.delete(partId);
        }
        group.position.add(offset);
      }
      // Optional preview rotation about the part's own bounds centre. Only plain
      // parts carry `baseQuat`, so hinge pivots, hinge groups and spin groups
      // (which own their orientation) are skipped automatically — their own
      // mechanism above restores/animate them.
      if (baseQuat) {
        group.quaternion.copy(baseQuat);
        const angle = move?.angle ?? 0;
        const axis = move?.axis;
        if (axis && angle !== 0) {
          PREVIEW_AXIS_TMP.set(axis[0], axis[1], axis[2]);
          if (PREVIEW_AXIS_TMP.lengthSq() > 1e-12) {
            PREVIEW_AXIS_TMP.normalize();
            PREVIEW_QUAT_TMP.setFromAxisAngle(PREVIEW_AXIS_TMP, angle);
            group.quaternion.premultiply(PREVIEW_QUAT_TMP);
          }
        }
      }
      if (lidPivot) {
        const angle = -THREE.MathUtils.clamp(lid, 0, 1) * (openAngle ?? Math.PI / 2);
        if (hingeAxis === 'y') lidPivot.rotation.y = angle;
        else if (hingeAxis === 'z') lidPivot.rotation.z = angle;
        else lidPivot.rotation.x = angle;
      }
    });
    // Rotational hinged mechanisms (lids / doors) animate around their exact
    // world pivot axis.
    hingeGroupsRef.current.forEach((group) => {
      const angle = group.direction * group.value * group.maxAngle;
      group.pivot.quaternion.setFromAxisAngle(group.axis, angle);
    });
    liftGroupsRef.current.forEach((group) => {
      group.pivot.position.set(0, group.value * group.distance, 0);
    });
  }, [boxDimensions.width, boxDimensions.depth, boxDimensions.height]);
  applyTransformsRef.current = applyTransforms;

  // Keep the render-loop state refs in sync with React props.
  useEffect(() => {
    viewStateRef.current = { separation, lidOpening, drawerPreview };
    partMovesRef.current = partMoves;
    applyTransformsRef.current();
    syncJointGuides(separation);
  }, [separation, lidOpening, drawerPreview, partMoves, parts, rawSvg, syncJointGuides]);

  // Moving the "معاينة فتح الأدراج" slider overrides ALL drawers smoothly;
  // clicking an individual drawer afterwards toggles just that drawer.
  useEffect(() => {
    const value = THREE.MathUtils.clamp(drawerPreview, 0, 1);
    drawerStateRef.current.forEach((state) => {
      state.target = value;
    });
  }, [drawerPreview]);

  // Master presentation choreography: 0–35 % lid, 20–65 % doors,
  // 50–100 % drawers (the exact showcase pose of the gift box).
  useEffect(() => {
    const t = THREE.MathUtils.clamp(showcaseOpening, 0, 1);
    drawerStateRef.current.forEach((state) => {
      state.target = THREE.MathUtils.clamp((t - 0.5) / 0.5, 0, 1);
    });
    liftGroupsRef.current.forEach((group) => {
      group.target = THREE.MathUtils.clamp((t - 0.15) / 0.85, 0, 1);
    });
    hingeGroupsRef.current.forEach((group, id) => {
      group.target =
        id === 'house-latch'
          ? THREE.MathUtils.clamp(t / 0.2, 0, 1)
          : id === 'house-roof-lid'
            ? THREE.MathUtils.clamp((t - 0.15) / 0.85, 0, 1)
            : id === 'top-lid'
              ? THREE.MathUtils.clamp(t / 0.35, 0, 1)
              : THREE.MathUtils.clamp((t - 0.2) / 0.45, 0, 1);
    });
  }, [showcaseOpening]);

  // Frame the native assembly whenever its dimensions change.
  useEffect(() => {
    if (rawSvg) return;
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!camera || !controls) return;
    const maxDim = Math.max(boxDimensions.width, boxDimensions.depth, boxDimensions.height, 40);
    const center = modelCenterRef.current;
    camera.position.set(
      center.x + maxDim * 1.45,
      center.y + maxDim * 1.15,
      center.z + maxDim * 1.75
    );
    camera.far = Math.max(5000, maxDim * 20);
    camera.updateProjectionMatrix();
    controls.target.copy(center);
    controls.update();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxDimensions.width, boxDimensions.depth, boxDimensions.height, rawSvg]);

  // Frame the raw sheet when a new engine design arrives
  useEffect(() => {
    if (!rawSvg) return;
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!camera || !controls) return;
    const maxDim = Math.max(boxDimensions.width, boxDimensions.depth, 120);
    camera.position.set(maxDim * 0.85, maxDim * 1.05, maxDim * 0.95);
    camera.far = maxDim * 20;
    camera.updateProjectionMatrix();
    controls.target.set(0, 0, 0);
    controls.update();
  }, [rawSvg, boxDimensions.width, boxDimensions.depth]);

  // Keep an opened lid inside the viewport. Without this the lid swings up
  // past the top edge and the user has to scroll/zoom to see it.
  useEffect(() => {
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!camera || !controls || rawSvg) return;

    if (lidOpening <= 0.001) {
      const saved = lidFrameRef.current;
      if (saved) {
        camera.position.copy(saved.position);
        controls.target.copy(saved.target);
        controls.update();
        lidFrameRef.current = null;
      }
      return;
    }

    if (!lidFrameRef.current) {
      lidFrameRef.current = {
        position: camera.position.clone(),
        target: controls.target.clone()
      };
    }

    const box = new THREE.Box3();
    let hasGeometry = false;
    meshesMapRef.current.forEach(({ group }) => {
      box.expandByObject(group);
      hasGeometry = true;
    });
    if (!hasGeometry || box.isEmpty()) return;

    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const vFov = THREE.MathUtils.degToRad(camera.fov);
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * camera.aspect);
    const distance = 1.15 * Math.max(
      sphere.radius / Math.sin(vFov / 2),
      sphere.radius / Math.sin(hFov / 2)
    );
    const direction = camera.position.clone().sub(controls.target).normalize();
    controls.target.copy(sphere.center);
    camera.position.copy(sphere.center).addScaledVector(direction, distance);
    camera.updateProjectionMatrix();
    controls.update();
  }, [lidOpening, separation, rawSvg]);

  const setCameraView = useCallback((view: 'iso' | 'top' | 'front') => {
    setActiveCameraView(view);
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!camera || !controls) return;

    const maxDim = Math.max(boxDimensions.width, boxDimensions.depth, boxDimensions.height, 160);
    const center = modelCenterRef.current;

    if (view === 'iso') {
      camera.position.set(center.x + maxDim * 1.45, center.y + maxDim * 1.15, center.z + maxDim * 1.75);
    } else if (view === 'top') {
      camera.position.set(center.x, center.y + maxDim * 2.5, center.z + 0.001);
    } else if (view === 'front') {
      camera.position.set(center.x, center.y, center.z + maxDim * 2.5);
    }

    controls.target.copy(center);
    controls.update();
  }, [boxDimensions.width, boxDimensions.depth, boxDimensions.height]);

  const rawPartCount = rawSvg ? countSvgParts(rawSvg) : 0;
  const rawSheetSize = rawSvg ? getSvgSizeMm(rawSvg) : null;

  return (
    <div className="relative w-full h-full bg-[#090d13] overflow-hidden select-none">
      <div ref={mountRef} className="w-full h-full cursor-grab active:cursor-grabbing" />

      {/* Floating HUD status */}
      <div className="absolute top-4 left-4 right-24 bg-[#161b22]/90 backdrop-blur-md px-3 py-1.5 rounded-lg border border-[#30363d] text-xs font-mono text-slate-300 flex flex-wrap items-center gap-x-3 gap-y-1 shadow-lg overflow-hidden">
        {rawSvg && rawSheetSize ? (
          <>
            <span className="flex items-center gap-1.5 text-sky-300 font-bold">
              <Box size={14} />
              RAW SVG · {formatMm(rawSheetSize.width, 2)} × {formatMm(rawSheetSize.height, 2)} mm
            </span>
            <span className="text-slate-500">|</span>
            <span>سُمك الخامة: {materialThickness} mm</span>
            <span className="text-slate-500">|</span>
            <span className="text-emerald-400 font-bold">{rawPartCount} قطع</span>
          </>
        ) : (
          <>
            <span className="flex items-center gap-1.5 text-orange-400 font-bold">
              <Box size={14} />
              {boxDimensions.width} × {boxDimensions.depth} × {boxDimensions.height} mm
            </span>
            <span className="text-slate-500">|</span>
            <span>سُمك الخامة: {materialThickness} mm</span>
            <span className="text-slate-500">|</span>
            <span className="text-emerald-400 font-bold">{parts.length} قطع مصنعية</span>
            {showJoinery && (
              <>
                <span className="text-slate-500">|</span>
                <span className="flex items-center gap-1">
                  <span className="inline-block w-2 h-2 rounded-sm bg-emerald-400" />
                  <span className="text-emerald-300">لسان</span>
                  <span className="inline-block w-2 h-2 rounded-sm bg-cyan-400" />
                  <span className="text-cyan-300">فتحة</span>
                </span>
              </>
            )}
          </>
        )}
      </div>

      {/* Floating Right Navigation Controls */}
      <div className="absolute top-4 right-4 flex flex-col gap-1.5 bg-[#161b22]/90 backdrop-blur-md p-1.5 rounded-xl border border-[#30363d] shadow-xl">
        {/* Live joinery inspector toggle (3D toolbar) */}
        {onToggleJoinery && (
          <button
            onClick={onToggleJoinery}
            aria-pressed={showJoinery}
            title="إبراز التعشيقات (Inspector) — لسان ذكري أخضر / فتحة أنثوية سماوية"
            className={`px-2 py-2 rounded-lg text-[10px] font-bold transition ${
              showJoinery
                ? 'bg-emerald-500 text-slate-950'
                : 'bg-[#21262d] hover:bg-[#30363d] text-slate-200'
            }`}
          >
            تعشيق
          </button>
        )}

        <button
          onClick={() => setCameraView('iso')}
          title="Isometric 3D View"
          className={`p-2 rounded-lg text-xs font-bold transition ${
            activeCameraView === 'iso' ? 'bg-orange-500 text-white' : 'bg-[#21262d] hover:bg-[#30363d] text-slate-200'
          }`}
        >
          3D
        </button>

        <button
          onClick={() => setCameraView('top')}
          title="Top View"
          className={`p-2 rounded-lg text-xs font-bold transition ${
            activeCameraView === 'top' ? 'bg-orange-500 text-white' : 'bg-[#21262d] hover:bg-[#30363d] text-slate-200'
          }`}
        >
          علوي
        </button>

        <button
          onClick={() => setCameraView('front')}
          title="Front View"
          className={`p-2 rounded-lg text-xs font-bold transition ${
            activeCameraView === 'front' ? 'bg-orange-500 text-white' : 'bg-[#21262d] hover:bg-[#30363d] text-slate-200'
          }`}
        >
          أمامي
        </button>
      </div>

      {/* Bottom assembly hint */}
      {!rawSvg && (
        <div className="absolute bottom-6 left-1/2 -translate-x-1/2 w-80 bg-[#161b22]/95 backdrop-blur-md px-5 py-3 rounded-2xl border border-[#30363d] shadow-2xl flex flex-col gap-1.5">
          <div className="flex justify-between items-center text-xs font-bold text-slate-300">
            <span className="flex items-center gap-1.5 text-orange-400">
              <Layers size={14} /> تفكيك القطع (Exploded View)
            </span>
            <span className="font-mono text-emerald-400">{Math.round(separation * 100)}%</span>
          </div>
          <div className="text-[11px] text-slate-400 text-center">
            تفكيك رأسي على طول المتجه العمودي لكل وجه
          </div>
        </div>
      )}

      {/* Interactive drawer hint pill (only when the model has drawers) */}
      {hasInteractiveDrawers && (
        <div
          dir="rtl"
          className="absolute bottom-24 left-1/2 -translate-x-1/2 flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#161b22]/95 backdrop-blur-md border border-[#30363d] shadow-xl text-[10.5px] font-bold text-orange-200 pointer-events-none"
        >
          <MousePointerClick size={13} className="text-orange-400" />
          {hoveredDrawer
            ? 'اضغط لفتح / إغلاق هذا الجزء'
            : 'اضغط على الغطاء أو الأبواب أو الأدراج لفتحها / إغلاقها'}
        </div>
      )}

      {rawSvg && (
        <div className="absolute bottom-6 left-1/2 -translate-x-1/2 bg-[#161b22]/95 backdrop-blur-md px-5 py-2 rounded-2xl border border-[#30363d] shadow-2xl text-[11px] text-slate-400">
          معاينة مسطحة 1:1 — تُعرض القطع كما قصّها المحرّك تماماً (SVGLoader)
        </div>
      )}
    </div>
  );
};
