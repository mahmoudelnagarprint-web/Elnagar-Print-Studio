/**
 * Elnagar Print Laser Studio - 2D Flat Layout View
 * High-performance 2D canvas with pan/zoom, layer filtering, and sheet nesting.
 *
 * Two rendering modes:
 *  - Native generators: Part2D contours drawn directly on canvas.
 *  - Python-engine generators: the exact raw SVG is rendered verbatim inside a
 *    pan/zoom CAD viewport with a millimetre grid and rulers. The legacy SVG
 *    parser is never used for display.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Part2D, LaserLayerType, JointRect } from '../../engine-2d/types';
import { rectPolygon } from '../../engine-2d/joinery-engine';
import { isCuttablePart } from '../../engine-2d/svg-export-engine';
import {
  PX_PER_MM,
  formatMm,
  getSvgSizeMm,
  sanitizeSvgMarkup,
} from '../../engine-2d/raw-svg';

export interface Flat2DViewProps {
  parts: Part2D[];
  selectedPartId?: string | null;
  onSelectPart?: (id: string | null) => void;
  sheetW?: number;  // optional sheet mode for nesting preview
  sheetH?: number;
  /** Exact unmodified SVG from the Python engine. Takes over the viewport. */
  rawSvg?: string | null;
  /**
   * Live joinery inspector (default OFF). When ON, every `JointRecord` of every
   * generated part is drawn on top of the part geometry: male tab rects in
   * emerald (amber when clamped/warning), female slots in cyan, with small
   * `12.0×2.6` dimension callouts at high zoom or on hover.
   */
  showJoinery?: boolean;
  /** One-click toggle rendered in the 2D toolbar (optional). */
  onToggleJoinery?: () => void;
}

/** Screen-space hit box for one drawn joint rect (used for hover callouts). */
interface JointHitBox {
  key: string;
  cx: number;
  cy: number;
  hw: number;
  hh: number;
  label: string;
  color: string;
  kind: 'male' | 'female';
}

export const Flat2DView: React.FC<Flat2DViewProps> = ({
  parts,
  selectedPartId,
  onSelectPart,
  sheetW = 600,
  sheetH = 400,
  rawSvg = null,
  showJoinery = false,
  onToggleJoinery
}) => {
  // 3D-visual-only helpers (renderOnly / meta.previewOnly) are never drawn here.
  // Hook first: this component early-returns for the raw-SVG engine mode.
  const cuttableParts = useMemo(() => parts.filter(isCuttablePart), [parts]);
  if (rawSvg) {
    return <RawSvgFlatView rawSvg={rawSvg} />;
  }
  return (
    <PartsFlatView
      parts={cuttableParts}
      selectedPartId={selectedPartId}
      onSelectPart={onSelectPart}
      sheetW={sheetW}
      sheetH={sheetH}
      showJoinery={showJoinery}
      onToggleJoinery={onToggleJoinery}
    />
  );
};

/* ────────────────────────────────────────────────────────────────────────── */
/*  Native parts view (unchanged geometry pipeline)                           */
/* ────────────────────────────────────────────────────────────────────────── */

