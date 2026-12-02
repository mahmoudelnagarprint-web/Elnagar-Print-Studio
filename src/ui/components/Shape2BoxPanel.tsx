/**
 * Shape2Box properties panel — upload / trace / library picker + mode and rim.
 *
 * Everything here is client-side: raster images are traced on a canvas
 * (`shape-tracer.ts`), SVG files are sampled through a detached DOM, and the
 * shape library persists in localStorage (`shape2box-library.ts`). The panel
 * only reports the active silhouette upwards; the generator re-normalises it.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Point2D } from '../../engine-2d/types';
import { shape2boxSideCount, type Shape2BoxMode } from '../../engine-2d/generators/shape2box';
import { traceFileToPolygon } from '../../engine-2d/shape-tracer';
import { NumberField } from './NumberField';
import {
  deleteShape,
  loadShapeLibrary,
  renameShape,
  saveShapeToLibrary,
  type SavedShape,
} from '../../services/shape2box-library';

/** Transient id used for a freshly traced shape that is not saved yet. */
export const S2B_TEMP_ID = 's2b-temp';

export interface Shape2BoxSelection {
  id: string;
  name: string;
  points: Point2D[];
}

interface Shape2BoxPanelProps {
  lang: 'ar' | 'en';
  selection: Shape2BoxSelection | null;
  onSelect: (shape: Shape2BoxSelection | null) => void;
  mode: Shape2BoxMode;
  onModeChange: (mode: Shape2BoxMode) => void;
  rimWidth: number;
  onRimWidthChange: (value: number) => void;
  /** Max silhouette sides after simplification (wall-count budget). */
  maxSides: number;
  onMaxSidesChange: (value: number) => void;
  /** Living-hinge slit pitch in mm (hinge mode only). */
  hingePitch: number;
  onHingePitchChange: (value: number) => void;
  thickness: number;
}

