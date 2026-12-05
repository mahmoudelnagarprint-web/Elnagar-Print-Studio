/**
 * 3D Ground-Grid Alignment — the ONE shared grounding helper.
 *
 * The viewer builds every native part from its exact contour + extrusion and
 * then applies the part's assembly transform (Three.js Euler order `XYZ`,
 * i.e. rotate Z, then Y, then X). This module performs the identical maths in
 * pure TypeScript, so the CLI verifier and the 3D viewport agree to the micron.
 *
 * `computeGrounding()` returns the deterministic root-group offset that makes
 * the CLOSED assembly (exploded = 0, drawers seated):
 *
 *   • min.y = 0         → the real bottom face rests exactly on the grid plane
 *   • center.x = 0      → perfectly centred left/right on the grid
 *   • center.z = 0      → perfectly centred front/back on the grid
 *
 * The offset is computed once from the seated assembly and never changes while
 * a drawer slides, so the product never jumps vertically or sideways.
 *
 * Shape2Box living-hinge strips are rendered as a swept vertical shell (not as
 * their flat cut rectangle), so `partWorldBox()` also reproduces the exact
 * shell envelope. Every other generator uses the normal extruded panel box.
 */

import type { Part2D, Point2D } from '../engine-2d/types';

export interface WorldBox {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

export interface AssemblyBounds extends WorldBox {
  centerX: number;
  centerY: number;
  centerZ: number;
  width: number;
  height: number;
  depth: number;
}

export interface GroundingPlacement {
  /** Root-group translation that grounds the closed assembly. */
  offset: [number, number, number];
  /** Grounded model centre (x = z = 0, y = height / 2). */
  center: [number, number, number];
  /** Un-grounded assembled bounds (world space, millimeters). */
  bounds: AssemblyBounds;
  /** Bounds after applying `offset`. */
  groundedBounds: AssemblyBounds;
  /** The largest footprint dimension (for adaptive grid / camera framing). */
  footprint: number;
}

export interface GroundingReport {
  pass: boolean;
  minY: number;
  centerX: number;
  centerZ: number;
  partCount: number;
  bounds: AssemblyBounds;
  offset: [number, number, number];
  failures: string[];
}

export const GROUNDING_TOLERANCE_MM = 0.001;

/* ── Exact Three.js Euler-XYZ rotation (Z, then Y, then X) ─────────────────── */

function rotateXYZ(point: [number, number, number], rot: [number, number, number]): [number, number, number] {
  let [x, y, z] = point;
  const [rx, ry, rz] = rot;
  if (rz) {
    const c = Math.cos(rz);
    const s = Math.sin(rz);
    const nx = x * c - y * s;
    const ny = x * s + y * c;
    x = nx;
    y = ny;
  }
  if (ry) {
    const c = Math.cos(ry);
    const s = Math.sin(ry);
    const nx = x * c + z * s;
    const nz = -x * s + z * c;
    x = nx;
    z = nz;
  }
  if (rx) {
    const c = Math.cos(rx);
    const s = Math.sin(rx);
    const ny = y * c - z * s;
    const nz = y * s + z * c;
    y = ny;
    z = nz;
  }
  return [x, y, z];
}

function emptyBox(): WorldBox {
  return {
    minX: Infinity,
    minY: Infinity,
    minZ: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
    maxZ: -Infinity,
  };
}

function expandBox(box: WorldBox, x: number, y: number, z: number): void {
  if (x < box.minX) box.minX = x;
  if (y < box.minY) box.minY = y;
  if (z < box.minZ) box.minZ = z;
  if (x > box.maxX) box.maxX = x;
  if (y > box.maxY) box.maxY = y;
  if (z > box.maxZ) box.maxZ = z;
}

export function boxIsEmpty(box: WorldBox): boolean {
  return !(box.maxX >= box.minX && box.maxY >= box.minY && box.maxZ >= box.minZ);
}

function finalizeBounds(box: WorldBox): AssemblyBounds {
  if (boxIsEmpty(box)) {
    return {
      minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0,
      centerX: 0, centerY: 0, centerZ: 0, width: 0, height: 0, depth: 0,
    };
  }
  return {
    ...box,
    centerX: (box.minX + box.maxX) / 2,
    centerY: (box.minY + box.maxY) / 2,
    centerZ: (box.minZ + box.maxZ) / 2,
    width: box.maxX - box.minX,
    height: box.maxY - box.minY,
    depth: box.maxZ - box.minZ,
  };
}

/* ── Shape2Box living-hinge shell envelope (mirrors buildShellMesh) ───────── */

function shellWorldBox(shell: NonNullable<Part2D['assemblyTransform']>['shell']): WorldBox {
  const box = emptyBox();
  if (!shell) return box;
  const raw = shell.path.filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (raw.length === 0) return box;
  const closed =
    raw.length > 2 &&
    Math.hypot(raw[0][0] - raw[raw.length - 1][0], raw[0][1] - raw[raw.length - 1][1]) < 1e-6;
  const pts = closed ? raw.slice(0, -1) : raw.slice();
  const n = pts.length;
  const halfT = Math.max(0.05, shell.thickness) / 2;
  const yB = shell.yBottom;
  const yT = shell.yTop;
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
    for (const sign of [1, -1]) {
      const x = pts[i][0] + nx * halfT * sign;
      const z = pts[i][1] + nz * halfT * sign;
      expandBox(box, x, yB, z);
      expandBox(box, x, yT, z);
    }
  }
  return box;
}