const PartsFlatView: React.FC<Omit<Flat2DViewProps, 'rawSvg'>> = ({
  parts,
  selectedPartId,
  onSelectPart,
  sheetW = 600,
  sheetH = 400,
  showJoinery = false,
  onToggleJoinery
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [layerFilter, setLayerFilter] = useState<LaserLayerType | 'all'>('all');
  /** Joint rect under the cursor (screen-space hit test against the last draw). */
  const [hoverJoint, setHoverJoint] = useState<string | null>(null);
  const jointHitsRef = useRef<JointHitBox[]>([]);
  const isDragging = useRef(false);
  const lastPos = useRef({ x: 0, y: 0 });

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = container.clientWidth * dpr;
    canvas.height = container.clientHeight * dpr;

    ctx.scale(dpr, dpr);
    const W = container.clientWidth;
    const H = container.clientHeight;

    ctx.clearRect(0, 0, W, H);

    // Background
    ctx.fillStyle = '#0d1117';
    ctx.fillRect(0, 0, W, H);

    // Grid
    ctx.strokeStyle = '#1e2633';
    ctx.lineWidth = 1;
    const gridSize = 40 * zoom;
    const offsetX = (pan.x % gridSize);
    const offsetY = (pan.y % gridSize);
    for (let x = offsetX; x < W; x += gridSize) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
    }
    for (let y = offsetY; y < H; y += gridSize) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }

    if (!parts || parts.length === 0) {
      jointHitsRef.current = [];
      return;
    }

    const scale = zoom;

    // Compute total bounds for auto-fit
    const GAP_MM = 24;
    let totalW = 0, maxH = 0;
    parts.forEach((p) => {
      totalW += p.bounds.width + GAP_MM;
      if (p.bounds.height > maxH) maxH = p.bounds.height;
    });

    const fitScale = Math.min((W - 60) / totalW, (H - 60) / maxH, 2.0);
    const useScale = scale * fitScale;

    const startX = (W - totalW * useScale) / 2 + pan.x;
    let curX = startX;
    const startY = (H - maxH * useScale) / 2 + pan.y;

    // Live joinery inspector bookkeeping for this redraw.
    const jointHits: JointHitBox[] = [];
    const jointCallouts: JointHitBox[] = [];

    parts.forEach((part) => {
      const isSelected = part.id === selectedPartId;

      // Layer filter
      const hasCut = part.contours.some((c) => c.layer === 'cut' || !c.layer);
      const hasScore = part.contours.some((c) => c.layer === 'score');
      const hasEngrave = part.contours.some((c) => c.layer === 'engrave');

      if (layerFilter !== 'all') {
        if (layerFilter === 'cut' && !hasCut) return;
        if (layerFilter === 'score' && !hasScore) return;
        if (layerFilter === 'engrave' && !hasEngrave) return;
      }

      ctx.save();
      // CAD geometry is Y-up (0 at the bottom); the canvas is Y-down. Flip the
      // axis so asymmetric parts (channel letters) render upright instead of
      // mirrored — symmetric box panels hid this for a long time.
      ctx.translate(curX, startY + part.bounds.maxY * useScale);
      ctx.scale(useScale, -useScale);

      ctx.fillStyle = isSelected ? 'rgba(249,115,22,0.15)' : 'rgba(210,166,121,0.08)';

      // Fill outer contours with inner holes excluded (even-odd).
      const fillPath = new Path2D();
      for (const contour of part.contours) {
        const pts = contour.points;
        if (pts.length < 2) continue;
        fillPath.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) fillPath.lineTo(pts[i][0], pts[i][1]);
        if (contour.closed) fillPath.closePath();
      }
      ctx.fill(fillPath, 'evenodd');

      for (const contour of part.contours) {
        const pts = contour.points;
        if (pts.length < 2) continue;

        // Determine stroke color by layer
        let strokeColor = '#ef4444';
        if (contour.layer === 'score') strokeColor = '#0099ff';
        else if (contour.layer === 'engrave') strokeColor = '#666';

        const strokePath = new Path2D();
        strokePath.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) strokePath.lineTo(pts[i][0], pts[i][1]);
        if (contour.closed) strokePath.closePath();
        ctx.strokeStyle = isSelected ? '#f97316' : strokeColor;
        ctx.lineWidth = (isSelected ? 2.0 : 1.2) / useScale;
        ctx.stroke(strokePath);
      }

      // ── LIVE JOINERY INSPECTOR (opt-in, default OFF) ──────────────────
      // Draws the REAL `JointRecord` rects on top of the part geometry using
      // the exact same transform as the contours above:
      //   translate(curX, startY + maxY·s) · scale(s, −s)
      // so each rect lands on the physical panel it belongs to. Male tabs are
      // emerald (amber when the record is clamped/warning), female slots cyan.
      if (showJoinery && part.joints && part.joints.length > 0) {
        ctx.save();
        // Keep every marker strictly inside the physical part outline.
        ctx.clip(fillPath, 'evenodd');
        for (const record of part.joints) {
          const roles: Array<{
            rect: JointRect;
            color: string;
            kind: 'male' | 'female';
          }> = [];
          // A record lives on BOTH parts; only draw the rect that belongs to
          // this part's own local frame.
          if (record.malePartId === part.id && record.maleRect) {
            roles.push({
              rect: record.maleRect,
              color: record.status === 'ok' ? '#34d399' : '#fbbf24',
              kind: 'male',
            });
          }
          if (record.femalePartId === part.id && record.femaleRect) {
            roles.push({ rect: record.femaleRect, color: '#22d3ee', kind: 'female' });
          }

          for (const role of roles) {
            const poly = rectPolygon(role.rect);
            const path = new Path2D();
            path.moveTo(poly[0][0], poly[0][1]);
            for (let i = 1; i < poly.length; i++) path.lineTo(poly[i][0], poly[i][1]);
            path.closePath();

            ctx.fillStyle = `${role.color}33`;
            ctx.fill(path, 'evenodd');
            ctx.strokeStyle = role.color;
            ctx.lineWidth = (hoverJoint === `${part.id}:${record.id}:${role.kind}` ? 2.4 : 1.5) / useScale;
            ctx.stroke(path);

            // Screen-space hit box + dimension label for this rect.
            const localCx = role.rect.x + role.rect.w / 2;
            const localCy = role.rect.y + role.rect.h / 2;
            const hit: JointHitBox = {
              key: `${part.id}:${record.id}:${role.kind}`,
              cx: curX + localCx * useScale,
              cy: startY + (part.bounds.maxY - localCy) * useScale,
              hw: Math.abs(role.rect.w) * useScale / 2,
              hh: Math.abs(role.rect.h) * useScale / 2,
              label:
                role.kind === 'male'
                  ? `${record.tabWidth.toFixed(1)}×${record.tabDepth.toFixed(1)}`
                  : `${record.slotWidth.toFixed(1)}×${record.slotDepth.toFixed(1)}`,
              color: role.color,
              kind: role.kind,
            };
            jointHits.push(hit);
            // Dimension callouts only when the marker is big enough on screen
            // (≥ 26 px wide) or when the cursor hovers it.
            if (Math.abs(role.rect.w) * useScale >= 26 || hoverJoint === hit.key) {
              jointCallouts.push(hit);
            }
          }
        }
        ctx.restore();
      }

      ctx.restore();

      // Label — two short lines, clipped to this part's column so labels never
      // collide with a neighbouring part.
      const colW = (part.bounds.width + GAP_MM) * useScale;
      const labelTop = startY + part.bounds.height * useScale + 4;
      ctx.save();
      ctx.beginPath();
      ctx.rect(curX, labelTop, Math.max(colW - 3, 8), 34);
      ctx.clip();
      ctx.fillStyle = isSelected ? '#f97316' : '#94a3b8';
      ctx.font = '11px Cairo, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(part.nameAr || part.name || part.id, curX + 2, labelTop + 11);
      ctx.fillStyle = isSelected ? '#fdba74' : '#64748b';
      ctx.fillText(
        `${Math.round(part.bounds.width)}×${Math.round(part.bounds.height)} mm`,
        curX + 2,
        labelTop + 23
      );
      ctx.restore();

      curX += (part.bounds.width + GAP_MM) * useScale;
    });

    // Cache the hit boxes for the hover test, then draw the dimension callouts
    // in SCREEN space (the part transform flips Y, so text must be drawn after
    // restoring it).
    jointHitsRef.current = jointHits;
    if (jointCallouts.length > 0) {
      ctx.save();
      ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const callout of jointCallouts) {
        const text = callout.label;
        const textW = ctx.measureText(text).width;
        const bx = callout.cx - textW / 2 - 3;
        const by = callout.cy - callout.hh - 15;
        ctx.fillStyle = 'rgba(9,13,19,0.9)';
        ctx.fillRect(bx, by, textW + 6, 12);
        ctx.strokeStyle = callout.color;
        ctx.lineWidth = 1;
        ctx.strokeRect(bx, by, textW + 6, 12);
        ctx.fillStyle = callout.color;
        ctx.fillText(text, callout.cx, by + 6.5);
      }
      ctx.restore();
    }
  }, [parts, selectedPartId, zoom, pan, layerFilter, showJoinery, hoverJoint]);

  const onWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? 0.9 : 1.1;
    setZoom((z) => Math.min(Math.max(z * delta, 0.1), 10));
  };

  const onMouseDown = (e: React.MouseEvent) => {
    isDragging.current = true;
    lastPos.current = { x: e.clientX, y: e.clientY };
  };

  const onMouseMove = (e: React.MouseEvent) => {
    if (isDragging.current) {
      setPan((p) => ({
        x: p.x + (e.clientX - lastPos.current.x),
        y: p.y + (e.clientY - lastPos.current.y)
      }));
      lastPos.current = { x: e.clientX, y: e.clientY };
      return;
    }
    // Hover highlight for the live joinery inspector callouts.
    if (!showJoinery) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const hit = jointHitsRef.current.find(
      (h) => Math.abs(x - h.cx) <= h.hw + 3 && Math.abs(y - h.cy) <= h.hh + 3
    );
    setHoverJoint(hit ? hit.key : null);
  };

  const onMouseUp = () => { isDragging.current = false; };

  const onMouseLeave = () => {
    isDragging.current = false;
    if (showJoinery) setHoverJoint(null);
  };

  return (
    <div className="w-full h-full relative bg-[#090d13] flex flex-col">
      {/* Toolbar */}
      <div className="flex items-center gap-2 px-3 py-1.5 bg-[#141a23] border-b border-[#21262d] shrink-0">
        {/* Zoom */}
        <button onClick={() => setZoom((z) => Math.min(z * 1.2, 10))} className="px-2 py-1 bg-[#1e2633] hover:bg-[#2b3547] rounded text-slate-300 text-xs font-bold cursor-pointer">+</button>
        <button onClick={() => setZoom((z) => Math.max(z * 0.8, 0.1))} className="px-2 py-1 bg-[#1e2633] hover:bg-[#2b3547] rounded text-slate-300 text-xs font-bold cursor-pointer">−</button>
        <button onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }} className="px-2 py-1 bg-[#1e2633] hover:bg-[#2b3547] rounded text-slate-300 text-xs font-bold cursor-pointer">Reset</button>
        <span className="text-[10px] text-slate-500 font-mono">{Math.round(zoom * 100)}%</span>

        <div className="w-px h-5 bg-[#2b3547]" />

        {/* Layer filter */}
        <span className="text-[10px] text-slate-400">Layer:</span>
        {(['all', 'cut', 'score', 'engrave'] as const).map((l) => (
          <button
            key={l}
            onClick={() => setLayerFilter(l)}
            className={`px-2 py-0.5 rounded text-[10px] font-bold cursor-pointer ${
              layerFilter === l
                ? l === 'cut' ? 'bg-red-600 text-white' : l === 'score' ? 'bg-blue-600 text-white' : l === 'engrave' ? 'bg-gray-600 text-white' : 'bg-orange-500 text-white'
                : 'bg-[#1e2633] text-slate-300'
            }`}
          >
            {l === 'all' ? 'All' : l.toUpperCase()}
          </button>
        ))}

        <div className="w-px h-5 bg-[#2b3547]" />

        {/* Live joinery inspector toggle (2D toolbar) */}
        {onToggleJoinery && (
          <button
            onClick={onToggleJoinery}
            aria-pressed={showJoinery}
            title="إبراز التعشيقات (Inspector) — لسان/فتحة على القطع"
            className={`px-2 py-1 rounded text-[10px] font-bold cursor-pointer border transition ${
              showJoinery
                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                : 'bg-[#1e2633] text-slate-300 border-transparent hover:bg-[#2b3547]'
            }`}
          >
            إبراز التعشيقات
          </button>
        )}

        <div className="w-px h-5 bg-[#2b3547]" />

        {/* Bed size */}
        <span className="text-[10px] text-slate-500 font-mono">Bed: {sheetW}×{sheetH} mm</span>
      </div>

      {/* Canvas */}
      <div
        ref={containerRef}
        className="flex-1 overflow-hidden cursor-grab active:cursor-grabbing"
        onWheel={onWheel}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
        onMouseLeave={onMouseLeave}
      >
        <canvas ref={canvasRef} className="w-full h-full" />
      </div>
    </div>
  );
};

