/**
 * CollageFrame properties panel — Arabic-first controls for the multi-photo
 * collage & wall-tableau generator.
 *
 * Sections:
 *   1. Presets (7 starting layouts) + overall width / border / rim sliders.
 *   2. Interactive 2D frame arranger: drag to move, corner-drag to resize,
 *      top-handle to rotate, with magnetic snapping to neighbouring frame
 *      edges/centres and to the design border. Every slider row carries a
 *      NumberField for exact typed values.
 *   3. Text / artwork: typed text (real canvas shaping incl. Arabic RTL
 *      ligatures, deterministic glyph fallback) or uploaded image/SVG traced
 *      client-side, welded to the tableau, raised as a 3D overlay, or both.
 *   4. Outer shell: auto / rectangle / circle / heart / custom uploaded
 *      silhouette (persisted in the collage template library).
 *   5. Floating-island detection with a 1-click auto-bridge weld.
 *   6. Back layer (photo pockets / solid / none), mounting (keyholes /
 *      easel stand) and the live photo-print cut-list summary.
 *   7. Saved tableaux library (save / apply / rename / delete).
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  COLLAGE_DEFAULT_BORDER,
  COLLAGE_DEFAULT_BRIDGE,
  COLLAGE_DEFAULT_POCKET_CLEARANCE,
  COLLAGE_DEFAULT_PHOTO_LIP,
  COLLAGE_DEFAULT_RIM,
  COLLAGE_DEFAULT_WIDTH,
  COLLAGE_FRAME_PRESETS,
  COLLAGE_MAX_BORDER,
  COLLAGE_MAX_FRAMES,
  COLLAGE_MIN_BORDER,
  presetSpec,
  solveCollageFrame,
  type CollageAttachmentMode,
  type CollageBackMode,
  type CollageFontId,
  type CollageFrameModel,
  type CollageFrameShape,
  type CollageFrameSpec,
  type CollageLayoutMode,
  type CollageMountStyle,
  type CollagePhotoFrame,
  type CollagePresetId,
  type CollageReliefStyle,
  type CollageShellMode,
  type CollageTextSpec,
} from '../../engine-2d/generators/collage-frame';
import { traceFileToContours } from '../../engine-2d/shape-tracer';
import { contoursWithHoles } from '../../engine-2d/text-vectorizer';
import {
  deleteCollageTemplate,
  loadCollageTemplates,
  renameCollageTemplate,
  saveCollageSilhouette,
  saveCollageTableau,
  type SavedCollageTemplate,
} from '../../services/collage-frame-library';
import { NumberField } from './NumberField';
import type { Point2D } from '../../engine-2d/types';

export type CollageFrameUiState = Omit<CollageFrameSpec, 'thickness'>;

/** Default studio state: the Memories Grid preset, untouched. */
export const COLLAGE_FRAME_DEFAULTS: CollageFrameUiState = (() => {
  const memories = presetSpec('memories_grid');
  return {
    preset: 'memories_grid',
    targetWidth: COLLAGE_DEFAULT_WIDTH,
    frameBorder: COLLAGE_DEFAULT_BORDER,
    outerShellMode: memories.outerShellMode,
    rimWidth: memories.rimWidth ?? COLLAGE_DEFAULT_RIM,
    customShell: null,
    frames: [],
    text: memories.text,
    autoBridgeDetached: true,
    bridgeWidth: COLLAGE_DEFAULT_BRIDGE,
    backLayerMode: memories.backLayerMode,
    mountingStyle: memories.mountingStyle,
    pocketClearance: COLLAGE_DEFAULT_POCKET_CLEARANCE,
    photoLip: COLLAGE_DEFAULT_PHOTO_LIP,
    scaleToWidth: true,
  };
})();

/* ────────────────────────────────────────────────────────────────────────── */
/*  Small building blocks                                                     */
/* ────────────────────────────────────────────────────────────────────────── */

interface SliderProps {
  label: string;
  unit: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
}