/* ── Living-hinge curved band envelope (mirrors buildCurvedRibbon) ───────── */

function bandWorldBox(part: Part2D): WorldBox {
  const box = emptyBox();
  const spec = part.meta?.curvedBand3D;
  if (!spec) return box;
  const raw = spec.pathPoints.filter(
    (p) => Number.isFinite(p[0]) && Number.isFinite(p[1])
  );
  if (raw.length < 2) return box;
  const thickness = Math.max(
    part.materialThickness ?? part.extrudeDepth ?? 2.6,
    0.1
  );
  const halfT = thickness / 2;
  const h = Math.max(spec.height, 0.1);
  for (let i = 0; i < raw.length; i++) {
    const prev = raw[Math.max(0, i - 1)];
    const next = raw[Math.min(raw.length - 1, i + 1)];
    let tx = next[0] - prev[0];
    let ty = next[1] - prev[1];
    const len = Math.hypot(tx, ty) || 1;
    tx /= len;
    ty /= len;
    const nx = ty;
    const ny = -tx;
    for (const sign of [1, -1]) {
      const a = raw[i][0] + nx * halfT * sign;
      const b = raw[i][1] + ny * halfT * sign;
      if (spec.plane === 'xz_extrude_y') {
        const yB = spec.yBottom ?? 0;
        expandBox(box, a, yB, b);
        expandBox(box, a, yB + h, b);
      } else {
        const zC = spec.zCenter ?? 0;
        expandBox(box, a, b, zC - h / 2);
        expandBox(box, a, b, zC + h / 2);
      }
    }
  }
  return box;
}

/* ── One part → exact world AABB ──────────────────────────────────────────── */

export function partWorldBox(part: Part2D, fallbackThickness = 2.6): WorldBox {
  const transform = part.assemblyTransform;
  if (part.meta?.curvedBand3D) return bandWorldBox(part);
  if (transform?.shell) return shellWorldBox(transform.shell);

  const b = part.bounds;
  if (!b || !Number.isFinite(b.minX) || !Number.isFinite(b.maxX)) return emptyBox();
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const thickness = Math.max(part.extrudeDepth ?? part.materialThickness ?? fallbackThickness, 0.1);
  const half = thickness / 2;
  const position = transform?.position ?? [0, 0, 0];
  const rotation = (transform?.rotation ?? [0, 0, 0]) as [number, number, number];

  const box = emptyBox();
  for (const lx of [b.minX - cx, b.maxX - cx]) {
    for (const ly of [b.minY - cy, b.maxY - cy]) {
      for (const lz of [-half, half]) {
        const [rx, ry, rz] = rotateXYZ([lx, ly, lz], rotation);
        expandBox(box, rx + position[0], ry + position[1], rz + position[2]);
      }
    }
  }
  return box;
}

