/**
 * Elnagar Print Laser Studio — Shape2Box Saved Shapes Library
 * ============================================================
 * Persistent (localStorage `elnagar_shape2box_library`) library of silhouette
 * shapes for the Shape2Box generator, merged with 4 always-available built-in
 * presets:
 *
 *   1. `بوكس البونبوناية` — Candy Box (default): exact symmetric 12-edge
 *      silhouette (central body + pinched waist + flared wings). Its waist
 *      junctions exercise BOTH convex and concave inset corners.
 *   2. `شكل مموّج / نجمة ناعمة` — Scalloped Badge: 12-lobe wavy silhouette.
 *   3. `نجمة خماسية` — Star.
 *   4. `قلب` — Heart.
 *
 * Shapes are stored as raw unit-agnostic point lists; the generator scales
 * them to the user's target width preserving the aspect ratio. Pure service —
 * no React, safe to import from tests.
 */

import type { Point2D } from '../engine-2d/types';

export const S2B_LIBRARY_KEY = 'elnagar_shape2box_library';

export interface SavedShape {
  id: string;
  name: string;
  /** Raw silhouette polygon, CCW, centred (0,0), arbitrary mm scale. */
  points: Point2D[];
  /** Built-in presets are always present and cannot be renamed/deleted. */
  builtIn?: boolean;
  createdAt: number;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Built-in preset silhouettes                                               */
/* ────────────────────────────────────────────────────────────────────────── */

/** Candy Box: exact symmetric 12-edge silhouette (pinched waist + wings). */
function candyBoxPoints(): Point2D[] {
  // 12 vertices, symmetric about both axes, CCW, waist ≈ 52 wide.
  return [
    [-22, 26], //  waist top-left (shallow convex)
    [22, 26], //   waist top-right
    [64, 46], //   right lobe top          (CONCAVE junction)
    [104, 22], //  right wing upper tip
    [104, -22], // right wing lower tip
    [64, -46], //  right lobe bottom        (CONCAVE junction)
    [22, -26], //  waist bottom-right
    [-22, -26], // waist bottom-left
    [-64, -46], // left lobe bottom         (CONCAVE junction)
    [-104, -22], // left wing lower tip
    [-104, 22], //  left wing upper tip
    [-64, 46], //  left lobe top            (CONCAVE junction)
  ];
}

/** Scalloped Badge: 12-lobe wavy circle. */
function scallopedPoints(): Point2D[] {
  const pts: Point2D[] = [];
  const n = 96;
  const lobes = 12;
  const r0 = 100;
  const amp = 11;
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    const r = r0 + amp * Math.cos(lobes * a);
    pts.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  return pts;
}

/** Five-pointed star. */
function starPoints(): Point2D[] {
  const pts: Point2D[] = [];
  const rOut = 100;
  const rIn = 42;
  for (let i = 0; i < 10; i++) {
    const a = (Math.PI / 2) + (Math.PI * i) / 5;
    const r = i % 2 === 0 ? rOut : rIn;
    pts.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  return pts;
}

/** Classic heart curve, sampled and centred. */
function heartPoints(): Point2D[] {
  const raw: Point2D[] = [];
  const n = 72;
  for (let i = 0; i < n; i++) {
    const t = (2 * Math.PI * i) / n;
    const x = 16 * Math.pow(Math.sin(t), 3);
    const y =
      13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
    raw.push([x * 6.2, y * 6.2]); // ≈ 198 mm wide
  }
  // Normalise: force CCW + centre at (0,0).
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of raw) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const ccw = raw.map(([x, y]) => [x - cx, y - cy] as Point2D);
  let area = 0;
  for (let i = 0; i < ccw.length; i++) {
    const p = ccw[i];
    const q = ccw[(i + 1) % ccw.length];
    area += p[0] * q[1] - q[0] * p[1];
  }
  if (area < 0) ccw.reverse();
  return ccw;
}

/** Built-in presets (always first in the library, in this order). */
export const S2B_BUILTIN_SHAPES: SavedShape[] = [
  {
    id: 's2b-builtin-candy',
    name: 'بوكس البونبوناية',
    points: candyBoxPoints(),
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 's2b-builtin-scalloped',
    name: 'شكل مموّج / نجمة ناعمة',
    points: scallopedPoints(),
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 's2b-builtin-star',
    name: 'نجمة خماسية',
    points: starPoints(),
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 's2b-builtin-heart',
    name: 'قلب',
    points: heartPoints(),
    builtIn: true,
    createdAt: 0,
  },
];

/* ────────────────────────────────────────────────────────────────────────── */
/*  Storage (defensive — corrupted data never crashes the studio)             */
/* ────────────────────────────────────────────────────────────────────────── */

const MAX_SHAPES = 60;
const MAX_POINTS = 4000;

function sanitizePoints(input: unknown): Point2D[] {
  if (!Array.isArray(input)) return [];
  const out: Point2D[] = [];
  for (const raw of input.slice(0, MAX_POINTS)) {
    if (!Array.isArray(raw) || raw.length < 2) continue;
    const x = Number(raw[0]);
    const y = Number(raw[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    out.push([Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]);
  }
  // Drop a repeated closing point.
  if (out.length > 1) {
    const a = out[0];
    const b = out[out.length - 1];
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6) out.pop();
  }
  return out.length >= 3 ? out : [];
}

function readUserShapes(): SavedShape[] {
  try {
    const raw = localStorage.getItem(S2B_LIBRARY_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const shapes: SavedShape[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === 'string' ? rec.id : '';
      const name = typeof rec.name === 'string' ? rec.name.slice(0, 60) : '';
      const points = sanitizePoints(rec.points);
      if (!id || !name || points.length < 3) continue;
      shapes.push({
        id,
        name,
        points,
        createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : Date.now(),
      });
    }
    return shapes;
  } catch {
    return [];
  }
}

function writeUserShapes(shapes: SavedShape[]): void {
  try {
    localStorage.setItem(S2B_LIBRARY_KEY, JSON.stringify(shapes));
  } catch {
    // Storage full / disabled — the library stays in-memory for this session.
  }
}

/** All shapes: built-ins first (fixed order), then user shapes by newest. */
export function loadShapeLibrary(): SavedShape[] {
  const user = readUserShapes().sort((a, b) => b.createdAt - a.createdAt);
  return [...S2B_BUILTIN_SHAPES, ...user];
}

export function makeShapeId(): string {
  return `s2b-shape-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/** Save a traced/custom shape under an Arabic/English name. */
export function saveShapeToLibrary(name: string, points: Point2D[]): SavedShape | null {
  const clean = sanitizePoints(points);
  const trimmed = name.trim().slice(0, 60);
  if (clean.length < 3 || !trimmed) return null;
  const shapes = readUserShapes();
  const shape: SavedShape = {
    id: makeShapeId(),
    name: trimmed,
    points: clean,
    createdAt: Date.now(),
  };
  shapes.push(shape);
  while (shapes.length > MAX_SHAPES - S2B_BUILTIN_SHAPES.length) shapes.shift();
  writeUserShapes(shapes);
  return shape;
}

/** Inline rename (user shapes only). */
export function renameShape(id: string, name: string): boolean {
  const trimmed = name.trim().slice(0, 60);
  if (!trimmed) return false;
  const shapes = readUserShapes();
  const target = shapes.find((s) => s.id === id);
  if (!target) return false; // built-ins are immutable
  target.name = trimmed;
  writeUserShapes(shapes);
  return true;
}

/** Delete a user shape (built-ins are protected). */
export function deleteShape(id: string): boolean {
  const shapes = readUserShapes();
  const next = shapes.filter((s) => s.id !== id);
  if (next.length === shapes.length) return false;
  writeUserShapes(next);
  return true;
}

export function getShapeById(id: string): SavedShape | null {
  return loadShapeLibrary().find((s) => s.id === id) ?? null;
}