/** Tiny inline preview of a silhouette (normalised into a 44 × 44 box). */
function ShapePreview({ points }: { points: readonly Point2D[] }) {
  const path = useMemo(() => {
    if (points.length < 3) return '';
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of points) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    const w = Math.max(1e-6, maxX - minX);
    const h = Math.max(1e-6, maxY - minY);
    const s = 40 / Math.max(w, h);
    const ox = 2 + (40 - w * s) / 2;
    const oy = 2 + (40 - h * s) / 2;
    return (
      points
        .map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${(ox + (x - minX) * s).toFixed(2)} ${(
          oy + (maxY - y) * s
        ).toFixed(2)}`)
        .join(' ') + ' Z'
    );
  }, [points]);

  return (
    <svg viewBox="0 0 44 44" className="w-full h-full" aria-hidden="true">
      {path ? (
        <path d={path} fill="rgba(251,146,60,0.16)" stroke="#fb923c" strokeWidth="1.4" />
      ) : (
        <circle cx="22" cy="22" r="10" fill="none" stroke="#475569" strokeDasharray="3 3" />
      )}
    </svg>
  );
}

export function Shape2BoxPanel({
  lang,
  selection,
  onSelect,
  mode,
  onModeChange,
  rimWidth,
  onRimWidthChange,
  maxSides,
  onMaxSidesChange,
  hingePitch,
  onHingePitchChange,
  thickness,
}: Shape2BoxPanelProps) {
  const ar = lang === 'ar';
  const [library, setLibrary] = useState<SavedShape[]>(() => loadShapeLibrary());
  const [threshold, setThreshold] = useState(0.5);
  const [simplification, setSimplification] = useState(0.35);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setLibrary(loadShapeLibrary());
  }, []);

  const refresh = useCallback(() => setLibrary(loadShapeLibrary()), []);

  /** Live side count: silhouette sides after simplification (wall panels). */
  const sideCount = useMemo(
    () => shape2boxSideCount(selection?.points, maxSides),
    [selection, maxSides]
  );
  const naturalCount = useMemo(
    () => (selection ? shape2boxSideCount(selection.points, 64) : 0),
    [selection]
  );
  const simplified = naturalCount > maxSides;

  /** Default to the first built-in (Candy Box) when nothing is selected. */
  useEffect(() => {
    if (!selection && library.length > 0) {
      const first = library[0];
      onSelect({ id: first.id, name: first.name, points: first.points });
    }
  }, [selection, library, onSelect]);

  const handleFile = useCallback(
    async (file: File | null | undefined) => {
      if (!file) return;
      setBusy(true);
      setStatus(null);
      try {
        const result = await traceFileToPolygon(file, {
          threshold,
          simplification,
          targetWidthMm: 220,
        });
        if (!result.points || result.points.length < 3) {
          throw new Error(ar ? 'لم يتم العثور على شكل واضح في الصورة.' : 'No clear shape found in the image.');
        }
        const name = file.name.replace(/\.[^.]+$/, '').slice(0, 40) || (ar ? 'شكل مرفوع' : 'Uploaded shape');
        onSelect({ id: S2B_TEMP_ID, name, points: result.points });
        setStatus(
          ar
            ? `تم تتبع الشكل (${result.points.length} نقطة) — احفظه في المكتبة للاحتفاظ به.`
            : `Shape traced (${result.points.length} points) — save it to keep it.`
        );
      } catch (err) {
        setStatus((err as Error).message || (ar ? 'تعذر تتبع الصورة.' : 'Could not trace the image.'));
      } finally {
        setBusy(false);
        if (fileRef.current) fileRef.current.value = '';
      }
    },
    [ar, onSelect, simplification, threshold]
  );

  const handleSave = useCallback(() => {
    if (!selection || selection.points.length < 3) return;
    const suggested = selection.id === S2B_TEMP_ID ? selection.name : `${selection.name} 2`;
    const name = window.prompt(ar ? 'اسم الشكل في المكتبة:' : 'Shape name in the library:', suggested);
    if (name === null) return;
    const saved = saveShapeToLibrary(name, selection.points);
    if (!saved) {
      setStatus(ar ? 'تعذر الحفظ — الاسم فارغ أو الشكل غير صالح.' : 'Save failed — empty name or invalid shape.');
      return;
    }
    refresh();
    onSelect({ id: saved.id, name: saved.name, points: saved.points });
    setStatus(ar ? 'تم حفظ الشكل في المكتبة ✓' : 'Shape saved to the library ✓');
  }, [ar, onSelect, refresh, selection]);

  const handleRename = useCallback(
    (shape: SavedShape) => {
      const name = window.prompt(ar ? 'الاسم الجديد:' : 'New name:', shape.name);
      if (name === null) return;
      if (renameShape(shape.id, name)) {
        refresh();
        if (selection?.id === shape.id) {
          const updated = { ...shape, name: name.trim().slice(0, 60) };
          onSelect({ id: updated.id, name: updated.name, points: updated.points });
        }
      }
    },
    [ar, onSelect, refresh, selection]
  );

  const handleDelete = useCallback(
    (shape: SavedShape) => {
      const ok = window.confirm(
        ar ? `حذف «${shape.name}» من المكتبة؟` : `Delete “${shape.name}” from the library?`
      );
      if (!ok) return;
      if (deleteShape(shape.id)) {
        refresh();
        if (selection?.id === shape.id) onSelect(null);
      }
    },
    [ar, onSelect, refresh, selection]
  );

  const modes: Array<{ id: Shape2BoxMode; ar: string; en: string }> = [
    { id: 'flat', ar: 'جدران مسطحة', en: 'Flat walls' },
    { id: 'hinge', ar: 'ثني مرن', en: 'Living hinge' },
    { id: 'stacked', ar: 'طبقات مفرغة', en: 'Stacked rings' },
  ];

  return (
    <div className="bg-[#161b24] rounded-xl border border-[#232c3b] overflow-hidden">
      <div className="px-3 py-2.5 flex items-center justify-between border-b border-[#232c3b] bg-[#161c27]">
        <span className="text-xs font-bold text-orange-400">
          {ar ? 'الشكل المصدر (Shape2Box)' : 'Source Shape (Shape2Box)'}
        </span>
        <span className="text-[10px] font-mono text-slate-500">
          {selection?.points.length ?? 0} pts
        </span>
      </div>

      <div className="p-3 flex flex-col gap-3">
        {/* Upload / trace */}
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/svg+xml,.svg"
          className="hidden"
          onChange={(e) => void handleFile(e.target.files?.[0])}
        />
        <button
          onClick={() => fileRef.current?.click()}
          disabled={busy}
          className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-400 hover:to-amber-400 disabled:opacity-60 text-slate-950 text-xs font-black transition cursor-pointer"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 16V4M7 9l5-5 5 5M4 20h16" />
          </svg>
          {busy ? (ar ? 'جارٍ تتبع الشكل…' : 'Tracing…') : ar ? 'رفع صورة أو SVG' : 'Upload image or SVG'}
        </button>

        {/* Trace sliders */}
        <div className="flex flex-col gap-2">
          <div>
            <div className="flex justify-between items-center gap-2 text-[11px] mb-1">
              <label className="text-slate-400 font-medium">
                {ar ? 'حساسية إزالة الخلفية' : 'Background sensitivity'}
              </label>
              <NumberField
                value={threshold * 100}
                min={0}
                max={100}
                step={1}
                unit="%"
                onChange={(v) => setThreshold(v / 100)}
              />
            </div>
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={threshold}
              onChange={(e) => setThreshold(Number(e.target.value))}
              className="w-full h-1.5 bg-[#232c3b] rounded-lg appearance-none cursor-pointer accent-orange-500"
            />
          </div>
          <div>
            <div className="flex justify-between items-center gap-2 text-[11px] mb-1">
              <label className="text-slate-400 font-medium">
                {ar ? 'تنعيم / تبسيط الحواف' : 'Smoothing / simplify edges'}
              </label>
              <NumberField
                value={simplification * 100}
                min={0}
                max={100}
                step={1}
                unit="%"
                onChange={(v) => setSimplification(v / 100)}
              />
            </div>
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={simplification}
              onChange={(e) => setSimplification(Number(e.target.value))}
              className="w-full h-1.5 bg-[#232c3b] rounded-lg appearance-none cursor-pointer accent-orange-500"
            />
          </div>
        </div>

        {/* Save current */}
        <button
          onClick={handleSave}
          disabled={!selection || selection.points.length < 3}
          className="w-full px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold transition cursor-pointer"
        >
          {ar ? 'حفظ الشكل في المكتبة' : 'Save shape to library'}
        </button>

        {/* Library grid */}
        <div>
          <div className="text-[11px] font-bold text-slate-300 mb-1.5">
            {ar ? 'مكتبة الأشكال' : 'Shape library'}
          </div>
          <div className="grid grid-cols-3 gap-1.5 max-h-56 overflow-y-auto pe-0.5">
            {library.map((shape) => {
              const active = selection?.id === shape.id;
              return (
                <div
                  key={shape.id}
                  className={`relative group rounded-lg border p-1 transition ${
                    active
                      ? 'border-orange-500 bg-orange-500/10'
                      : 'border-[#232c3b] bg-[#12161f] hover:border-[#2b3547]'
                  }`}
                >
                  <button
                    onClick={() => onSelect({ id: shape.id, name: shape.name, points: shape.points })}
                    className="w-full flex flex-col items-center gap-1 cursor-pointer"
                    title={shape.name}
                  >
                    <div className="w-full aspect-square rounded bg-[#0d1117] overflow-hidden">
                      <ShapePreview points={shape.points} />
                    </div>
                    <span className="text-[9px] leading-tight text-slate-300 line-clamp-2 text-center w-full">
                      {shape.name}
                    </span>
                  </button>
                  {!shape.builtIn && (
                    <div className="absolute top-0.5 end-0.5 hidden group-hover:flex gap-0.5">
                      <button
                        onClick={() => handleRename(shape)}
                        className="w-4 h-4 rounded bg-[#0d1117]/90 text-[9px] flex items-center justify-center text-slate-300 hover:text-orange-400"
                        title={ar ? 'إعادة تسمية' : 'Rename'}
                      >
                        ✏️
                      </button>
                      <button
                        onClick={() => handleDelete(shape)}
                        className="w-4 h-4 rounded bg-[#0d1117]/90 text-[9px] flex items-center justify-center text-slate-300 hover:text-red-400"
                        title={ar ? 'حذف' : 'Delete'}
                      >
                        🗑️
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Construction mode */}
        <div>
          <div className="text-[11px] font-bold text-slate-300 mb-1.5">
            {ar ? 'طريقة البناء' : 'Construction mode'}
          </div>
          <div className="grid grid-cols-3 gap-1">
            {modes.map((m) => (
              <button
                key={m.id}
                onClick={() => onModeChange(m.id)}
                className={`px-1 py-1.5 rounded-lg text-[10px] font-bold transition cursor-pointer ${
                  mode === m.id
                    ? 'bg-orange-500 text-white'
                    : 'bg-[#1e2633] text-slate-300 hover:bg-[#2b3547]'
                }`}
              >
                {ar ? m.ar : m.en}
              </button>
            ))}
          </div>
        </div>

        {/* Edge simplification / max sides */}
        <div>
          <div className="flex justify-between items-center gap-2 text-[11px] mb-1">
            <label className="text-slate-400 font-medium">
              {ar ? 'تبسيط الحواف / تقليل الجوانب' : 'Edge simplification / max sides'}
            </label>
            <NumberField
              value={maxSides}
              min={4}
              max={48}
              step={1}
              unit={ar ? 'ضلع' : 'sides'}
              onChange={onMaxSidesChange}
            />
          </div>
          <input
            type="range"
            min="4"
            max="48"
            step="1"
            value={maxSides}
            onChange={(e) => onMaxSidesChange(Number(e.target.value))}
            className="w-full h-1.5 bg-[#232c3b] rounded-lg appearance-none cursor-pointer accent-orange-500"
          />
          <div className="mt-1.5 flex items-center justify-between rounded-lg border border-orange-500/30 bg-orange-500/10 px-2 py-1">
            <span className="text-[10px] font-bold text-orange-300">
              {ar ? 'عدد الجوانب الحالية:' : 'Current sides:'}
            </span>
            <span className="text-[10px] font-mono font-black text-orange-300">
              {sideCount} {ar ? 'ضلع' : 'sides'}
            </span>
          </div>
          {simplified && (
            <div className="mt-1 text-[9.5px] leading-snug text-slate-500">
              {ar
                ? `الشكل منحنٍ — تم تبسيطه تلقائيًا من ${naturalCount} ضلع لتقليل عدد القطع.`
                : `Curved shape — auto-simplified from ${naturalCount} sides to reduce the part count.`}
            </div>
          )}
        </div>

        {/* Living-hinge slit pitch (hinge mode only) */}
        {mode === 'hinge' && (
          <div>
            <div className="flex justify-between items-center gap-2 text-[11px] mb-1">
              <label className="text-slate-400 font-medium">
                {ar ? 'كثافة خطوط السوستة (مم)' : 'Hinge slit pitch (mm)'}
              </label>
              <NumberField
                value={hingePitch}
                min={1.5}
                max={6}
                step={0.1}
                unit="mm"
                onChange={onHingePitchChange}
              />
            </div>
            <input
              type="range"
              min="1.5"
              max="6"
              step="0.1"
              value={hingePitch}
              onChange={(e) => onHingePitchChange(Number(e.target.value))}
              className="w-full h-1.5 bg-[#232c3b] rounded-lg appearance-none cursor-pointer accent-orange-500"
            />
            <div className="mt-1 text-[9.5px] leading-snug text-slate-500">
              {ar
                ? 'كل ما قلّت المسافة زادت مرونة السوستة وعدد خطوط القص.'
                : 'Smaller pitch = more flexible hinge, more cut lines.'}
            </div>
          </div>
        )}

        {/* Rim width */}
        <div>
          <div className="flex justify-between items-center gap-2 text-[11px] mb-1">
            <label className="text-slate-400 font-medium">
              {ar ? 'عرض الإطار العلوي (مم)' : 'Top rim width (mm)'}
            </label>
            <NumberField
              value={rimWidth}
              min={Math.max(6, Math.ceil(2 * thickness + 2))}
              max={30}
              step={0.5}
              unit="mm"
              onChange={onRimWidthChange}
            />
          </div>
          <input
            type="range"
            min={Math.max(6, Math.ceil(2 * thickness + 2))}
            max="30"
            step="0.5"
            value={rimWidth}
            onChange={(e) => onRimWidthChange(Number(e.target.value))}
            className="w-full h-1.5 bg-[#232c3b] rounded-lg appearance-none cursor-pointer accent-orange-500"
          />
        </div>

        {status && (
          <div className="text-[10px] leading-snug rounded-lg border border-[#232c3b] bg-[#12161f] px-2 py-1.5 text-slate-400">
            {status}
          </div>
        )}
      </div>
    </div>
  );
}