/* ── Whole assembly ──────────────────────────────────────────────────────── */

export function computeAssemblyBounds(
  parts: readonly Part2D[],
  fallbackThickness = 2.6,
  options: { includePart?: (part: Part2D) => boolean } = {}
): AssemblyBounds {
  const box = emptyBox();
  for (const part of parts) {
    if (options.includePart && !options.includePart(part)) continue;
    const partBox = partWorldBox(part, fallbackThickness);
    if (boxIsEmpty(partBox)) continue;
    expandBox(box, partBox.minX, partBox.minY, partBox.minZ);
    expandBox(box, partBox.maxX, partBox.maxY, partBox.maxZ);
  }
  return finalizeBounds(box);
}

export function computeGrounding(
  parts: readonly Part2D[],
  fallbackThickness = 2.6,
  options: { includePart?: (part: Part2D) => boolean } = {}
): GroundingPlacement {
  const bounds = computeAssemblyBounds(parts, fallbackThickness, options);
  const offset: [number, number, number] = [-bounds.centerX, -bounds.minY, -bounds.centerZ];
  const groundedBounds = finalizeBounds({
    minX: bounds.minX + offset[0],
    minY: bounds.minY + offset[1],
    minZ: bounds.minZ + offset[2],
    maxX: bounds.maxX + offset[0],
    maxY: bounds.maxY + offset[1],
    maxZ: bounds.maxZ + offset[2],
  });
  return {
    offset,
    center: [groundedBounds.centerX, groundedBounds.centerY, groundedBounds.centerZ],
    bounds,
    groundedBounds,
    footprint: Math.max(bounds.width, bounds.depth, 1),
  };
}

/**
 * CLI / regression gate: the closed assembly must sit exactly on the grid.
 *   |min.y| ≤ tol, |center.x| ≤ tol, |center.z| ≤ tol  (after grounding)
 */
export function verifyAssemblyGrounding(
  parts: readonly Part2D[],
  fallbackThickness = 2.6,
  tolerance = GROUNDING_TOLERANCE_MM
): GroundingReport {
  const placement = computeGrounding(parts, fallbackThickness);
  const failures: string[] = [];
  const minY = placement.groundedBounds.minY;
  const centerX = placement.groundedBounds.centerX;
  const centerZ = placement.groundedBounds.centerZ;
  if (Math.abs(minY) > tolerance) failures.push(`grounded min.y = ${minY.toFixed(6)} mm (expected 0)`);
  if (Math.abs(centerX) > tolerance) failures.push(`grounded center.x = ${centerX.toFixed(6)} mm (expected 0)`);
  if (Math.abs(centerZ) > tolerance) failures.push(`grounded center.z = ${centerZ.toFixed(6)} mm (expected 0)`);
  const finite = [minY, centerX, centerZ].every((v) => Number.isFinite(v));
  if (!finite) failures.push('grounding produced non-finite bounds');
  return {
    pass: failures.length === 0,
    minY,
    centerX,
    centerZ,
    partCount: parts.length,
    bounds: placement.bounds,
    offset: placement.offset,
    failures,
  };
}

/* ── Adaptive grid + anti Z-fighting ─────────────────────────────────────── */

/** Micro offset that keeps the reference grid strictly BELOW the wood face. */
export const GRID_Z_OFFSET_MM = 0.05;
/** Grid spans this multiple of the product footprint. */
export const GRID_FOOTPRINT_FACTOR = 1.6;

export function gridPlan(footprint: number): { size: number; y: number; divisions: number } {
  const size = Math.max(40, footprint * GRID_FOOTPRINT_FACTOR);
  return {
    size,
    y: -GRID_Z_OFFSET_MM,
    divisions: Math.max(20, Math.min(60, Math.round(size / 20))),
  };
}

/** Convenience: the two ground-plane world points used by tests. */
export function groundPlanePoints(): { productBottom: Point2D; gridY: number } {
  return { productBottom: [0, 0], gridY: -GRID_Z_OFFSET_MM };
}
