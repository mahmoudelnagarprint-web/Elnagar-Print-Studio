/**
 * Elnagar Print Laser Studio — CollageFrame Saved Templates Library
 * ==================================================================
 * Persistent (localStorage `elnagar_collage_templates`) library for the
 * CollageFrame generator. Two record kinds live side by side:
 *
 *   • `tableau`   — a complete CollageFrameSpec (frames layout, typed/uploaded
 *     text, outer shell, back layer, mounting, photo lip…) saved under an
 *     Arabic/English name and restored with one click.
 *   • `silhouette` — a traced outer-shell polygon (CCW, centred (0,0), mm)
 *     uploaded once and reusable as the custom tableau border.
 *
 * Pure service — no React, safe to import from tests. Defensive parsing: a
 * corrupted store never crashes the studio.
 */

import type { Point2D } from '../engine-2d/types';
import type { CollageFrameSpec } from '../engine-2d/generators/collage-frame';

export const COLLAGE_LIBRARY_KEY = 'elnagar_collage_templates';

export type CollageTemplateKind = 'tableau' | 'silhouette';

export interface SavedCollageTemplate {
  id: string;
  name: string;
  kind: CollageTemplateKind;
  /** Full tableau specification (kind === 'tableau'). */
  spec?: Partial<CollageFrameSpec>;
  /** Outer silhouette polygon, CCW, centred (0,0) (kind === 'silhouette'). */
  points?: Point2D[];
  createdAt: number;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Storage (defensive — corrupted data never crashes the studio)             */
/* ────────────────────────────────────────────────────────────────────────── */

const MAX_TEMPLATES = 60;
const MAX_POINTS = 4000;
const MAX_SPEC_JSON = 900_000; // ≈ 0.9 MB safety cap per record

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

/** Best-effort validation of a stored CollageFrameSpec (plain JSON object). */
function sanitizeSpec(input: unknown): Partial<CollageFrameSpec> | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  try {
    const json = JSON.stringify(input);
    if (!json || json.length > MAX_SPEC_JSON) return undefined;
    const spec = input as Partial<CollageFrameSpec>;
    const frames = Array.isArray(spec.frames)
      ? spec.frames
          .filter((f) => f && typeof f === 'object')
          .slice(0, 40)
          .map((f, i) => ({
            id: typeof f.id === 'string' && f.id ? f.id : `frame-${i + 1}`,
            cx: Number(f.cx) || 0,
            cy: Number(f.cy) || 0,
            width: Math.min(400, Math.max(20, Number(f.width) || 100)),
            height: Math.min(400, Math.max(20, Number(f.height) || 100)),
            shape: (['rectangle', 'rounded_rect', 'circle', 'heart'] as const).includes(
              f.shape as 'rectangle'
            )
              ? (f.shape as 'rectangle')
              : ('rectangle' as const),
            rotation: Number.isFinite(f.rotation) ? Number(f.rotation) : 0,
          }))
      : undefined;
    return {
      preset: typeof spec.preset === 'string' ? spec.preset : 'custom',
      targetWidth: Math.min(1600, Math.max(160, Number(spec.targetWidth) || 520)),
      frameBorder: Math.min(35, Math.max(6, Number(spec.frameBorder) || 16)),
      outerShellMode: typeof spec.outerShellMode === 'string' ? spec.outerShellMode : 'auto_frames',
      rimWidth: Math.min(80, Math.max(4, Number(spec.rimWidth) || 14)),
      frames,
      text:
        spec.text && typeof spec.text === 'object'
          ? {
              ...spec.text,
              contours: Array.isArray(spec.text.contours) ? spec.text.contours : null,
            }
          : undefined,
      autoBridgeDetached: spec.autoBridgeDetached !== false,
      bridgeWidth: Math.min(12, Math.max(1.5, Number(spec.bridgeWidth) || 4)),
      backLayerMode: typeof spec.backLayerMode === 'string' ? spec.backLayerMode : 'photo_pockets',
      mountingStyle: typeof spec.mountingStyle === 'string' ? spec.mountingStyle : 'keyhole',
      pocketClearance: Math.min(10, Math.max(0, Number(spec.pocketClearance) || 3.5)),
      photoLip: Math.min(12, Math.max(0, Number(spec.photoLip) || 3)),
    } as Partial<CollageFrameSpec>;
  } catch {
    return undefined;
  }
}