/* ────────────────────────────────────────────────────────────────────────── */
/*  Raw engine SVG viewport — exact, unmodified, 1:1 millimetres             */
/* ────────────────────────────────────────────────────────────────────────── */

const RULER = 24;

function chooseGridStep(scalePxPerMm: number): number {
  const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500];
  for (const s of steps) {
    if (s * scalePxPerMm >= 34) return s;
  }
  return 1000;
}

const RawSvgFlatView: React.FC<{ rawSvg: string }> = ({ rawSvg }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [viewport, setViewport] = useState({ w: 0, h: 0 });
  const [scale, setScale] = useState(PX_PER_MM); // screen px per millimetre
  const [origin, setOrigin] = useState({ x: 0, y: 0 }); // content-area px
  const [cursorMm, setCursorMm] = useState<{ x: number; y: number } | null>(null);
  const dragRef = useRef<{ active: boolean; x: number; y: number }>({ active: false, x: 0, y: 0 });
  const fittedRef = useRef(false);

  const sheet = useMemo(() => getSvgSizeMm(rawSvg), [rawSvg]);
  const markup = useMemo(() => sanitizeSvgMarkup(rawSvg), [rawSvg]);

  // Track viewport size
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      setViewport({ w: el.clientWidth, h: el.clientHeight });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fitToScreen = () => {
    const cw = Math.max(viewport.w - RULER - 32, 40);
    const ch = Math.max(viewport.h - RULER - 32, 40);
    const s = Math.min(cw / Math.max(sheet.width, 1), ch / Math.max(sheet.height, 1));
    setScale(s);
    setOrigin({
      x: (viewport.w - RULER - sheet.width * s) / 2,
      y: (viewport.h - RULER - sheet.height * s) / 2,
    });
  };

  // Auto-fit whenever the sheet or the viewport changes (new generator, resize)
  useEffect(() => {
    if (viewport.w < 20 || viewport.h < 20) return;
    fittedRef.current = false;
    fitToScreen();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheet.width, sheet.height, viewport.w, viewport.h, rawSvg]);

  // Draw millimetre grid + rulers
  useEffect(() => {
    const canvas = canvasRef.current;
    const el = containerRef.current;
    if (!canvas || !el || viewport.w < 1) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.floor(viewport.w * dpr));
    canvas.height = Math.max(1, Math.floor(viewport.h * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const W = viewport.w;
    const H = viewport.h;

    // Dark CAD background
    ctx.fillStyle = '#0d1117';
    ctx.fillRect(0, 0, W, H);

    // Sheet paper (light, so the engine's black cut lines are visible)
    const px = RULER + origin.x;
    const py = RULER + origin.y;
    const pw = sheet.width * scale;
    const ph = sheet.height * scale;

    ctx.save();
    ctx.beginPath();
    ctx.rect(RULER, RULER, W - RULER, H - RULER);
    ctx.clip();

    ctx.fillStyle = '#fbf8f1';
    ctx.fillRect(px, py, pw, ph);

    // Millimetre grid — clipped to the paper rectangle so no line escapes the sheet
    const major = chooseGridStep(scale);
    const minor = major / 5;
    const drawGrid = (step: number, color: string, lineWidth: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.beginPath();
      const startX = Math.ceil(-origin.x / (step * scale)) * step;
      for (let mm = startX; mm * scale + origin.x <= W - RULER + step * scale; mm += step) {
        const x = RULER + origin.x + mm * scale;
        if (x < RULER) continue;
        ctx.moveTo(Math.round(x) + 0.5, py);
        ctx.lineTo(Math.round(x) + 0.5, py + ph);
      }
      const startY = Math.ceil(-origin.y / (step * scale)) * step;
      for (let mm = startY; mm * scale + origin.y <= H - RULER + step * scale; mm += step) {
        const y = RULER + origin.y + mm * scale;
        if (y < RULER) continue;
        ctx.moveTo(px, Math.round(y) + 0.5);
        ctx.lineTo(px + pw, Math.round(y) + 0.5);
      }
      ctx.stroke();
    };
    ctx.save();
    ctx.beginPath();
    ctx.rect(px, py, pw, ph);
    ctx.clip();
    drawGrid(minor, '#e7e0d3', 0.5);
    drawGrid(major, '#d5cbb8', 0.8);
    ctx.restore();

    // Sheet border
    ctx.strokeStyle = '#c8bda9';
    ctx.lineWidth = 1;
    ctx.strokeRect(px + 0.5, py + 0.5, pw, ph);
    ctx.restore();

    // Rulers
    ctx.fillStyle = '#141a23';
    ctx.fillRect(0, 0, W, RULER);
    ctx.fillRect(0, 0, RULER, H);
    ctx.strokeStyle = '#2b3547';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, RULER + 0.5);
    ctx.lineTo(W, RULER + 0.5);
    ctx.moveTo(RULER + 0.5, 0);
    ctx.lineTo(RULER + 0.5, H);
    ctx.stroke();

    ctx.fillStyle = '#94a3b8';
    ctx.font = '9px JetBrains Mono, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    ctx.save();
    ctx.beginPath();
    ctx.rect(RULER, RULER, W - RULER, H - RULER);
    ctx.clip();

    // X ruler ticks/labels
    const tickStartX = Math.ceil(-origin.x / (major * scale)) * major;
    for (let mm = tickStartX; mm * scale + origin.x <= W - RULER + major * scale; mm += major) {
      const x = RULER + origin.x + mm * scale;
      if (x >= RULER - 1 && x <= W) {
        ctx.strokeStyle = '#3d4a5c';
        ctx.beginPath();
        ctx.moveTo(Math.round(x) + 0.5, RULER - 7);
        ctx.lineTo(Math.round(x) + 0.5, RULER);
        ctx.stroke();
        ctx.fillText(formatMm(mm, 0), x + 3, RULER / 2 + 1);
      }
    }

    // Y ruler ticks/labels
    const tickStartY = Math.ceil(-origin.y / (major * scale)) * major;
    for (let mm = tickStartY; mm * scale + origin.y <= H - RULER + major * scale; mm += major) {
      const y = RULER + origin.y + mm * scale;
      if (y >= RULER - 1 && y <= H) {
        ctx.strokeStyle = '#3d4a5c';
        ctx.beginPath();
        ctx.moveTo(RULER - 7, Math.round(y) + 0.5);
        ctx.lineTo(RULER, Math.round(y) + 0.5);
        ctx.stroke();
        ctx.save();
        ctx.translate(RULER / 2 + 1, y + 3);
        ctx.rotate(-Math.PI / 2);
        ctx.fillText(formatMm(mm, 0), 0, 0);
        ctx.restore();
      }
    }
    ctx.restore();
  }, [viewport, scale, origin, sheet.width, sheet.height]);

  const onWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const mx = e.clientX - rect.left - RULER;
    const my = e.clientY - rect.top - RULER;
    const mmX = (mx - origin.x) / scale;
    const mmY = (my - origin.y) / scale;
    const factor = e.deltaY > 0 ? 0.9 : 1.1;
    const next = Math.min(Math.max(scale * factor, 0.05), 60);
    setScale(next);
    setOrigin({ x: mx - mmX * next, y: my - mmY * next });
  };

  const onMouseDown = (e: React.MouseEvent) => {
    dragRef.current = { active: true, x: e.clientX, y: e.clientY };
  };

  const onMouseMove = (e: React.MouseEvent) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (rect) {
      setCursorMm({
        x: (e.clientX - rect.left - RULER - origin.x) / scale,
        y: (e.clientY - rect.top - RULER - origin.y) / scale,
      });
    }
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.x;
    const dy = e.clientY - dragRef.current.y;
    dragRef.current = { active: true, x: e.clientX, y: e.clientY };
    setOrigin((o) => ({ x: o.x + dx, y: o.y + dy }));
  };

  const onMouseUp = () => {
    dragRef.current.active = false;
  };

  const zoomAroundCenter = (factor: number) => {
    const mx = (viewport.w - RULER) / 2;
    const my = (viewport.h - RULER) / 2;
    const mmX = (mx - origin.x) / scale;
    const mmY = (my - origin.y) / scale;
    const next = Math.min(Math.max(scale * factor, 0.05), 60);
    setScale(next);
    setOrigin({ x: mx - mmX * next, y: my - mmY * next });
  };

  const oneToOne = () => {
    const mx = (viewport.w - RULER) / 2;
    const my = (viewport.h - RULER) / 2;
    const mmX = (mx - origin.x) / scale;
    const mmY = (my - origin.y) / scale;
    setScale(PX_PER_MM);
    setOrigin({ x: mx - mmX * PX_PER_MM, y: my - mmY * PX_PER_MM });
  };

  const zoomPercent = Math.round((scale / PX_PER_MM) * 100);

  return (
    <div className="w-full h-full relative bg-[#090d13] flex flex-col">
      {/* Toolbar */}
      <div className="flex items-center gap-2 px-3 py-1.5 bg-[#141a23] border-b border-[#21262d] shrink-0">
        <span className="text-[9px] font-black uppercase tracking-wide px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
          RAW ENGINE SVG
        </span>
        <span className="text-[10px] text-slate-400 font-mono">
          {formatMm(sheet.width, 2)} × {formatMm(sheet.height, 2)} mm
        </span>

        <div className="w-px h-5 bg-[#2b3547]" />

        <button
          onClick={fitToScreen}
          className="px-2 py-1 bg-[#1e2633] hover:bg-[#2b3547] rounded text-slate-300 text-xs font-bold cursor-pointer"
          title="Fit to screen"
        >
          Fit
        </button>
        <button
          onClick={oneToOne}
          className="px-2 py-1 bg-[#1e2633] hover:bg-[#2b3547] rounded text-slate-300 text-xs font-bold cursor-pointer"
          title="1:1 millimetre scale (96 dpi reference)"
        >
          1:1
        </button>
        <button
          onClick={() => zoomAroundCenter(1.2)}
          className="px-2 py-1 bg-[#1e2633] hover:bg-[#2b3547] rounded text-slate-300 text-xs font-bold cursor-pointer"
        >
          +
        </button>
        <button
          onClick={() => zoomAroundCenter(0.8)}
          className="px-2 py-1 bg-[#1e2633] hover:bg-[#2b3547] rounded text-slate-300 text-xs font-bold cursor-pointer"
        >
          −
        </button>
        <span className="text-[10px] text-slate-500 font-mono">{zoomPercent}%</span>

        <div className="w-px h-5 bg-[#2b3547]" />

        <span className="text-[10px] text-slate-500 font-mono">
          Cursor: {cursorMm ? `${formatMm(cursorMm.x, 1)}, ${formatMm(cursorMm.y, 1)} mm` : '—'}
        </span>

        <span className="ms-auto text-[9px] text-emerald-400/80">
          Exact source · never re-parsed
        </span>
      </div>

      {/* Viewport */}
      <div
        ref={containerRef}
        className="flex-1 relative overflow-hidden cursor-grab active:cursor-grabbing"
        onWheel={onWheel}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
        onMouseLeave={onMouseUp}
      >
        <canvas ref={canvasRef} className="absolute inset-0 w-full h-full" />

        {/* Verbatim engine SVG, clipped below the rulers */}
        <div
          className="absolute overflow-hidden pointer-events-none"
          style={{ left: RULER, top: RULER, right: 0, bottom: 0 }}
        >
          <div
            className="absolute raw-svg-host"
            style={{
              left: origin.x,
              top: origin.y,
              width: Math.max(sheet.width * scale, 1),
              height: Math.max(sheet.height * scale, 1),
            }}
            dangerouslySetInnerHTML={{ __html: markup }}
          />
        </div>
      </div>
    </div>
  );
};