function Slider({ label, unit, value, min, max, step, onChange }: SliderProps) {
  return (
    <div>
      <div className="flex justify-between items-center gap-2 mb-1">
        <label className="text-slate-400 font-medium text-[11px]">{label}</label>
        <NumberField value={value} min={min} max={max} step={step} unit={unit} onChange={onChange} />
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full h-1.5 bg-[#232c3b] rounded-lg appearance-none cursor-pointer accent-orange-500"
      />
    </div>
  );
}

function Segmented<T extends string>({
  options,
  active,
  onPick,
}: {
  options: { id: T; label: string }[];
  active: T | undefined;
  onPick: (id: T) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1">
      {options.map((o) => (
        <button
          key={o.id}
          onClick={() => onPick(o.id)}
          className={`px-2 py-1 rounded-lg text-[10px] font-bold transition cursor-pointer border ${
            active === o.id
              ? 'bg-orange-500 text-white border-orange-400'
              : 'bg-[#1e2633] text-slate-300 border-[#2b3547] hover:bg-[#2b3547]'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function SectionTitle({ children, extra }: { children: React.ReactNode; extra?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between border-t border-[#232c3b] pt-2 mt-1">
      <span className="text-[11px] font-bold text-slate-300">{children}</span>
      {extra}
    </div>
  );
}

/* ── Heart path (same curve as the generator, centred at the origin) ─────── */
function heartLocal(w: number, h: number): Point2D[] {
  const raw: Point2D[] = [];
  const n = 64;
  for (let i = 0; i < n; i++) {
    const t = (2 * Math.PI * (i + 0.5)) / n;
    raw.push([16 * Math.pow(Math.sin(t), 3), 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)]);
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of raw) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const sx = w / Math.max(1e-6, maxX - minX);
  const sy = h / Math.max(1e-6, maxY - minY);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  return raw.map(([x, y]) => [(x - cx) * sx, (y - cy) * sy] as Point2D);
}

function polyToPath(points: readonly Point2D[]): string {
  return (
    points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${x.toFixed(2)} ${y.toFixed(2)}`).join(' ') + ' Z'
  );
}

/** Opening/border shape element, centred on the frame origin (design coords). */
function ShapeEl({
  shape,
  w,
  h,
  className,
}: {
  shape: CollageFrameShape;
  w: number;
  h: number;
  className: string;
}) {
  if (shape === 'circle') {
    return <ellipse cx={0} cy={0} rx={Math.max(1, w / 2)} ry={Math.max(1, h / 2)} className={className} />;
  }
  if (shape === 'heart') {
    return <path d={polyToPath(heartLocal(w, h))} className={className} />;
  }
  const rx = shape === 'rounded_rect' ? Math.min(8, Math.min(w, h) * 0.18) : 0;
  return <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={rx} className={className} />;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Interactive 2D frame arranger                                             */
/* ────────────────────────────────────────────────────────────────────────── */

type DragMode = 'move' | 'resize' | 'rotate';

interface DragState {
  mode: DragMode;
  id: string;
  start: Point2D;
  startAngle: number;
  origin: CollagePhotoFrame;
  /** Design-border snap bounds frozen at drag start (rings + rim). */
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
}

/** Magnetic snap: frame edges/centres + the design border, 3 mm attraction. */
const SNAP_MM = 3;

function applySnap(
  moved: CollagePhotoFrame,
  others: readonly CollagePhotoFrame[],
  border: number,
  bounds: { minX: number; minY: number; maxX: number; maxY: number } | null
): { cx: number; cy: number } {
  const halfW = moved.width / 2 + border;
  const halfH = moved.height / 2 + border;
  let snapDx: number | null = null;
  let snapDy: number | null = null;
  const considerX = (mine: number, target: number): void => {
    const d = target - mine;
    if (Math.abs(d) <= SNAP_MM && (snapDx === null || Math.abs(d) < Math.abs(snapDx))) snapDx = d;
  };
  const considerY = (mine: number, target: number): void => {
    const d = target - mine;
    if (Math.abs(d) <= SNAP_MM && (snapDy === null || Math.abs(d) < Math.abs(snapDy))) snapDy = d;
  };
  for (const o of others) {
    const oHalfW = o.width / 2 + border;
    const oHalfH = o.height / 2 + border;
    const oL = o.cx - oHalfW;
    const oR = o.cx + oHalfW;
    const oB = o.cy - oHalfH;
    const oT = o.cy + oHalfH;
    considerX(moved.cx - halfW, oL);
    considerX(moved.cx - halfW, oR);
    considerX(moved.cx + halfW, oL);
    considerX(moved.cx + halfW, oR);
    considerX(moved.cx, o.cx);
    considerY(moved.cy - halfH, oB);
    considerY(moved.cy - halfH, oT);
    considerY(moved.cy + halfH, oB);
    considerY(moved.cy + halfH, oT);
    considerY(moved.cy, o.cy);
  }
  if (bounds) {
    considerX(moved.cx - halfW, bounds.minX);
    considerX(moved.cx + halfW, bounds.maxX);
    considerY(moved.cy - halfH, bounds.minY);
    considerY(moved.cy + halfH, bounds.maxY);
  }
  return { cx: moved.cx + (snapDx ?? 0), cy: moved.cy + (snapDy ?? 0) };
}

function FrameArranger({
  lang,
  frames,
  border,
  rimWidth,
  shell,
  selectedId,
  onSelect,
  onEditFrame,
  onAdd,
}: {
  lang: 'ar' | 'en';
  frames: readonly CollagePhotoFrame[];
  border: number;
  rimWidth: number;
  shell: CollageShellMode | undefined;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onEditFrame: (id: string, patch: Partial<CollagePhotoFrame>) => void;
  onAdd: () => void;
}) {
  const ar = lang === 'ar';
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const [dragging, setDragging] = useState(false);

  // Content bounds (frame rings + rim) → viewBox in design coordinates.
  const view = useMemo(() => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const f of frames) {
      const hw = f.width / 2 + border;
      const hh = f.height / 2 + border;
      minX = Math.min(minX, f.cx - hw);
      maxX = Math.max(maxX, f.cx + hw);
      minY = Math.min(minY, f.cy - hh);
      maxY = Math.max(maxY, f.cy + hh);
    }
    if (!Number.isFinite(minX)) {
      minX = -100;
      minY = -100;
      maxX = 100;
      maxY = 100;
    }
    const pad = (shell && shell !== 'auto_frames' && shell !== 'custom_shape' ? rimWidth : 0) + 22;
    minX -= pad;
    minY -= pad;
    maxX += pad;
    maxY += pad;
    return {
      minX,
      minY,
      maxX,
      maxY,
      w: Math.max(40, maxX - minX),
      h: Math.max(40, maxY - minY),
    };
  }, [frames, border, rimWidth, shell]);

  const toDesign = (e: { clientX: number; clientY: number }): Point2D => {
    const svg = svgRef.current;
    if (!svg) return [0, 0];
    const ctm = svg.getScreenCTM();
    if (!ctm) return [0, 0];
    try {
      const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
      return [pt.x, -pt.y]; // viewBox space → upright design space
    } catch {
      return [0, 0];
    }
  };

  const beginDrag = (mode: DragMode, f: CollagePhotoFrame, e: React.PointerEvent): void => {
    e.stopPropagation();
    e.preventDefault();
    onSelect(f.id);
    const p = toDesign(e);
    // Freeze the design-border snap bounds at drag start so the border itself
    // cannot slide away while the frame is being dragged.
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const fr of frames) {
      const hw = fr.width / 2 + border;
      const hh = fr.height / 2 + border;
      minX = Math.min(minX, fr.cx - hw);
      maxX = Math.max(maxX, fr.cx + hw);
      minY = Math.min(minY, fr.cy - hh);
      maxY = Math.max(maxY, fr.cy + hh);
    }
    const rimPad = shell && shell !== 'auto_frames' && shell !== 'custom_shape' ? rimWidth : 0;
    if (!Number.isFinite(minX)) {
      minX = -100;
      minY = -100;
      maxX = 100;
      maxY = 100;
    }
    dragRef.current = {
      mode,
      id: f.id,
      start: p,
      startAngle: Math.atan2(p[1] - f.cy, p[0] - f.cx),
      origin: { ...f },
      bounds: { minX: minX - rimPad, minY: minY - rimPad, maxX: maxX + rimPad, maxY: maxY + rimPad },
    };
    setDragging(true);
  };

  // Window-level move/up listeners while a drag is active. The edit callback
  // is absolute (origin + total delta), so stale renders can never drift.
  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: PointerEvent): void => {
      const st = dragRef.current;
      if (!st) return;
      const p = toDesign(e);
      const o = st.origin;
      if (st.mode === 'move') {
        const dx = p[0] - st.start[0];
        const dy = p[1] - st.start[1];
        const candidate: CollagePhotoFrame = { ...o, cx: o.cx + dx, cy: o.cy + dy };
        const others = frames.filter((f) => f.id !== st.id);
        const snapped = applySnap(candidate, others, border, st.bounds);
        onEditFrame(st.id, { cx: snapped.cx, cy: snapped.cy });
      } else if (st.mode === 'resize') {
        // Corner drag projected onto the frame's local axes (rotation-aware).
        const rad = (o.rotation ?? 0) * (Math.PI / 180);
        const dx = p[0] - st.start[0];
        const dy = p[1] - st.start[1];
        const localDx = dx * Math.cos(rad) + dy * Math.sin(rad);
        const localDy = -dx * Math.sin(rad) + dy * Math.cos(rad);
        onEditFrame(st.id, {
          width: Math.max(20, Math.min(400, Math.round((o.width + 2 * localDx) * 10) / 10)),
          height: Math.max(20, Math.min(400, Math.round((o.height + 2 * localDy) * 10) / 10)),
        });
      } else {
        const ang = Math.atan2(p[1] - o.cy, p[0] - o.cx);
        let deg = (o.rotation ?? 0) + ((ang - st.startAngle) * 180) / Math.PI;
        const snapped5 = Math.round(deg / 5) * 5;
        if (Math.abs(deg - snapped5) <= 2.5) deg = snapped5;
        deg = ((deg + 540) % 360) - 180;
        onEditFrame(st.id, { rotation: Math.round(deg * 10) / 10 });
      }
    };
    const onUp = (): void => {
      dragRef.current = null;
      setDragging(false);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragging, frames, border, view.minX, view.minY, view.maxX, view.maxY, onEditFrame]);

  const sel = frames.find((f) => f.id === selectedId) ?? null;

  return (
    <div className="flex flex-col gap-1.5">
      <svg
        ref={svgRef}
        viewBox={`${view.minX} ${-view.maxY} ${view.w} ${view.h}`}
        className={`w-full h-52 rounded-lg border bg-[#0d1117] ${dragging ? 'cursor-grabbing' : ''}`}
        onPointerDown={() => onSelect(null)}
      >
        {/* Design space is y-up: mirror into the SVG's y-down viewport. */}
        <g transform="matrix(1 0 0 -1 0 0)">
          {/* design border guide */}
          <rect
            x={view.minX + 20}
            y={view.minY + 20}
            width={view.w - 40}
            height={view.h - 40}
            fill="none"
            stroke="#1e2633"
            strokeDasharray="4 4"
            strokeWidth={1.5 / Math.max(1, view.w / 260)}
          />
          {frames.map((f) => {
            const isSel = f.id === selectedId;
            return (
              <g
                key={f.id}
                transform={`translate(${f.cx} ${f.cy}) rotate(${f.rotation ?? 0})`}
                onPointerDown={(e) => beginDrag('move', f, e)}
                className="cursor-move"
              >
                {/* border ring */}
                <ShapeEl
                  shape={f.shape}
                  w={f.width + 2 * border}
                  h={f.height + 2 * border}
                  className={isSel ? 'fill-amber-500/25 stroke-amber-400' : 'fill-slate-500/15 stroke-slate-500'}
                />
                {/* photo opening */}
                <ShapeEl
                  shape={f.shape}
                  w={f.width}
                  h={f.height}
                  className="fill-[#141a23] stroke-orange-400/80"
                />
                {isSel && (
                  <>
                    {/* resize handle (bottom-right corner of the ring) */}
                    <rect
                      x={f.width / 2 + border - 4}
                      y={-(f.height / 2 + border) - 4}
                      width={8}
                      height={8}
                      className="fill-emerald-400 stroke-[#0d1117] cursor-nwse-resize"
                      onPointerDown={(e) => beginDrag('resize', f, e)}
                    />
                    {/* rotate handle (above the top edge) */}
                    <circle
                      cx={0}
                      cy={f.height / 2 + border + 12}
                      r={5}
                      className="fill-sky-400 stroke-[#0d1117] cursor-grab"
                      onPointerDown={(e) => beginDrag('rotate', f, e)}
                    />
                    <line
                      x1={0}
                      y1={f.height / 2 + border}
                      x2={0}
                      y2={f.height / 2 + border + 8}
                      className="stroke-sky-400"
                      strokeWidth={1}
                    />
                  </>
                )}
              </g>
            );
          })}
        </g>
      </svg>

      <div className="flex items-center gap-1.5 flex-wrap">
        <button
          onClick={onAdd}
          disabled={frames.length >= COLLAGE_MAX_FRAMES}
          className="px-2 py-1 rounded-lg text-[10px] font-bold bg-emerald-600/20 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-600/30 disabled:opacity-40 transition cursor-pointer"
        >
          {ar ? '+ إضافة برواز' : '+ Add frame'}
        </button>
        {sel && (
          <span className="text-[10px] text-slate-500 font-mono">
            {ar ? 'اسحب للتحريك · المقود الأخضر للحجم · الأزرق للتدوير' : 'Drag to move · green = resize · blue = rotate'}
          </span>
        )}
      </div>

      {sel && (
        <div className="grid grid-cols-2 gap-1.5 bg-[#12161f] rounded-lg border border-[#232c3b] p-2">
          <label className="flex items-center justify-between gap-1 text-[10px] text-slate-400">
            X
            <NumberField value={sel.cx} min={-800} max={800} step={1} unit="mm" onChange={(v) => onEditFrame(sel.id, { cx: v })} />
          </label>
          <label className="flex items-center justify-between gap-1 text-[10px] text-slate-400">
            Y
            <NumberField value={sel.cy} min={-800} max={800} step={1} unit="mm" onChange={(v) => onEditFrame(sel.id, { cy: v })} />
          </label>
          <label className="flex items-center justify-between gap-1 text-[10px] text-slate-400">
            {ar ? 'العرض' : 'W'}
            <NumberField value={sel.width} min={20} max={400} step={1} unit="mm" onChange={(v) => onEditFrame(sel.id, { width: v })} />
          </label>
          <label className="flex items-center justify-between gap-1 text-[10px] text-slate-400">
            {ar ? 'الارتفاع' : 'H'}
            <NumberField value={sel.height} min={20} max={400} step={1} unit="mm" onChange={(v) => onEditFrame(sel.id, { height: v })} />
          </label>
          <label className="flex items-center justify-between gap-1 text-[10px] text-slate-400">
            {ar ? 'التدوير' : 'Rot'}
            <NumberField value={sel.rotation ?? 0} min={-180} max={180} step={1} unit="°" onChange={(v) => onEditFrame(sel.id, { rotation: v })} />
          </label>
          <div className="flex items-center gap-1">
            {([
              ['rectangle', ar ? 'مستطيل' : 'Rect'],
              ['rounded_rect', ar ? 'مدور' : 'Round'],
              ['circle', ar ? 'دائرة' : 'Circle'],
              ['heart', ar ? 'قلب' : 'Heart'],
            ] as [CollageFrameShape, string][]).map(([shape, label]) => (
              <button
                key={shape}
                onClick={() => onEditFrame(sel.id, { shape })}
                className={`flex-1 px-1 py-1 rounded text-[9px] font-bold transition cursor-pointer ${
                  sel.shape === shape ? 'bg-orange-500 text-white' : 'bg-[#1e2633] text-slate-300 hover:bg-[#2b3547]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Main panel                                                                */
/* ────────────────────────────────────────────────────────────────────────── */

export function CollageFramePanel({
  lang,
  value,
  onChange,
  thickness,
}: {
  lang: 'ar' | 'en';
  value: CollageFrameUiState;
  onChange: (patch: Partial<CollageFrameUiState>) => void;
  thickness: number;
}) {
  const ar = lang === 'ar';

  const [selectedFrameId, setSelectedFrameId] = useState<string | null>(null);
  const [busyUpload, setBusyUpload] = useState<null | 'text' | 'shell'>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [templateName, setTemplateName] = useState('');
  const [libVersion, setLibVersion] = useState(0);
  const textFileRef = useRef<HTMLInputElement | null>(null);
  const shellFileRef = useRef<HTMLInputElement | null>(null);

  // Authoritative solve (metrics + islands + photo-print list + warnings).
  const model = useMemo<CollageFrameModel | null>(() => {
    try {
      return solveCollageFrame({ ...value, thickness });
    } catch {
      return null;
    }
  }, [value, thickness]);

  // Effective frames: explicit custom frames, else the solved preset frames.
  const displayFrames: CollagePhotoFrame[] = useMemo(() => {
    if (value.frames && value.frames.length > 0) return value.frames;
    return model?.spec.frames ?? [];
  }, [value.frames, model]);

  /** First edit materialises the solved preset frames into custom frames. */
  const editFrame = (id: string, patch: Partial<CollagePhotoFrame>): void => {
    if (value.frames && value.frames.length > 0) {
      onChange({ frames: value.frames.map((f) => (f.id === id ? { ...f, ...patch } : f)) });
      return;
    }
    const solved = model?.spec.frames ?? [];
    if (solved.length === 0) return;
    onChange({
      preset: 'custom',
      scaleToWidth: false,
      frames: solved.map((f) => (f.id === id ? { ...f, ...patch } : f)),
      // Keep the preset wordmark exactly as the solver resolved it (scaled).
      ...(model?.spec.text ? { text: model.spec.text } : {}),
    });
  };

  const addFrame = (): void => {
    // In an auto-layout mode the solver owns the frames: +إضافة برواز raises
    // the frame count and the active solver re-distributes them (never a frame
    // stacked blindly at (0,0)).
    if (value.layoutMode && value.layoutMode !== 'freeform') {
      const current = value.frameCount ?? displayFrames.length;
      onChange({ frameCount: Math.min(COLLAGE_MAX_FRAMES, Math.max(1, current + 1)) });
      return;
    }
    const base = value.frames && value.frames.length > 0 ? value.frames : displayFrames;
    if (base.length >= COLLAGE_MAX_FRAMES) return;
    const id = `frame-${Date.now().toString(36)}`;
    const cx = base.reduce((s, f) => s + f.cx, 0) / Math.max(1, base.length);
    const cy = base.reduce((s, f) => s + f.cy, 0) / Math.max(1, base.length);
    onChange({
      preset: 'custom',
      scaleToWidth: false,
      frames: [
        ...base.map((f) => ({ ...f })),
        { id, cx: Math.round(cx), cy: Math.round(cy), width: 100, height: 80, shape: 'rectangle', rotation: 0, flipH: false, flipV: false },
      ],
      ...(value.frames?.length ? {} : model?.spec.text ? { text: model.spec.text } : {}),
    });
    setSelectedFrameId(id);
  };

  const removeFrame = (id: string): void => {
    const base = value.frames && value.frames.length > 0 ? value.frames : displayFrames;
    onChange({
      preset: 'custom',
      scaleToWidth: false,
      frames: base.filter((f) => f.id !== id).map((f) => ({ ...f })),
      ...(value.frames?.length ? {} : model?.spec.text ? { text: model.spec.text } : {}),
    });
    setSelectedFrameId(null);
  };

  /** Preset → starting layout (frames stay implicit until the user edits). */
  const selectPreset = (id: CollagePresetId): void => {
    const spec = presetSpec(id, value.targetWidth ?? COLLAGE_DEFAULT_WIDTH, thickness);
    onChange({
      preset: id,
      targetWidth: spec.targetWidth,
      frameBorder: spec.frameBorder,
      outerShellMode: spec.outerShellMode,
      rimWidth: spec.rimWidth,
      frames: [],
      customShell: null,
      text: spec.text as CollageTextSpec,
      backLayerMode: spec.backLayerMode,
      mountingStyle: spec.mountingStyle,
      autoBridgeDetached: true,
      bridgeWidth: COLLAGE_DEFAULT_BRIDGE,
      scaleToWidth: true,
      layoutMode: 'freeform',
      frameCount: undefined,
      reliefStyle: 'flat_welded',
    });
    setSelectedFrameId(null);
  };

  /** Width slider: rescale explicit frames (and text) proportionally. */
  const setTargetWidth = (next: number): void => {
    const prev = value.targetWidth ?? COLLAGE_DEFAULT_WIDTH;
    if (value.frames && value.frames.length > 0 && prev > 0) {
      const s = next / prev;
      onChange({
        targetWidth: next,
        scaleToWidth: false,
        frames: value.frames.map((f) => ({
          ...f,
          cx: Math.round(f.cx * s * 10) / 10,
          cy: Math.round(f.cy * s * 10) / 10,
          width: Math.max(20, Math.round(f.width * s * 10) / 10),
          height: Math.max(20, Math.round(f.height * s * 10) / 10),
        })),
        text: value.text
          ? {
              ...value.text,
              cx: (value.text.cx ?? 0) * s,
              cy: (value.text.cy ?? 0) * s,
              sizeMm: (value.text.sizeMm ?? 40) * s,
              letterSpacing: (value.text.letterSpacing ?? 0) * s,
              contours: value.text.contours
                ? value.text.contours.map((c) => ({ ...c, points: c.points.map(([x, y]) => [x * s, y * s] as Point2D) }))
                : value.text.contours,
            }
          : value.text,
      });
    } else {
      onChange({ targetWidth: next, scaleToWidth: true });
    }
  };

  const patchText = (patch: Partial<CollageTextSpec>): void => {
    onChange({ text: { ...(value.text ?? { mode: 'typed' }), ...patch } });
  };

  /* ── Uploads ──────────────────────────────────────────────────────────── */

  const handleTextUpload = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    setBusyUpload('text');
    setUploadError(null);
    try {
      const res = await traceFileToContours(file, { targetWidthMm: 200, simplification: 0.35 });
      const classified = contoursWithHoles(res.contours ?? []);
      if (classified.length === 0) {
        throw new Error(ar ? 'لم يُعثر على شكل مغلق واضح في الملف.' : 'No clear closed shape found.');
      }
      patchText({
        mode: 'upload',
        contours: classified,
      });
    } catch (err) {
      setUploadError(
        ar
          ? `تعذّرت معالجة الملف: ${err instanceof Error ? err.message : 'صيغة غير مدعومة'}`
          : `Could not process file: ${err instanceof Error ? err.message : 'unsupported format'}`
      );
    } finally {
      setBusyUpload(null);
    }
  };

  const handleShellUpload = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    setBusyUpload('shell');
    setUploadError(null);
    try {
      const res = await traceFileToContours(file, { targetWidthMm: 400, simplification: 0.3 });
      const outlines = (res.contours ?? []).filter((c) => c.length >= 3);
      if (outlines.length === 0) {
        throw new Error(ar ? 'لم يُعثر على شكل خارجي مغلق.' : 'No closed outer silhouette found.');
      }
      onChange({ customShell: outlines[0], outerShellMode: 'custom_shape' });
      setTemplateName('');
    } catch (err) {
      setUploadError(
        ar
          ? `تعذّرت معالجة الشكل: ${err instanceof Error ? err.message : 'صيغة غير مدعومة'}`
          : `Could not process silhouette: ${err instanceof Error ? err.message : 'unsupported format'}`
      );
    } finally {
      setBusyUpload(null);
    }
  };

  /* ── Template library ─────────────────────────────────────────────────── */

  const tableaux = useMemo(() => loadCollageTemplates('tableau'), [libVersion]);
  const silhouettes = useMemo(() => loadCollageTemplates('silhouette'), [libVersion]);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');

  const saveCurrentTableau = (): void => {
    const name = templateName.trim() || (ar ? 'تابلو مخصص' : 'Custom tableau');
    const saved = saveCollageTableau(name, value);
    if (saved) {
      setTemplateName('');
      setLibVersion((v) => v + 1);
    }
  };

  const saveCurrentSilhouette = (): void => {
    if (!value.customShell || value.customShell.length < 3) return;
    const name = templateName.trim() || (ar ? 'شكل خارجي مخصص' : 'Custom silhouette');
    const saved = saveCollageSilhouette(name, value.customShell);
    if (saved) {
      setTemplateName('');
      setLibVersion((v) => v + 1);
    }
  };

  const applyTemplate = (tpl: SavedCollageTemplate): void => {
    if (tpl.kind === 'tableau' && tpl.spec) {
      // Strip any stray thickness key — the global Manufacturing control owns it.
      const { thickness: _strip, ...spec } = tpl.spec as Partial<CollageFrameSpec> & { thickness?: number };
      onChange(spec);
      setSelectedFrameId(null);
    } else if (tpl.kind === 'silhouette' && tpl.points && tpl.points.length >= 3) {
      onChange({ customShell: tpl.points, outerShellMode: 'custom_shape' });
    }
  };

  /* ── Derived labels ───────────────────────────────────────────────────── */

  const textMode: CollageTextSpec['mode'] = value.text?.mode ?? 'none';
  const attachment: CollageAttachmentMode = value.text?.attachmentMode ?? 'welded';
  const backMode: CollageBackMode = value.backLayerMode ?? 'photo_pockets';
  const mount: CollageMountStyle = value.mountingStyle ?? 'keyhole';
  const shellMode: CollageShellMode = value.outerShellMode ?? 'auto_frames';
  const islands = model?.metrics.islands;
  const totalPhotos = model?.metrics.photoPrints.reduce((s, p) => s + p.count, 0) ?? 0;

  return (
    <div className="bg-[#161b24] rounded-xl border border-[#232c3b] overflow-hidden">
      <div className="px-3 py-2.5 flex items-center justify-between border-b border-[#232c3b] bg-[#161c27]">
        <span className="text-xs font-bold text-orange-400">
          {ar ? 'مولد البراويز والتابلوهات — تصميم التابلو' : 'Photo Collage & Tableau — Design'}
        </span>
        <span className="text-[10px] font-mono text-slate-500">
          {model ? `${model.metrics.pieces} ${ar ? 'قطعة' : 'parts'}` : '—'}
        </span>
      </div>

      <div className="p-3 flex flex-col gap-3">
        {/* 1 ── PRESETS */}
        <div>
          <div className="text-[11px] font-bold text-slate-300 mb-1">{ar ? 'التصاميم الجاهزة' : 'Presets'}</div>
          <div className="grid grid-cols-2 gap-1">
            {COLLAGE_FRAME_PRESETS.map((p) => (
              <button
                key={p.id}
                onClick={() => selectPreset(p.id)}
                title={p.hintAr}
                className={`px-1.5 py-1.5 rounded-lg text-[10px] font-bold transition cursor-pointer border text-start ${
                  value.preset === p.id
                    ? 'bg-orange-500 text-white border-orange-400'
                    : 'bg-[#1e2633] text-slate-300 border-[#2b3547] hover:bg-[#2b3547]'
                }`}
              >
                {ar ? p.nameAr : p.nameEn}
              </button>
            ))}
          </div>
        </div>

        {/* 1b ── SMART AUTO-LAYOUT (`توزيع البراويز التلقائي`) */}
        <SectionTitle>{ar ? 'التوزيع التلقائي للبراويز' : 'Smart auto-layout'}</SectionTitle>
        <Segmented<CollageLayoutMode>
          options={[
            { id: 'around_text_rows', label: ar ? 'صفوف حول الكلمة' : 'Rows around word' },
            { id: 'staggered_diamond', label: ar ? 'متدرّج ماسي' : 'Diamond' },
            { id: 'clean_grid', label: ar ? 'شبكة منتظمة' : 'Clean grid' },
            { id: 'radial_circle', label: ar ? 'توزيع دائري' : 'Radial' },
            { id: 'packed_heart', label: ar ? 'داخل قلب' : 'Packed heart' },
            { id: 'freeform', label: ar ? 'حر يدوي' : 'Freeform' },
          ]}
          active={value.layoutMode ?? 'freeform'}
          onPick={(m) =>
            onChange({ layoutMode: m, frames: [], frameCount: value.frameCount ?? displayFrames.length })
          }
        />
        {(value.layoutMode ?? 'freeform') !== 'freeform' && (
          <div className="flex items-center justify-between gap-2 bg-[#12161f] rounded-lg border border-[#232c3b] px-2 py-1.5">
            <span className="text-[10px] text-slate-400">{ar ? 'عدد البراويز' : 'Frame count'}</span>
            <NumberField
              value={value.frameCount ?? displayFrames.length}
              min={1}
              max={COLLAGE_MAX_FRAMES}
              step={1}
              unit=""
              onChange={(v) => onChange({ frameCount: Math.round(v), frames: [] })}
            />
            <button
              onClick={() => onChange({ frames: [], frameCount: value.frameCount ?? displayFrames.length })}
              className="px-2 py-1 rounded-lg text-[10px] font-bold bg-orange-500/20 border border-orange-500/40 text-orange-300 hover:bg-orange-500/30 transition cursor-pointer"
            >
              {ar ? 'إعادة التوزيع' : 'Arrange now'}
            </button>
          </div>
        )}

        <Slider
          label={ar ? 'العرض الكلي للتابلو' : 'Overall tableau width'}
          unit="mm"
          value={value.targetWidth ?? COLLAGE_DEFAULT_WIDTH}
          min={160}
          max={1200}
          step={10}
          onChange={setTargetWidth}
        />
        <Slider
          label={ar ? 'سمك برواز الصورة' : 'Photo frame border'}
          unit="mm"
          value={value.frameBorder ?? COLLAGE_DEFAULT_BORDER}
          min={COLLAGE_MIN_BORDER}
          max={COLLAGE_MAX_BORDER}
          step={1}
          onChange={(v) => onChange({ frameBorder: v })}
        />

        {/* 2 ── FRAME ARRANGER */}
        <SectionTitle>{ar ? 'ترتيب البراويز (تفاعلي)' : 'Frame arranger (interactive)'}</SectionTitle>
        <FrameArranger
          lang={lang}
          frames={displayFrames}
          border={value.frameBorder ?? COLLAGE_DEFAULT_BORDER}
          rimWidth={value.rimWidth ?? COLLAGE_DEFAULT_RIM}
          shell={value.outerShellMode}
          selectedId={selectedFrameId}
          onSelect={setSelectedFrameId}
          onEditFrame={editFrame}
          onAdd={addFrame}
        />
        {selectedFrameId && (
          <button
            onClick={() => removeFrame(selectedFrameId)}
            className="w-full px-2 py-1.5 rounded-lg text-[10px] font-bold bg-red-600/15 border border-red-500/40 text-red-300 hover:bg-red-600/25 transition cursor-pointer"
          >
            {ar ? 'حذف البرواز المحدد' : 'Delete selected frame'}
          </button>
        )}

        {/* 3 ── TEXT / ARTWORK */}
        <SectionTitle>{ar ? 'الكلام والصور الفنية' : 'Text / artwork'}</SectionTitle>
        <Segmented<CollageTextSpec['mode']>
          options={[
            { id: 'none', label: ar ? 'بدون' : 'None' },
            { id: 'typed', label: ar ? 'كتابة' : 'Typed' },
            { id: 'upload', label: ar ? 'رفع صورة/SVG' : 'Upload' },
          ]}
          active={textMode}
          onPick={(m) => patchText({ mode: m })}
        />

        {textMode === 'typed' && (
          <>
            <input
              type="text"
              value={value.text?.text ?? ''}
              onChange={(e) => patchText({ text: e.target.value })}
              placeholder={ar ? 'اكتب الكلام… (عربي/إنجليزي)' : 'Type text… (Arabic/English)'}
              className="w-full px-3 py-1.5 bg-[#12161f] border border-[#2b3547] rounded-lg text-sm text-center font-bold text-orange-400 focus:outline-none focus:border-orange-500"
            />
            <div className="grid grid-cols-2 gap-1">
              {([
                ['bold_classic', ar ? 'كلاسيك عريض' : 'Bold classic'],
                ['arabic_naskh', ar ? 'نسخ عربي' : 'Arabic naskh'],
                ['english_bold', ar ? 'إنجليزي عريض' : 'English bold'],
                ['script', ar ? 'خط حر' : 'Script'],
              ] as [CollageFontId, string][]).map(([f, label]) => (
                <button
                  key={f}
                  onClick={() => patchText({ font: f })}
                  className={`px-1 py-1 rounded-lg text-[10px] font-bold transition cursor-pointer ${
                    (value.text?.font ?? 'bold_classic') === f
                      ? 'bg-orange-500 text-white'
                      : 'bg-[#1e2633] text-slate-300 hover:bg-[#2b3547]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <Slider
              label={ar ? 'حجم الخط' : 'Text size'}
              unit="mm"
              value={value.text?.sizeMm ?? 40}
              min={8}
              max={140}
              step={1}
              onChange={(v) => patchText({ sizeMm: v })}
            />
            <Slider
              label={ar ? 'تباعد الحروف' : 'Letter spacing'}
              unit="mm"
              value={value.text?.letterSpacing ?? 0}
              min={0}
              max={12}
              step={0.5}
              onChange={(v) => patchText({ letterSpacing: v })}
            />
            <Slider
              label={ar ? 'تسمين الحروف (لحام أأمن)' : 'Bold stroke'}
              unit="mm"
              value={value.text?.boldOffset ?? 0}
              min={0}
              max={6}
              step={0.25}
              onChange={(v) => patchText({ boldOffset: v })}
            />
          </>
        )}

        {textMode === 'upload' && (
          <div className="flex flex-col gap-1.5">
            <input
              ref={textFileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/svg+xml,.svg"
              className="hidden"
              onChange={(e) => {
                void handleTextUpload(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <button
              onClick={() => textFileRef.current?.click()}
              disabled={busyUpload === 'text'}
              className="w-full px-2 py-1.5 rounded-lg text-[10px] font-bold bg-[#1e2633] border border-[#2b3547] text-slate-200 hover:bg-[#2b3547] disabled:opacity-50 transition cursor-pointer"
            >
              {busyUpload === 'text'
                ? ar ? '… جاري التتبع' : 'Tracing…'
                : ar ? 'رفع صورة / ملف SVG للكلام' : 'Upload image / SVG artwork'}
            </button>
            {value.text?.contours && value.text.contours.length > 0 && (
              <div className="flex items-center justify-between text-[10px] text-emerald-400">
                <span>{ar ? `✓ تم تتبع ${value.text.contours.length} خط` : `✓ Traced ${value.text.contours.length} contours`}</span>
                <button
                  onClick={() => patchText({ contours: null, mode: 'none' })}
                  className="text-slate-400 hover:text-red-300 cursor-pointer"
                >
                  {ar ? 'إزالة' : 'Remove'}
                </button>
              </div>
            )}
          </div>
        )}

        {textMode !== 'none' && (
          <>
            <div>
              <div className="text-[11px] font-bold text-slate-300 mb-1">{ar ? 'طريقة التثبيت' : 'Attachment'}</div>
              <Segmented<CollageAttachmentMode>
                options={[
                  { id: 'welded', label: ar ? 'ملحوم بالوش' : 'Welded' },
                  { id: 'raised_overlay', label: ar ? 'بروز 3D' : 'Raised 3D' },
                  { id: 'welded_plus_overlay', label: ar ? 'ملحوم + بروز' : 'Welded + raised' },
                ]}
                active={attachment}
                onPick={(m) => patchText({ attachmentMode: m })}
              />
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex items-center justify-between gap-1 text-[10px] text-slate-400">
                {ar ? 'الموضع X' : 'X'}
                <NumberField value={value.text?.cx ?? 0} min={-600} max={600} step={1} unit="mm" onChange={(v) => patchText({ cx: v })} />
              </label>
              <label className="flex items-center justify-between gap-1 text-[10px] text-slate-400">
                {ar ? 'الموضع Y' : 'Y'}
                <NumberField value={value.text?.cy ?? 0} min={-600} max={600} step={1} unit="mm" onChange={(v) => patchText({ cy: v })} />
              </label>
            </div>
            <Slider
              label={ar ? 'تدوير الكلام' : 'Text rotation'}
              unit="°"
              value={value.text?.rotation ?? 0}
              min={-90}
              max={90}
              step={1}
              onChange={(v) => patchText({ rotation: v })}
            />
            <Slider
              label={ar ? 'مقياس إضافي' : 'Extra scale'}
              unit="%"
              value={value.text?.scalePercent ?? 100}
              min={20}
              max={220}
              step={5}
              onChange={(v) => patchText({ scalePercent: v })}
            />
            <button
              onClick={() => patchText({ engraveOutline: !(value.text?.engraveOutline ?? false) })}
              className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-[11px] font-bold transition cursor-pointer border ${
                value.text?.engraveOutline
                  ? 'bg-emerald-600/15 border-emerald-500/40 text-emerald-300'
                  : 'bg-[#1e2633] border-[#2b3547] text-slate-400'
              }`}
            >
              <span>{ar ? 'حفر الخط على الوش (حرق خفيف)' : 'Engrave outline on the front'}</span>
              <span>{value.text?.engraveOutline ? '✓' : '—'}</span>
            </button>
          </>
        )}

        {/* 4 ── OUTER SHELL */}
        <SectionTitle>{ar ? 'الإطار الخارجي للتابلو' : 'Outer shell'}</SectionTitle>
        <Segmented<CollageShellMode>
          options={[
            { id: 'auto_frames', label: ar ? 'بدون إطار' : 'Frames only' },
            { id: 'rectangle', label: ar ? 'مستطيل' : 'Rectangle' },
            { id: 'circle', label: ar ? 'دائري' : 'Circle' },
            { id: 'heart', label: ar ? 'قلب' : 'Heart' },
            { id: 'custom_shape', label: ar ? 'شكل مرفوع' : 'Custom' },
          ]}
          active={shellMode}
          onPick={(m) => onChange({ outerShellMode: m })}
        />
        {shellMode !== 'auto_frames' && (
          <Slider
            label={ar ? 'عرض الحافة الخارجية' : 'Rim width'}
            unit="mm"
            value={value.rimWidth ?? COLLAGE_DEFAULT_RIM}
            min={4}
            max={80}
            step={1}
            onChange={(v) => onChange({ rimWidth: v })}
          />
        )}
        <div>
          <div className="text-[11px] font-bold text-slate-300 mb-1">
            {ar ? 'مستوى التجسيم 3D' : 'Raised 3D relief'}
          </div>
          <Segmented<CollageReliefStyle>
            options={[
              { id: 'flat_welded', label: ar ? 'مسطّح ملحوم' : 'Flat welded' },
              { id: 'raised_text', label: ar ? 'كلمة بارزة 3D' : 'Raised word' },
              { id: 'full_3d_relief', label: ar ? 'تجسيم كامل' : 'Full 3D relief' },
            ]}
            active={value.reliefStyle ?? 'flat_welded'}
            onPick={(m) => onChange({ reliefStyle: m })}
          />
        </div>
        <input
          ref={shellFileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/svg+xml,.svg"
          className="hidden"
          onChange={(e) => {
            void handleShellUpload(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => shellFileRef.current?.click()}
            disabled={busyUpload === 'shell'}
            className="flex-1 px-2 py-1.5 rounded-lg text-[10px] font-bold bg-[#1e2633] border border-[#2b3547] text-slate-200 hover:bg-[#2b3547] disabled:opacity-50 transition cursor-pointer"
          >
            {busyUpload === 'shell'
              ? ar ? '… جاري التتبع' : 'Tracing…'
              : ar ? 'رفع شكل خارجي مخصص' : 'Upload custom silhouette'}
          </button>
          {value.customShell && value.customShell.length >= 3 && (
            <button
              onClick={saveCurrentSilhouette}
              className="px-2 py-1.5 rounded-lg text-[10px] font-bold bg-emerald-600/20 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-600/30 transition cursor-pointer"
              title={ar ? 'حفظ الشكل في المكتبة' : 'Save silhouette to library'}
            >
              {ar ? 'حفظ الشكل' : 'Save'}
            </button>
          )}
        </div>
        {silhouettes.length > 0 && (
          <div className="flex flex-col gap-1 max-h-28 overflow-y-auto">
            {silhouettes.map((tpl) => (
              <div key={tpl.id} className="flex items-center gap-1 bg-[#12161f] rounded-lg border border-[#232c3b] px-2 py-1">
                <button onClick={() => applyTemplate(tpl)} className="flex-1 text-start text-[10px] text-slate-200 truncate hover:text-orange-300 cursor-pointer">
                  {tpl.name}
                </button>
                <button
                  onClick={() => {
                    deleteCollageTemplate(tpl.id);
                    setLibVersion((v) => v + 1);
                  }}
                  className="text-[10px] text-slate-500 hover:text-red-400 cursor-pointer"
                  title={ar ? 'حذف' : 'Delete'}
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}

        {/* 5 ── ISLANDS / AUTO-BRIDGE */}
        <SectionTitle>{ar ? 'اتصال القطعة (اللحام)' : 'Connectivity (welding)'}</SectionTitle>
        {islands && islands.components <= 1 ? (
          <p className="text-[10px] text-emerald-400 bg-emerald-500/5 border border-emerald-500/15 rounded-lg px-2 py-1.5 leading-tight">
            {ar
              ? `✓ التابلو قطعة واحدة متصلة${islands.bridges > 0 ? ` — ${islands.bridges} جسر لحام` : ''}.`
              : `✓ One continuous piece${islands.bridges > 0 ? ` — ${islands.bridges} bridge(es)` : ''}.`}
          </p>
        ) : (
          <div className="flex flex-col gap-1.5">
            <p className="text-[10px] text-amber-400 bg-amber-500/5 border border-amber-500/15 rounded-lg px-2 py-1.5 leading-tight">
              {ar
                ? `⚠ يوجد ${islands?.components ?? '?'} جزيرة سائبة غير متصلة — لن تُقص كقطعة واحدة.`
                : `⚠ ${islands?.components ?? '?'} floating islands — the cut is not one piece.`}
            </p>
            <button
              onClick={() => onChange({ autoBridgeDetached: true })}
              className={`w-full px-2 py-1.5 rounded-lg text-[11px] font-bold transition cursor-pointer border ${
                value.autoBridgeDetached === false
                  ? 'bg-amber-500 text-slate-950 border-amber-400'
                  : 'bg-emerald-600/20 border-emerald-500/40 text-emerald-300 hover:bg-emerald-600/30'
              }`}
            >
              {ar ? 'لحام الجزر السائبة تلقائياً' : 'Auto-bridge floating islands'}
            </button>
          </div>
        )}
        <button
          onClick={() => onChange({ autoBridgeDetached: !(value.autoBridgeDetached ?? true) })}
          className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-[11px] font-bold transition cursor-pointer border ${
            value.autoBridgeDetached ?? true
              ? 'bg-emerald-600/15 border-emerald-500/40 text-emerald-300'
              : 'bg-[#1e2633] border-[#2b3547] text-slate-400'
          }`}
        >
          <span>{ar ? 'اللحام التلقائي للجزر' : 'Automatic island bridging'}</span>
          <span>{(value.autoBridgeDetached ?? true) ? '✓' : '—'}</span>
        </button>
        {(value.autoBridgeDetached ?? true) && (
          <Slider
            label={ar ? 'عرض جسر اللحام' : 'Bridge width'}
            unit="mm"
            value={value.bridgeWidth ?? COLLAGE_DEFAULT_BRIDGE}
            min={1.5}
            max={12}
            step={0.5}
            onChange={(v) => onChange({ bridgeWidth: v })}
          />
        )}

        {/* 6 ── BACK LAYER + MOUNTING */}
        <SectionTitle>{ar ? 'الظهر والتثبيت' : 'Back layer & mounting'}</SectionTitle>
        <Segmented<CollageBackMode>
          options={[
            { id: 'openwork_pockets', label: ar ? 'مفرّغ + جيوب صور' : 'Openwork pockets' },
            { id: 'openwork_front_only', label: ar ? 'وش أمامي مفرّغ' : 'Front only' },
            { id: 'contrast_solid_backer', label: ar ? 'ظهر مصمت متباين' : 'Contrast backer' },
          ]}
          active={backMode}
          onPick={(m) => onChange({ backLayerMode: m })}
        />
        {backMode === 'openwork_pockets' && (
          <Slider
            label={ar ? 'خلوص جيب الصورة' : 'Pocket clearance'}
            unit="mm"
            value={value.pocketClearance ?? COLLAGE_DEFAULT_POCKET_CLEARANCE}
            min={0}
            max={10}
            step={0.5}
            onChange={(v) => onChange({ pocketClearance: v })}
          />
        )}
        <Segmented<CollageMountStyle>
          options={[
            { id: 'keyhole', label: ar ? 'فتحات تعليق' : 'Keyholes' },
            { id: 'easel_stand', label: ar ? 'حامل مكتب' : 'Easel stand' },
            { id: 'none', label: ar ? 'بدون تثبيت' : 'None' },
          ]}
          active={mount}
          onPick={(m) => onChange({ mountingStyle: m })}
        />
        <Slider
          label={ar ? 'نتر الصورة داخل الجيب' : 'Photo lip inside pocket'}
          unit="mm"
          value={value.photoLip ?? COLLAGE_DEFAULT_PHOTO_LIP}
          min={0}
          max={12}
          step={0.5}
          onChange={(v) => onChange({ photoLip: v })}
        />

        {/* 7 ── PHOTO PRINT CUT-LIST */}
        <SectionTitle>{ar ? 'مقاسات طباعة الصور' : 'Photo print cut-list'}</SectionTitle>
        {model && model.metrics.photoPrints.length > 0 ? (
          <div className="flex flex-col gap-1">
            {model.metrics.photoPrints.map((p) => (
              <div key={`${p.width}x${p.height}`} className="flex items-center justify-between bg-[#12161f] rounded-lg border border-[#232c3b] px-2 py-1">
                <span className="text-[10px] font-mono text-sky-300">
                  {p.width} × {p.height} mm
                </span>
                <span className="text-[10px] font-bold text-slate-300">× {p.count}</span>
              </div>
            ))}
            <p className="text-[10px] text-slate-500">
              {ar ? `إجمالي الصور المطلوبة: ${totalPhotos}` : `Total photos required: ${totalPhotos}`}
            </p>
          </div>
        ) : (
          <p className="text-[10px] text-slate-500">{ar ? 'لا توجد جيوب صور في هذا التصميم.' : 'No photo pockets in this design.'}</p>
        )}

        {/* 8 ── SAVED TABLEAUX LIBRARY */}
        <SectionTitle>{ar ? 'مكتبة التابلوهات المحفوظة' : 'Saved tableaux library'}</SectionTitle>
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={templateName}
            onChange={(e) => setTemplateName(e.target.value)}
            placeholder={ar ? 'اسم التصميم…' : 'Design name…'}
            className="flex-1 px-2 py-1.5 bg-[#12161f] border border-[#2b3547] rounded-lg text-[11px] text-slate-200 focus:outline-none focus:border-orange-500"
          />
          <button
            onClick={saveCurrentTableau}
            className="px-2 py-1.5 rounded-lg text-[10px] font-bold bg-emerald-600/20 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-600/30 transition cursor-pointer"
          >
            {ar ? 'حفظ' : 'Save'}
          </button>
        </div>
        {tableaux.length > 0 && (
          <div className="flex flex-col gap-1 max-h-40 overflow-y-auto">
            {tableaux.map((tpl) => (
              <div key={tpl.id} className="flex items-center gap-1 bg-[#12161f] rounded-lg border border-[#232c3b] px-2 py-1">
                {renamingId === tpl.id ? (
                  <>
                    <input
                      autoFocus
                      value={renameText}
                      onChange={(e) => setRenameText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          if (renameCollageTemplate(tpl.id, renameText)) setLibVersion((v) => v + 1);
                          setRenamingId(null);
                        }
                        if (e.key === 'Escape') setRenamingId(null);
                      }}
                      className="flex-1 px-1.5 py-0.5 bg-[#0d1117] border border-[#2b3547] rounded text-[10px] text-slate-200 focus:outline-none"
                    />
                    <button
                      onClick={() => {
                        if (renameCollageTemplate(tpl.id, renameText)) setLibVersion((v) => v + 1);
                        setRenamingId(null);
                      }}
                      className="text-[10px] text-emerald-400 cursor-pointer"
                    >
                      ✓
                    </button>
                  </>
                ) : (
                  <>
                    <button onClick={() => applyTemplate(tpl)} className="flex-1 text-start text-[10px] text-slate-200 truncate hover:text-orange-300 cursor-pointer" title={ar ? 'استيراد التصميم' : 'Apply template'}>
                      {tpl.name}
                    </button>
                    <button
                      onClick={() => {
                        setRenamingId(tpl.id);
                        setRenameText(tpl.name);
                      }}
                      className="text-[10px] text-slate-500 hover:text-sky-300 cursor-pointer"
                      title={ar ? 'إعادة تسمية' : 'Rename'}
                    >
                      ✎
                    </button>
                    <button
                      onClick={() => {
                        deleteCollageTemplate(tpl.id);
                        setLibVersion((v) => v + 1);
                      }}
                      className="text-[10px] text-slate-500 hover:text-red-400 cursor-pointer"
                      title={ar ? 'حذف' : 'Delete'}
                    >
                      ✕
                    </button>
                  </>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Warnings */}
        {model && model.warnings.length > 0 && (
          <div className="flex flex-col gap-1">
            {model.warnings.slice(0, 3).map((w, i) => (
              <p key={i} className="text-[10px] text-amber-400/90 bg-amber-500/5 border border-amber-500/15 rounded-lg px-2 py-1 leading-tight">
                {w}
              </p>
            ))}
          </div>
        )}
        {uploadError && (
          <p className="text-[10px] text-red-400 bg-red-500/5 border border-red-500/15 rounded-lg px-2 py-1 leading-tight">{uploadError}</p>
        )}
      </div>
    </div>
  );
}