function readTemplates(): SavedCollageTemplate[] {
  try {
    const raw = localStorage.getItem(COLLAGE_LIBRARY_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const templates: SavedCollageTemplate[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === 'string' ? rec.id : '';
      const name = typeof rec.name === 'string' ? rec.name.slice(0, 60) : '';
      const kind: CollageTemplateKind = rec.kind === 'silhouette' ? 'silhouette' : 'tableau';
      if (!id || !name) continue;
      if (kind === 'silhouette') {
        const points = sanitizePoints(rec.points);
        if (points.length < 3) continue;
        templates.push({ id, name, kind, points, createdAt: Number(rec.createdAt) || Date.now() });
      } else {
        const spec = sanitizeSpec(rec.spec);
        if (!spec) continue;
        templates.push({ id, name, kind, spec, createdAt: Number(rec.createdAt) || Date.now() });
      }
    }
    return templates;
  } catch {
    return [];
  }
}

function writeTemplates(templates: SavedCollageTemplate[]): void {
  try {
    localStorage.setItem(COLLAGE_LIBRARY_KEY, JSON.stringify(templates));
  } catch {
    // Storage full / disabled — the library stays in-memory for this session.
  }
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Public API                                                                */
/* ────────────────────────────────────────────────────────────────────────── */

/** All saved templates (tableaux + silhouettes), newest first. */
export function loadCollageLibrary(): SavedCollageTemplate[] {
  return readTemplates().sort((a, b) => b.createdAt - a.createdAt);
}

export function loadCollageTemplates(kind: CollageTemplateKind): SavedCollageTemplate[] {
  return loadCollageLibrary().filter((t) => t.kind === kind);
}

export function makeCollageTemplateId(): string {
  return `cf-tpl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/** Save a complete tableau spec under a name (deduplicated by name). */
export function saveCollageTableau(name: string, spec: Partial<CollageFrameSpec>): SavedCollageTemplate | null {
  const trimmed = name.trim().slice(0, 60);
  const clean = sanitizeSpec(spec);
  if (!trimmed || !clean) return null;
  const templates = readTemplates();
  const existing = templates.find((t) => t.kind === 'tableau' && t.name === trimmed);
  const record: SavedCollageTemplate = {
    id: existing?.id ?? makeCollageTemplateId(),
    name: trimmed,
    kind: 'tableau',
    spec: clean,
    createdAt: existing?.createdAt ?? Date.now(),
  };
  writeTemplates([...templates.filter((t) => t.id !== record.id), record]);
  return record;
}

/** Save a traced outer-shell silhouette under a name (deduplicated by name). */
export function saveCollageSilhouette(name: string, points: Point2D[]): SavedCollageTemplate | null {
  const trimmed = name.trim().slice(0, 60);
  const clean = sanitizePoints(points);
  if (!trimmed || clean.length < 3) return null;
  const templates = readTemplates();
  const existing = templates.find((t) => t.kind === 'silhouette' && t.name === trimmed);
  const record: SavedCollageTemplate = {
    id: existing?.id ?? makeCollageTemplateId(),
    name: trimmed,
    kind: 'silhouette',
    points: clean,
    createdAt: existing?.createdAt ?? Date.now(),
  };
  writeTemplates([...templates.filter((t) => t.id !== record.id), record]);
  return record;
}

/** Inline rename (any user record). */
export function renameCollageTemplate(id: string, name: string): boolean {
  const trimmed = name.trim().slice(0, 60);
  if (!trimmed) return false;
  const templates = readTemplates();
  const target = templates.find((t) => t.id === id);
  if (!target) return false;
  target.name = trimmed;
  writeTemplates(templates);
  return true;
}

/** Delete a saved template. */
export function deleteCollageTemplate(id: string): boolean {
  const templates = readTemplates();
  const next = templates.filter((t) => t.id !== id);
  if (next.length === templates.length) return false;
  writeTemplates(next);
  return true;
}

export function getCollageTemplateById(id: string): SavedCollageTemplate | null {
  return readTemplates().find((t) => t.id === id) ?? null;
}
