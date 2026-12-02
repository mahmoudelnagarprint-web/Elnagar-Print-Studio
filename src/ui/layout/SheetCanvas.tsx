/**
 * Sheet Nesting View — bin-packing layout of all parts on the laser bed.
 *
 * The workshop bed is fixed at 1200 × 800 mm. The packer itself lives in
 * engine-2d/sheet-nesting.ts (MaxRects BAF/BSSF with 0°/90° rotation, verified
 * by scripts/verify-geometry.mjs); this component only renders its result.
 */

import React, { useMemo } from 'react';
import type { Part2D } from '../../engine-2d/types';
import { packSheet, WORKSHOP_BED_W, WORKSHOP_BED_H } from '../../engine-2d/sheet-nesting';
import type { Language } from './i18n';

export interface SheetCanvasProps {
  parts: Part2D[];
  /** Fixed workshop bed — 1200 × 800 mm unless a caller overrides for tests. */
  sheetW?: number;
  sheetH?: number;
  margin?: number;
  gap?: number;
  lang?: Language;
}

export const SheetCanvas: React.FC<SheetCanvasProps> = ({
  parts,
  sheetW = WORKSHOP_BED_W,
  sheetH = WORKSHOP_BED_H,
  margin = 10,
  gap = 5,
  lang = 'ar',
}) => {
  const MM_TO_PX = 0.3; // scale for display
  const pack = useMemo(
    () => packSheet(parts, sheetW, sheetH, margin, gap),
    [parts, sheetW, sheetH, margin, gap]
  );
  const placements = pack.placements;
  const ar = lang === 'ar';

  const svgW = sheetW * MM_TO_PX;
  const svgH = sheetH * MM_TO_PX;

  // Total cut length (mm) — every cutting/score contour, engravings excluded.
  let totalCutMm = 0;
  for (const p of parts) {
    for (const c of p.contours) {
      if (c.layer === 'engrave') continue;
      for (let i = 0; i < c.points.length; i++) {
        const a = c.points[i];
        const b = c.points[(i + 1) % c.points.length];
        totalCutMm += Math.hypot(a[0] - b[0], a[1] - b[1]);
      }
    }
  }
  const usedArea = placements.reduce((s, p) => s + p.w * p.h, 0);
  const usagePct = usedArea / (sheetW * sheetH) * 100;
  const estSec = Math.round((totalCutMm / 1000) * 15); // ~15 s per metre at 40 mm/s

  return (
    <div className="flex flex-col gap-3 w-full h-full">
      {/* Metrics bar */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-2 bg-[#141a23] rounded-lg border border-[#21262d] shrink-0">
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-slate-400">
            {ar ? 'المساحة الدنيا المستخدمة:' : 'Minimum Used Area:'}
          </span>
          <span className="font-mono text-xs font-bold text-amber-400">
            {pack.usedWidth.toFixed(1)} × {pack.usedHeight.toFixed(1)} mm
          </span>
        </div>
        <div className="w-px h-4 bg-[#2b3547]" />
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-slate-400">{ar ? 'نسبة الاستغلال:' : 'Utilization:'}</span>
          <span className="font-mono text-xs font-bold text-orange-400">{usagePct.toFixed(1)}%</span>
        </div>
        <div className="w-px h-4 bg-[#2b3547]" />
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-slate-400">{ar ? 'طول القص:' : 'Cut length:'}</span>
          <span className="font-mono text-xs font-bold text-emerald-400">{Math.round(totalCutMm)} mm</span>
        </div>
        <div className="w-px h-4 bg-[#2b3547]" />
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-slate-400">{ar ? 'الوقت التقريبي:' : 'Est. time:'}</span>
          <span className="font-mono text-xs font-bold text-blue-400">
            {estSec < 60 ? `${estSec}s` : `${Math.round(estSec / 60)}m`}
          </span>
        </div>
        <div className="w-px h-4 bg-[#2b3547]" />
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-slate-400">{ar ? 'القطع:' : 'Parts:'}</span>
          <span className="font-mono text-xs font-bold text-slate-200">{placements.length}</span>
        </div>
        {pack.dropped.length > 0 && (
          <>
            <div className="w-px h-4 bg-[#2b3547]" />
            <div className="flex items-center gap-2" title={ar ? 'قطع أكبر من اللوح' : 'Parts too large for this sheet'}>
              <span className="text-[10px] text-slate-400">{ar ? 'مستبعد:' : 'Dropped:'}</span>
              <span className="font-mono text-xs font-bold text-red-400">{pack.dropped.length}</span>
            </div>
          </>
        )}
      </div>

      {/* SVG sheet */}
      <div className="flex-1 overflow-auto">
        <svg
          width={svgW}
          height={svgH}
          viewBox={`0 0 ${svgW} ${svgH}`}
          style={{ display: 'block' }}
        >
          {/* Sheet background */}
          <rect width={svgW} height={svgH} fill="#0d1117" />

          {/* Usable bed (margin inset) */}
          <rect
            x={margin * MM_TO_PX}
            y={margin * MM_TO_PX}
            width={(sheetW - 2 * margin) * MM_TO_PX}
            height={(sheetH - 2 * margin) * MM_TO_PX}
            fill="none"
            stroke="#334155"
            strokeDasharray="4,4"
          />

          {/* Fixed 1200 × 800 bed boundary — always visible */}
          <rect
            x={0.5}
            y={0.5}
            width={svgW - 1}
            height={svgH - 1}
            fill="none"
            stroke="#f97316"
            strokeOpacity="0.55"
            strokeWidth="1.5"
          />
          <text
            x={svgW / 2}
            y={svgH - 6}
            textAnchor="middle"
            fill="#f97316"
            fillOpacity="0.75"
            fontSize="9"
            fontFamily="monospace"
          >
            {sheetW} × {sheetH} mm
          </text>

          {/* Placed parts */}
          {placements.map((pl, i) => {
            const part = parts[pl.partIndex];
            const hue = (i * 137.5) % 360;
            return (
              <g key={`${pl.partId}-${pl.partIndex}`} transform={`translate(${pl.x * MM_TO_PX}, ${pl.y * MM_TO_PX})`}>
                <rect
                  width={pl.w * MM_TO_PX}
                  height={pl.h * MM_TO_PX}
                  fill={`hsla(${hue},50%,25%,0.3)`}
                  stroke={`hsla(${hue},60%,50%,0.8)`}
                  strokeWidth="0.5"
                />
                <text x={4} y={10} fill="#94a3b8" fontSize="8" fontFamily="monospace">
                  {pl.partId.slice(0, 14)}
                </text>
                {part && part.contours.map((c, ci) => {
                  if (c.layer === 'engrave') return null;
                  const stroke = c.layer === 'score' ? '#0099ff' : '#ef4444';
                  // Normalise the contour into [0..w0]×[0..h0] in CAD (Y-up)
                  // space, convert it to the SVG's Y-down frame (upright, not
                  // mirrored), then apply the packer's 0°/90° footprint.
                  const w0 = part.bounds.width;
                  const h0 = part.bounds.height;
                  const minX = part.bounds.minX;
                  const minY = part.bounds.minY;
                  const localPts = c.points.map(([px, py]) => {
                    const u = px - minX;
                    const v = py - minY;
                    // 0°: (u, h0−v) · 90°: (h0−v, w0−u) — both rigid, no mirror.
                    return pl.rotation === 90 ? [h0 - v, w0 - u] : [u, h0 - v];
                  });
                  const d = localPts.map((p, k) => `${k === 0 ? 'M' : 'L'} ${p[0] * MM_TO_PX} ${p[1] * MM_TO_PX}`).join(' ') + ' Z';
                  return <path key={ci} d={d} fill="none" stroke={stroke} strokeWidth={0.4} />;
                })}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};
