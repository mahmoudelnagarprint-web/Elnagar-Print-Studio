/**
 * Sheet Nesting View — renders the REAL 2D nest from the dedicated engine.
 *
 * The layout is produced by `SvgExportEngine` (`nestParts2D`): normalized part
 * bounding boxes, deterministic 2D guillotine/shelf best-fit packing, optional
 * 0°/90° rotation, a guaranteed part gap and optional compact auto-sizing.
 * This component only draws that result — the export button uses the exact
 * same engine, so "what you see" is byte-for-byte "what you export".
 */

import React, { useMemo } from 'react';
import type { Part2D } from '../../engine-2d/types';
import { nestParts2D, isCuttablePart, type SvgSheetPreset } from '../../engine-2d/svg-export-engine';
import type { Language } from './i18n';

export interface SheetCanvasProps {
  parts: Part2D[];
  /** Sheet preset used by SvgExportEngine (default 1200×800). */
  preset?: SvgSheetPreset;
  margin?: number;
  gap?: number;
  allowRotation?: boolean;
  groupByMaterial?: boolean;
  lang?: Language;
}

const MM_TO_PX = 0.3; // display scale only — never used for export
const SHEET_STACK_PX = 26;

export const SheetCanvas: React.FC<SheetCanvasProps> = ({
  parts,
  preset = '1200x800',
  margin = 5,
  gap = 6,
  allowRotation = true,
  groupByMaterial = true,
  lang = 'ar',
}) => {
  // Visual-only helpers (renderOnly / meta.previewOnly) never nest, count or draw.
  const cuttableParts = useMemo(() => parts.filter(isCuttablePart), [parts]);

  const nesting = useMemo(
    () =>
      nestParts2D(cuttableParts, {
        sheetPreset: preset,
        sheetMargin: margin,
        partGap: gap,
        allowRotation,
        groupByMaterial,
      }),
    [cuttableParts, preset, margin, gap, allowRotation, groupByMaterial]
  );

  const ar = lang === 'ar';
  const sheets = nesting.sheets;
  const normalizedParts = nesting.parts;

  // Total cut length (mm) — every cutting/score contour, engravings excluded.
  let totalCutMm = 0;
  for (const part of normalizedParts) {
    for (const contour of part.contours) {
      if (contour.layer === 'engrave') continue;
      const points = contour.points;
      for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        totalCutMm += Math.hypot(a[0] - b[0], a[1] - b[1]);
      }
    }
  }

  const placedCount = sheets.reduce((sum, sheet) => sum + sheet.placements.length, 0);
  const usedArea = sheets.reduce(
    (sum, sheet) =>
      sum + sheet.placements.reduce((inner, placement) => inner + placement.w * placement.h, 0),
    0
  );
  const sheetArea = sheets.reduce((sum, sheet) => sum + sheet.width * sheet.height, 0);
  const usagePct = sheetArea > 0 ? (usedArea / sheetArea) * 100 : 0;
  const estSec = Math.round((totalCutMm / 1000) * 15); // ~15 s per metre at 40 mm/s

  // Stack the sheets vertically (same order as the master export).
  const sheetOffsets: number[] = [];
  let cursor = 0;
  for (const sheet of sheets) {
    sheetOffsets.push(cursor);
    cursor += sheet.height * MM_TO_PX + SHEET_STACK_PX;
  }
  const canvasW = Math.max(1, ...sheets.map((sheet) => sheet.width)) * MM_TO_PX;
  const canvasH = Math.max(1, cursor);

  return (
    <div className="flex flex-col gap-3 w-full h-full">
      {/* Metrics bar */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-2 bg-[#141a23] rounded-lg border border-[#21262d] shrink-0">
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-slate-400">{ar ? 'الألواح:' : 'Sheets:'}</span>
          <span className="font-mono text-xs font-bold text-amber-400">{sheets.length}</span>
        </div>
        <div className="w-px h-4 bg-[#2b3547]" />
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-slate-400">{ar ? 'القطع المرصوفة:' : 'Nested parts:'}</span>
          <span className="font-mono text-xs font-bold text-slate-200">{placedCount}</span>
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
          <span className="text-[10px] text-slate-400">{ar ? 'المسافة:' : 'Gap:'}</span>
          <span className="font-mono text-xs font-bold text-slate-300">{gap} mm</span>
        </div>
        {nesting.unplaced.length > 0 && (
          <>
            <div className="w-px h-4 bg-[#2b3547]" />
            <div className="flex items-center gap-2" title={ar ? 'قطع أكبر من اللوح' : 'Parts too large for this sheet'}>
              <span className="text-[10px] text-slate-400">{ar ? 'مستبعد:' : 'Dropped:'}</span>
              <span className="font-mono text-xs font-bold text-red-400">{nesting.unplaced.length}</span>
            </div>
          </>
        )}
      </div>

      {/* SVG sheet stack */}
      <div className="flex-1 overflow-auto">
        <svg
          width={canvasW}
          height={canvasH}
          viewBox={`0 0 ${canvasW} ${canvasH}`}
          style={{ display: 'block' }}
        >
          <rect width={canvasW} height={canvasH} fill="#0d1117" />

          {sheets.map((sheet, sheetIndex) => {
            const originY = sheetOffsets[sheetIndex];
            const sheetWpx = sheet.width * MM_TO_PX;
            const sheetHpx = sheet.height * MM_TO_PX;
            return (
              <g key={`sheet-${sheetIndex}`} transform={`translate(0, ${originY})`}>
                {/* Sheet background */}
                <rect x={0} y={0} width={sheetWpx} height={sheetHpx} fill="#10151d" />

                {/* Usable bed (margin inset) */}
                <rect
                  x={margin * MM_TO_PX}
                  y={margin * MM_TO_PX}
                  width={Math.max(0, sheet.width - 2 * margin) * MM_TO_PX}
                  height={Math.max(0, sheet.height - 2 * margin) * MM_TO_PX}
                  fill="none"
                  stroke="#334155"
                  strokeDasharray="4,4"
                />

                {/* Sheet boundary */}
                <rect
                  x={0.5}
                  y={0.5}
                  width={Math.max(0, sheetWpx - 1)}
                  height={Math.max(0, sheetHpx - 1)}
                  fill="none"
                  stroke="#f97316"
                  strokeOpacity="0.55"
                  strokeWidth="1.5"
                />
                <text
                  x={4}
                  y={Math.max(10, sheetHpx - 6)}
                  fill="#f97316"
                  fillOpacity="0.85"
                  fontSize="9"
                  fontFamily="monospace"
                  direction="ltr"
                >
                  {sheetIndex + 1}/{sheets.length} · {sheet.material === 'acrylic' ? 'ACRYLIC' : sheet.material === 'mdf' ? 'MDF' : 'MIXED'} ·{' '}
                  {sheet.width.toFixed(1)} × {sheet.height.toFixed(1)} mm · {sheet.placements.length} {ar ? 'قطعة' : 'parts'}
                </text>

                {/* Placed parts — contours normalized by the SAME engine as export */}
                {sheet.placements.map((placement) => {
                  const part = normalizedParts[placement.partIndex];
                  if (!part) return null;
                  const isAcrylic = placement.material === 'acrylic';
                  const stroke = isAcrylic ? '#22c55e' : '#ef4444';
                  const hue = isAcrylic ? 130 : 0;
                  const h0 = placement.partHeight;
                  const w0 = placement.partWidth;
                  return (
                    <g
                      key={`${placement.partId}-${sheetIndex}-${placement.rotation}`}
                      transform={`translate(${placement.x * MM_TO_PX}, ${placement.y * MM_TO_PX})`}
                    >
                      <rect
                        width={placement.w * MM_TO_PX}
                        height={placement.h * MM_TO_PX}
                        fill={`hsla(${hue}, 55%, 30%, 0.22)`}
                        stroke={`hsla(${hue}, 65%, 55%, 0.55)`}
                        strokeWidth="0.4"
                      />
                      {part.contours.map((contour, contourIndex) => {
                        const points = contour.points.map(([u, v]) => {
                          // Same rigid 0°/90° transform used by SvgExportEngine.
                          return placement.rotation === 90
                            ? [h0 - v, u]
                            : [u, h0 - v];
                        });
                        if (points.length < 2) return null;
                        const d =
                          points
                            .map((point, index) => `${index === 0 ? 'M' : 'L'} ${point[0] * MM_TO_PX} ${point[1] * MM_TO_PX}`)
                            .join(' ') + ' Z';
                        const engrave = contour.layer === 'engrave';
                        return (
                          <path
                            key={contourIndex}
                            d={d}
                            fill="none"
                            stroke={engrave ? '#3b82f6' : stroke}
                            strokeWidth={engrave ? '0.3' : '0.45'}
                            strokeDasharray={engrave ? '2,2' : undefined}
                          />
                        );
                      })}
                    </g>
                  );
                })}
              </g>
            );
          })}

          {sheets.length === 0 && (
            <text x={12} y={22} fill="#64748b" fontSize="10" fontFamily="monospace">
              {ar ? 'لا توجد قطع للرصّ' : 'No parts to nest'}
            </text>
          )}
        </svg>
      </div>
    </div>
  );
};
