/**
 * ServingTray properties panel — Arabic-first controls for the parametric
 * serving / hospitality tray (`مولد صينية التقديم والضيافة`).
 *
 * The panel only reports the tray's own dimensions upwards; the global
 * material thickness lives in the Manufacturing section and is passed through
 * the normal generator params. A live metric strip shows the true bay width,
 * drawer clearance and lid count so the mechanism reads correctly before
 * opening the 3D view.
 *
 * Every numeric slider also carries an editable `<input type="number">`
 * (Enter / blur commits, min-max clamp, step-aware decimals). Three artwork
 * zones (side walls, tissue top, cell lids) are traced 100% client-side with
 * `shape-tracer.ts`; contours are flipped to an upright +Y and normalised
 * before they reach the generator. Auto-size computes a balanced footprint
 * from the layout, rim margin, thickness, overhang and tissue allowance.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  autoSizeServingTray,
  servingTrayMetrics,
  type ServingTrayDecorMode,
  type ServingTrayLayoutPreset,
  type ServingTrayLidMountStyle,
  type ServingTrayLidShape,
  type ServingTrayOptions,
  type ServingTraySidePattern,
  type ServingTrayTissueAccessMode,
  type ServingTrayTissuePosition,
  type ServingTrayTissueSlotStyle,
} from '../../engine-2d/generators/serving-tray';
import { traceFileToContours } from '../../engine-2d/shape-tracer';

export type ServingTrayUiState = Omit<ServingTrayOptions, 'thickness'>;

export const SERVING_TRAY_DEFAULTS: ServingTrayUiState = {
  width: 340,
  depth: 240,
  height: 75,
  lidThickness: 2.0,
  rimMargin: 12,
  cornerRadius: 10,
  tabWidth: 10,
  overhang: 6,
  autoSize: false,
  targetCellSize: 95,
  layoutPreset: 'grid',
  cols: 2,
  rows: 2,
  lidShape: 'rounded_square',
  lidMountStyle: 'drop_in',
  lidClearance: 0.6,
  includeLidKnobs: true,
  includeTissueBox: true,
  tissuePosition: 'right',
  tissueBayWidth: 115,
  tissueAccessMode: 'drawer',
  tissueSlotStyle: 'oval',
  tissueSlotLength: 110,
  tissueSlotWidth: 36,
  sidePattern: 'islamic_geo',
  includeSideHandles: false,
  lidDecorMode: 'engrave',
  mechanismPreview: 0,
};

interface ServingTrayPanelProps {
  lang: 'ar' | 'en';
  value: ServingTrayUiState;
  onChange: (patch: Partial<ServingTrayUiState>) => void;
  thickness: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/* ────────────────────────────────────────────────────────────────────────── */
/*  Numeric slider with an editable input                                     */
/* ────────────────────────────────────────────────────────────────────────── */

interface SliderProps {
  label: string;
  unit: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  disabled?: boolean;
}

function Slider({ label, unit, value, min, max, step, onChange, disabled }: SliderProps) {
  const decimals = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
  const fmt = (v: number) => v.toFixed(decimals);
  const [text, setText] = useState(() => fmt(value));
  useEffect(() => setText(fmt(value)), [value, decimals]);

  const commit = () => {
    const raw = Number(text.replace(',', '.'));
    if (!Number.isFinite(raw)) {
      setText(fmt(value));
      return;
    }
    const snapped = min + Math.round((clamp(raw, min, max) - min) / step) * step;
    const next = clamp(Number(snapped.toFixed(6)), min, max);
    setText(fmt(next));
    if (Math.abs(next - value) > 1e-9) onChange(next);
  };

  return (
    <div className={disabled ? 'opacity-60' : ''}>
      <div className="flex justify-between items-center gap-2 mb-1">
        <label className="text-slate-400 font-medium text-[11px]">{label}</label>
        <div className="flex items-center gap-1">
          <input
            type="number"
            inputMode="decimal"
            min={min}
            max={max}
            step={step}
            value={text}
            disabled={disabled}
            onChange={(e) => setText(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commit();
              }
              if (e.key === 'Escape') setText(fmt(value));
            }}
            className="w-16 px-1.5 py-0.5 rounded-md bg-[#0d1117] border border-[#2b3547] text-[10.5px] font-mono text-orange-300 text-center outline-none focus:border-orange-500/60"
          />
          {unit && <span className="text-[9.5px] text-slate-500 font-mono">{unit}</span>}
        </div>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={clamp(value, min, max)}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full h-1.5 bg-[#232c3b] rounded-lg appearance-none cursor-pointer accent-orange-500"
      />
    </div>
  );
}

function Toggle({
  label,
  on,
  onChange,
}: {
  label: string;
  on: boolean;
  onChange: () => void;
}) {
  return (
    <button
      onClick={onChange}
      className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-[11px] font-bold transition cursor-pointer border ${
        on
          ? 'bg-emerald-600/15 border-emerald-500/40 text-emerald-300'
          : 'bg-[#1e2633] border-[#2b3547] text-slate-400'
      }`}
    >
      <span>{label}</span>
      <span
        className={`w-8 h-4 rounded-full relative transition ${
          on ? 'bg-emerald-500' : 'bg-[#39445a]'
        }`}
      >
        <span
          className={`absolute top-0.5 w-3 h-3 rounded-full bg-white transition-all ${
            on ? 'start-[18px]' : 'start-0.5'
          }`}
        />
      </span>
    </button>
  );
}

function Segment<T extends string | number>({
  label,
  options,
  value,
  onChange,
  cols = 3,
}: {
  label: string;
  options: Array<{ v: T; ar: string; en: string }>;
  value: T;
  onChange: (v: T) => void;
  cols?: number;
}) {
  return (
    <div>
      <div className="text-[11px] font-bold text-slate-300 mb-1.5">{label}</div>
      <div className={`grid gap-1`} style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
        {options.map((o) => (
          <button
            key={String(o.v)}
            onClick={() => onChange(o.v)}
            className={`px-1 py-1.5 rounded-lg text-[10px] font-bold transition cursor-pointer ${
              value === o.v
                ? 'bg-orange-500 text-white'
                : 'bg-[#1e2633] text-slate-300 hover:bg-[#2b3547]'
            }`}
          >
            {o.ar}
          </button>
        ))}
      </div>
    </div>
  );
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Plan-view schematic                                                       */
/* ────────────────────────────────────────────────────────────────────────── */

/** Plan-view schematic of the solved layout (normalised into 96 × 72). */
function TrayPreview({ value, thickness }: { value: ServingTrayUiState; thickness: number }) {
  const layout = useMemo(() => {
    const W = value.width;
    const D = value.depth;
    const rm = value.rimMargin ?? 12;
    const t = thickness;
    const s = Math.min(84 / (W + 2 * t), 60 / (D + 2 * t));
    const ox = 48;
    const oy = 36;
    const X = (x: number) => ox + x * s;
    const Y = (z: number) => oy - z * s;
    const rect = (x0: number, x1: number, z0: number, z1: number) =>
      `${X(x0).toFixed(2)},${Y(z0).toFixed(2)} ${X(x1).toFixed(2)},${Y(z0).toFixed(2)} ${X(
        x1
      ).toFixed(2)},${Y(z1).toFixed(2)} ${X(x0).toFixed(2)},${Y(z1).toFixed(2)}`;
    const Xf0 = -W / 2 + rm;
    const Xf1 = W / 2 - rm;
    const Zf0 = -D / 2 + rm;
    const Zf1 = D / 2 - rm;
    const bw = Math.min(value.tissueBayWidth ?? 115, Xf1 - Xf0 - 2 * t - 2);
    let bay: { x0: number; x1: number; z0: number; z1: number } | null = null;
    if (value.includeTissueBox !== false && bw > 0) {
      if (value.tissuePosition === 'back') {
        bay = { x0: Xf0, x1: Xf1, z0: -D / 2, z1: -D / 2 + bw };
      } else {
        const x0 =
          value.tissuePosition === 'right'
            ? Xf1 - bw
            : value.tissuePosition === 'left'
              ? Xf0
              : (Xf0 + Xf1 - bw) / 2;
        bay = { x0, x1: x0 + bw, z0: Zf0, z1: Zf1 };
      }
    }
    return { rect, Xf0, Xf1, Zf0, Zf1, bay, W, D, t };
  }, [value, thickness]);

  return (
    <svg viewBox="0 0 96 72" className="w-full h-full" aria-hidden="true">
      <rect x="1" y="1" width="94" height="70" rx="6" fill="#0d1117" stroke="#232c3b" />
      <polygon
        points={layout.rect(-layout.W / 2 - layout.t, layout.W / 2 + layout.t, -layout.D / 2 - layout.t, layout.D / 2 + layout.t)}
        fill="rgba(251,146,60,0.10)"
        stroke="#fb923c"
        strokeWidth="1.1"
      />
      <polygon
        points={layout.rect(layout.Xf0, layout.Xf1, layout.Zf0, layout.Zf1)}
        fill="none"
        stroke="#fbbf24"
        strokeWidth="1"
        strokeDasharray="2 1.5"
      />
      {layout.bay && (
        <polygon
          points={layout.rect(layout.bay.x0, layout.bay.x1, layout.bay.z0, layout.bay.z1)}
          fill="rgba(251,191,36,0.18)"
          stroke="#fbbf24"
          strokeWidth="1.1"
        />
      )}
    </svg>
  );
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Option tables                                                             */
/* ────────────────────────────────────────────────────────────────────────── */

const LAYOUTS: Array<{ v: ServingTrayLayoutPreset; ar: string; en: string }> = [
  { v: 'grid', ar: 'شبكة', en: 'Grid' },
  { v: 'quincunx_5', ar: 'خماسي', en: 'Quincunx 5' },
  { v: 'asymmetric_4', ar: 'غير متماثل', en: 'Asymmetric 4' },
];

const LID_SHAPES: Array<{ v: ServingTrayLidShape; ar: string; en: string }> = [
  { v: 'rounded_square', ar: 'مربع مدور', en: 'Rounded square' },
  { v: 'circle', ar: 'دائري', en: 'Circle' },
  { v: 'none', ar: 'بدون', en: 'None' },
];

const LID_MOUNTS: Array<{ v: ServingTrayLidMountStyle; ar: string; en: string }> = [
  { v: 'drop_in', ar: 'غاطس', en: 'Drop-in' },
  { v: 'overlay', ar: 'فوقي', en: 'Overlay' },
];

const TISSUE_POSITIONS: Array<{ v: ServingTrayTissuePosition; ar: string; en: string }> = [
  { v: 'right', ar: 'يمين', en: 'Right' },
  { v: 'left', ar: 'يسار', en: 'Left' },
  { v: 'center', ar: 'وسط', en: 'Center' },
  { v: 'back', ar: 'خلف', en: 'Back' },
];

const ACCESS_MODES: Array<{ v: ServingTrayTissueAccessMode; ar: string; en: string }> = [
  { v: 'drawer', ar: 'درج', en: 'Drawer' },
  { v: 'hinged_lid', ar: 'غطاء مفصلي', en: 'Hinged lid' },
];

const SLOT_STYLES: Array<{ v: ServingTrayTissueSlotStyle; ar: string; en: string }> = [
  { v: 'oval', ar: 'بيضاوي', en: 'Oval' },
  { v: 'wave', ar: 'موجي', en: 'Wave' },
  { v: 'pill', ar: 'كبسولة', en: 'Pill' },
  { v: 'rounded_rect', ar: 'مستطيل', en: 'Rounded rect' },
];

const DECOR_MODES: Array<{ v: ServingTrayDecorMode; ar: string; en: string }> = [
  { v: 'engrave', ar: 'حفر سطحي', en: 'Engrave' },
  { v: 'cut', ar: 'فتحات مقطوعة', en: 'Cut' },
];

const PATTERNS: Array<{ v: ServingTraySidePattern; ar: string; en: string }> = [
  { v: 'islamic_geo', ar: 'هندسي إسلامي', en: 'Islamic geo' },
  { v: 'sunburst', ar: 'شمس', en: 'Sunburst' },
  { v: 'plain', ar: 'بدون', en: 'Plain' },
];

/* ────────────────────────────────────────────────────────────────────────── */
/*  Artwork upload slots                                                      */
/* ────────────────────────────────────────────────────────────────────────── */

type DecorKey = 'customSideDecor' | 'customTissueTopDecor' | 'customLidDecor';

interface DecorMeta {
  fileName?: string;
  threshold: number;
  simplification: number;
  scale: number; // percent 20..100
}

const DECOR_SLOTS: Array<{
  key: DecorKey;
  scaleKey: 'sideDecorScale' | 'tissueTopDecorScale' | 'lidDecorScale';
  ar: string;
  en: string;
  hintAr: string;
  hintEn: string;
}> = [
  {
    key: 'customSideDecor',
    scaleKey: 'sideDecorScale',
    ar: 'زخرفة الجدران الجانبية',
    en: 'Side-wall artwork',
    hintAr: 'حفر سطحي على الجدارين الجانبيين',
    hintEn: 'Engraved on the left/right walls',
  },
  {
    key: 'customTissueTopDecor',
    scaleKey: 'tissueTopDecorScale',
    ar: 'زخرفة سطح المناديل',
    en: 'Tissue-top artwork',
    hintAr: 'حفر حول فتحة المناديل (درج أو غطاء مفصلي)',
    hintEn: 'Engraved around the tissue slot (both modes)',
  },
  {
    key: 'customLidDecor',
    scaleKey: 'lidDecorScale',
    ar: 'زخرفة أغطية الخلايا',
    en: 'Cell-lid artwork',
    hintAr: 'حفر سطحي أو فتحات داخل كل غطاء',
    hintEn: 'Engraved or cut inside every lid',
  },
];

const TRACE_TARGET_MM = 100;

export function ServingTrayPanel({ lang, value, onChange, thickness }: ServingTrayPanelProps) {
  const ar = lang === 'ar';
  const [advanced, setAdvanced] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<DecorKey, string>>>({});
  const [busy, setBusy] = useState<Partial<Record<DecorKey, boolean>>>({});
  const [meta, setMeta] = useState<Partial<Record<DecorKey, DecorMeta>>>({});
  const uploadsRef = useRef<Partial<Record<DecorKey, File>>>({});
  const urlsRef = useRef<Partial<Record<DecorKey, string>>>({});
  const [, forceThumbs] = useState(0);

  useEffect(() => {
    return () => {
      for (const u of Object.values(urlsRef.current)) if (u) URL.revokeObjectURL(u);
      urlsRef.current = {};
    };
  }, []);

  const metrics = useMemo(() => {
    try {
      return servingTrayMetrics({ ...value, thickness });
    } catch {
      return null;
    }
  }, [value, thickness]);

  const preview = useMemo(() => {
    try {
      return <TrayPreview value={value} thickness={thickness} />;
    } catch {
      return null;
    }
  }, [value, thickness]);

  const metaFor = (key: DecorKey): DecorMeta =>
    meta[key] ?? { threshold: 0.5, simplification: 0.35, scale: 85 };

  /** Trace one file into upright (+Y) closed loops and push them upwards. */
  const traceFile = async (file: File, m: DecorMeta) => {
    const result = await traceFileToContours(file, {
      threshold: m.threshold,
      simplification: m.simplification,
      targetWidthMm: TRACE_TARGET_MM,
    });
    const usable = (result.contours ?? []).filter(
      (c) => c.length >= 3 && c.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))
    );
    if (usable.length === 0) {
      throw new Error(ar ? 'لم يُعثر على شكل مغلق واضح في الملف.' : 'No clear closed shape found.');
    }
    // shape-tracer works in image space (Y down); the tray is Y-up, so mirror Y.
    return usable.map((loop) => loop.map(([x, y]) => [x, -y] as [number, number]));
  };

  const handleFile = async (slot: (typeof DECOR_SLOTS)[number], file: File | undefined) => {
    if (!file) return;
    const key = slot.key;
    const m = metaFor(key);
    setBusy((b) => ({ ...b, [key]: true }));
    setErrors((e) => ({ ...e, [key]: undefined }));
    try {
      const loops = await traceFile(file, m);
      const oldUrl = urlsRef.current[key];
      if (oldUrl) URL.revokeObjectURL(oldUrl);
      uploadsRef.current[key] = file;
      urlsRef.current[key] = URL.createObjectURL(file);
      forceThumbs((n) => n + 1);
      setMeta((s) => ({ ...s, [key]: { ...m, fileName: file.name } }));
      onChange({
        [key]: loops,
        [slot.scaleKey]: m.scale / 100,
      } as Partial<ServingTrayUiState>);
    } catch (err) {
      setErrors((e) => ({
        ...e,
        [key]: ar
          ? `تعذّرت معالجة الملف: ${err instanceof Error ? err.message : 'صيغة غير مدعومة'}`
          : `Could not process file: ${err instanceof Error ? err.message : 'unsupported format'}`,
      }));
    } finally {
      setBusy((b) => ({ ...b, [key]: false }));
    }
  };

  /** Re-trace the cached upload with new tuning values (no re-upload). */
  const retrace = async (slot: (typeof DECOR_SLOTS)[number], m: DecorMeta) => {
    const key = slot.key;
    const file = uploadsRef.current[key];
    if (!file || !value[key] || value[key]!.length === 0) return;
    setBusy((b) => ({ ...b, [key]: true }));
    setErrors((e) => ({ ...e, [key]: undefined }));
    try {
      const loops = await traceFile(file, m);
      onChange({ [key]: loops } as Partial<ServingTrayUiState>);
    } catch (err) {
      setErrors((e) => ({
        ...e,
        [key]: ar
          ? `تعذّرت إعادة التتبع: ${err instanceof Error ? err.message : 'شكل غير صالح'}`
          : `Re-trace failed: ${err instanceof Error ? err.message : 'invalid shape'}`,
      }));
    } finally {
      setBusy((b) => ({ ...b, [key]: false }));
    }
  };

  const setMetaPatch = (slot: (typeof DECOR_SLOTS)[number], patch: Partial<DecorMeta>) => {
    const next = { ...metaFor(slot.key), ...patch };
    setMeta((s) => ({ ...s, [slot.key]: next }));
    return next;
  };

  const setTrace = (slot: (typeof DECOR_SLOTS)[number], patch: Partial<DecorMeta>) => {
    const next = setMetaPatch(slot, patch);
    void retrace(slot, next);
  };

  const resetDecor = (slot: (typeof DECOR_SLOTS)[number]) => {
    onChange({ [slot.key]: undefined, [slot.scaleKey]: 1 } as Partial<ServingTrayUiState>);
    uploadsRef.current[slot.key] = undefined;
    const oldUrl = urlsRef.current[slot.key];
    if (oldUrl) URL.revokeObjectURL(oldUrl);
    urlsRef.current[slot.key] = undefined;
    forceThumbs((n) => n + 1);
    setMeta((s) => ({ ...s, [slot.key]: undefined }));
    setErrors((e) => ({ ...e, [slot.key]: undefined }));
  };

  const applyAutoSize = () => {
    try {
      const sized = autoSizeServingTray({ ...value, thickness });
      onChange({ autoSize: true, width: sized.width, depth: sized.depth });
    } catch {
      /* keep the current size */
    }
  };

  const lidsActive = (value.lidShape ?? 'rounded_square') !== 'none';

  return (
    <div className="bg-[#161b24] rounded-xl border border-[#232c3b] overflow-hidden">
      <div className="px-3 py-2.5 flex items-center justify-between border-b border-[#232c3b] bg-[#161c27]">
        <span className="text-xs font-bold text-orange-400">
          {ar ? 'مولد صينية التقديم والضيافة — الأبعاد' : 'Serving & Hospitality Tray — Dimensions'}
        </span>
        <span className="text-[10px] font-mono text-slate-500">
          {metrics ? `${metrics.partCount} ${ar ? 'قطعة' : 'parts'}` : '—'}
        </span>
      </div>

      <div className="p-3 flex flex-col gap-3">
        <div className="flex gap-3">
          <div className="w-24 shrink-0 rounded-lg border border-[#232c3b] bg-[#0d1117] p-1">
            {preview}
          </div>
          <div className="flex-1 flex flex-col gap-2">
            <Slider
              label={ar ? 'عرض الصينية (داخلي)' : 'Tray width (inner)'}
              unit="mm"
              value={value.width}
              min={180}
              max={600}
              step={1}
              onChange={(v) => onChange({ width: v, autoSize: false })}
            />
            <Slider
              label={ar ? 'عمق الصينية (داخلي)' : 'Tray depth (inner)'}
              unit="mm"
              value={value.depth}
              min={150}
              max={450}
              step={1}
              onChange={(v) => onChange({ depth: v, autoSize: false })}
            />
          </div>
        </div>

        <div className="rounded-lg border border-orange-500/25 bg-orange-500/5 p-2 flex flex-col gap-2">
          <Toggle
            label={ar ? 'ضبط المقاس تلقائيًا' : 'Auto-size footprint'}
            on={value.autoSize === true}
            onChange={() => {
              if (value.autoSize === true) onChange({ autoSize: false });
              else applyAutoSize();
            }}
          />
          <Slider
            label={ar ? 'مقاس الخانة المستهدف (مم)' : 'Target cell size (mm)'}
            unit="mm"
            value={value.targetCellSize ?? 95}
            min={60}
            max={160}
            step={1}
            onChange={(v) => onChange({ targetCellSize: v })}
          />
          <button
            onClick={applyAutoSize}
            className="w-full px-2 py-1.5 rounded-lg text-[10.5px] font-black bg-gradient-to-r from-orange-500 to-amber-500 text-slate-950 hover:from-orange-400 hover:to-amber-400 cursor-pointer"
          >
            {ar ? 'ضبط المقاس المثالي الآن' : 'Apply ideal size now'}
          </button>
        </div>

        <Slider
          label={ar ? 'ارتفاع الجدار' : 'Wall height'}
          unit="mm"
          value={value.height}
          min={45}
          max={130}
          step={1}
          onChange={(v) => onChange({ height: v })}
        />

        <div className="grid grid-cols-2 gap-2">
          <Slider
            label={ar ? 'سماكة الغطاء' : 'Lid thickness'}
            unit="mm"
            value={value.lidThickness ?? 2.0}
            min={1.5}
            max={4}
            step={0.1}
            onChange={(v) => onChange({ lidThickness: v })}
          />
          <Slider
            label={ar ? 'هامش الإطار' : 'Rim margin'}
            unit="mm"
            value={value.rimMargin ?? 12}
            min={8}
            max={25}
            step={1}
            onChange={(v) => onChange({ rimMargin: v })}
          />
        </div>

        <Segment
          label={ar ? 'نمط التقسيم' : 'Layout preset'}
          options={LAYOUTS}
          value={value.layoutPreset ?? 'grid'}
          onChange={(v) => onChange({ layoutPreset: v })}
          cols={3}
        />

        {(value.layoutPreset ?? 'grid') !== 'asymmetric_4' && (
          <div className="grid grid-cols-2 gap-2">
            <Slider
              label={ar ? 'الأعمدة' : 'Columns'}
              unit=""
              value={value.cols ?? 2}
              min={1}
              max={4}
              step={1}
              onChange={(v) => onChange({ cols: v })}
            />
            <Slider
              label={ar ? 'الصفوف' : 'Rows'}
              unit=""
              value={value.rows ?? 2}
              min={1}
              max={3}
              step={1}
              onChange={(v) => onChange({ rows: v })}
            />
          </div>
        )}

        <Segment
          label={ar ? 'شكل الغطاء' : 'Lid shape'}
          options={LID_SHAPES}
          value={value.lidShape ?? 'rounded_square'}
          onChange={(v) => onChange({ lidShape: v })}
          cols={3}
        />

        {lidsActive && (
          <>
            <Segment
              label={ar ? 'طريقة تثبيت الغطاء' : 'Lid mount'}
              options={LID_MOUNTS}
              value={value.lidMountStyle ?? 'drop_in'}
              onChange={(v) => onChange({ lidMountStyle: v })}
              cols={2}
            />
            {(value.lidMountStyle ?? 'drop_in') === 'drop_in' && (
              <Slider
                label={ar ? 'خلوص الغطاء لكل جانب' : 'Lid clearance per side'}
                unit="mm"
                value={value.lidClearance ?? 0.6}
                min={0.3}
                max={1.5}
                step={0.1}
                onChange={(v) => onChange({ lidClearance: v })}
              />
            )}
            <Slider
              label={ar ? 'نصف قطر الأركان' : 'Corner radius'}
              unit="mm"
              value={value.cornerRadius ?? 10}
              min={0}
              max={25}
              step={1}
              onChange={(v) => onChange({ cornerRadius: v })}
            />
            <Toggle
              label={ar ? 'مقابض الأغطية' : 'Lid knobs'}
              on={value.includeLidKnobs !== false}
              onChange={() => onChange({ includeLidKnobs: value.includeLidKnobs === false })}
            />
            <Segment
              label={ar ? 'وضع زخرفة الأغطية' : 'Lid artwork mode'}
              options={DECOR_MODES}
              value={value.lidDecorMode ?? 'engrave'}
              onChange={(v) => onChange({ lidDecorMode: v })}
              cols={2}
            />
          </>
        )}

        <Toggle
          label={ar ? 'خزانة المناديل' : 'Tissue bay'}
          on={value.includeTissueBox !== false}
          onChange={() => onChange({ includeTissueBox: value.includeTissueBox === false })}
        />

        {value.includeTissueBox !== false && (
          <>
            <Segment
              label={ar ? 'موضع المناديل' : 'Tissue position'}
              options={TISSUE_POSITIONS}
              value={value.tissuePosition ?? 'right'}
              onChange={(v) => onChange({ tissuePosition: v })}
              cols={4}
            />
            <Slider
              label={ar ? 'عرض خزانة المناديل' : 'Tissue bay width'}
              unit="mm"
              value={value.tissueBayWidth ?? 115}
              min={85}
              max={150}
              step={1}
              onChange={(v) => onChange({ tissueBayWidth: v })}
            />
            <Segment
              label={ar ? 'طريقة الوصول' : 'Access mode'}
              options={ACCESS_MODES}
              value={value.tissueAccessMode ?? 'drawer'}
              onChange={(v) => onChange({ tissueAccessMode: v })}
              cols={2}
            />
            <Segment
              label={ar ? 'شكل فتحة المناديل' : 'Tissue slot style'}
              options={SLOT_STYLES}
              value={value.tissueSlotStyle ?? 'oval'}
              onChange={(v) => onChange({ tissueSlotStyle: v })}
              cols={4}
            />
            <div className="grid grid-cols-2 gap-2">
              <Slider
                label={ar ? 'طول فتحة المناديل' : 'Slot length'}
                unit="mm"
                value={value.tissueSlotLength ?? 110}
                min={40}
                max={200}
                step={1}
                onChange={(v) => onChange({ tissueSlotLength: v })}
              />
              <Slider
                label={ar ? 'عرض فتحة المناديل' : 'Slot width'}
                unit="mm"
                value={value.tissueSlotWidth ?? 36}
                min={22}
                max={55}
                step={1}
                onChange={(v) => onChange({ tissueSlotWidth: v })}
              />
            </div>
          </>
        )}

        {/* Artwork uploads — three independent zones */}
        <div className="rounded-lg border border-[#232c3b] p-2 flex flex-col gap-2.5">
          <div className="text-[11px] font-bold text-slate-300">
            {ar ? 'رفع الزخارف (صورة أو SVG)' : 'Artwork uploads (image or SVG)'}
          </div>
          {DECOR_SLOTS.map((slot) => {
            const has = (value[slot.key] ?? []).length > 0;
            const m = metaFor(slot.key);
            const thumb = urlsRef.current[slot.key];
            const applicable = slot.key !== 'customLidDecor' || lidsActive;
            return (
              <div
                key={slot.key}
                className={`rounded-lg border p-2 flex flex-col gap-1.5 ${
                  has ? 'border-orange-500/30 bg-orange-500/5' : 'border-[#232c3b] bg-[#12161f]'
                } ${applicable ? '' : 'opacity-50'}`}
              >
                <div className="flex items-center gap-2">
                  {thumb ? (
                    <img
                      src={thumb}
                      alt={slot.en}
                      className="w-9 h-9 rounded object-contain bg-[#0d1117] border border-[#2b3547]"
                    />
                  ) : (
                    <div className="w-9 h-9 rounded bg-[#0d1117] border border-[#2b3547] flex items-center justify-center text-[11px] text-slate-600">
                      {slot.en[0]}
                    </div>
                  )}
                  <div className="flex-1 min-w-0">
                    <div className="text-[10px] text-slate-300 font-bold truncate">
                      {ar ? slot.ar : slot.en}
                    </div>
                    {has ? (
                      <div
                        className="text-[9px] font-mono text-emerald-300 truncate"
                        title={m.fileName ?? 'uploaded'}
                      >
                        {m.fileName ?? (ar ? 'مرفوع ✓' : 'Uploaded ✓')}
                      </div>
                    ) : (
                      <div className="text-[9px] text-slate-500 truncate">
                        {ar ? slot.hintAr : slot.hintEn}
                      </div>
                    )}
                  </div>
                  <label
                    className={`shrink-0 px-2 py-1 rounded-lg text-[9.5px] font-bold bg-gradient-to-r from-orange-500 to-amber-500 text-slate-950 cursor-pointer ${
                      applicable ? 'hover:from-orange-400 hover:to-amber-400' : 'pointer-events-none'
                    }`}
                  >
                    {busy[slot.key]
                      ? ar
                        ? 'جارٍ التتبع…'
                        : 'Tracing…'
                      : ar
                        ? 'رفع'
                        : 'Upload'}
                    <input
                      type="file"
                      accept=".svg,image/png,image/jpeg,image/webp,image/svg+xml"
                      disabled={!applicable}
                      className="hidden"
                      onChange={(e) => {
                        void handleFile(slot, e.target.files?.[0]);
                        e.currentTarget.value = '';
                      }}
                    />
                  </label>
                  {has && (
                    <button
                      onClick={() => resetDecor(slot)}
                      className="shrink-0 px-2 py-1 rounded-lg text-[9.5px] font-bold bg-rose-600/20 text-rose-300 hover:bg-rose-600/30 cursor-pointer"
                    >
                      {ar ? 'حذف / افتراضي' : 'Clear / default'}
                    </button>
                  )}
                </div>

                {errors[slot.key] && (
                  <div className="text-[9px] text-rose-300 leading-snug">{errors[slot.key]}</div>
                )}

                {has && (
                  <div className="flex flex-col gap-1.5 border-t border-[#232c3b]/70 pt-1.5">
                    <Slider
                      label={ar ? 'حساسية الخلفية البيضاء' : 'White background sensitivity'}
                      unit="%"
                      value={m.threshold}
                      min={0}
                      max={1}
                      step={0.01}
                      onChange={(v) => setTrace(slot, { threshold: v })}
                      disabled={busy[slot.key]}
                    />
                    <Slider
                      label={ar ? 'تنعيم الحواف' : 'Edge smoothing'}
                      unit="%"
                      value={m.simplification}
                      min={0}
                      max={1}
                      step={0.01}
                      onChange={(v) => setTrace(slot, { simplification: v })}
                      disabled={busy[slot.key]}
                    />
                    <Slider
                      label={ar ? 'حجم الزخرفة (%)' : 'Artwork scale (％)'}
                      unit="%"
                      value={m.scale}
                      min={20}
                      max={100}
                      step={1}
                      onChange={(v) => {
                        setMetaPatch(slot, { scale: v });
                        onChange({ [slot.scaleKey]: v / 100 } as Partial<ServingTrayUiState>);
                      }}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="rounded-lg border border-[#232c3b]">
          <button
            onClick={() => setAdvanced((a) => !a)}
            className="w-full flex items-center justify-between px-3 py-2 text-[11px] font-bold text-slate-300 cursor-pointer"
          >
            <span>{ar ? 'الزخرفة والمقابض (متقدم)' : 'Decoration & handles (advanced)'}</span>
            <span className="text-slate-500">{advanced ? '▾' : '▸'}</span>
          </button>
          {advanced && (
            <div className="px-3 pb-2 flex flex-col gap-2">
              <Segment
                label={ar ? 'نمط الجدران' : 'Side pattern'}
                options={PATTERNS}
                value={value.sidePattern ?? 'islamic_geo'}
                onChange={(v) => onChange({ sidePattern: v })}
                cols={3}
              />
              <Toggle
                label={ar ? 'فتحات المقابض الجانبية' : 'Side handle openings'}
                on={value.includeSideHandles === true}
                onChange={() => onChange({ includeSideHandles: value.includeSideHandles !== true })}
              />
              <Slider
                label={ar ? 'عرض اللسان/التعشيق' : 'Tab width'}
                unit="mm"
                value={value.tabWidth ?? 10}
                min={8}
                max={16}
                step={1}
                onChange={(v) => onChange({ tabWidth: v })}
              />
              <Slider
                label={ar ? 'بروز الوش واللوح' : 'Deck / base overhang'}
                unit="mm"
                value={value.overhang ?? 6}
                min={0}
                max={12}
                step={1}
                onChange={(v) => onChange({ overhang: v })}
              />
            </div>
          )}
        </div>

        <Slider
          label={ar ? 'معاينة الحركة (الدرج / الغطاء)' : 'Mechanism preview (drawer / lid)'}
          unit="%"
          value={(value.mechanismPreview ?? 0) * 100}
          min={0}
          max={100}
          step={1}
          onChange={(v) => onChange({ mechanismPreview: v / 100 })}
        />

        {metrics && (
          <div className="rounded-lg border border-orange-500/30 bg-orange-500/10 px-2 py-1.5 flex flex-col gap-1">
            <div className="flex items-center justify-between text-[10px]">
              <span className="text-slate-400">{ar ? 'الخلايا / القواطع' : 'Cells / dividers'}</span>
              <span className="font-mono font-black text-orange-300">
                {metrics.cellCount} / {metrics.dividerCount}
              </span>
            </div>
            <div className="flex items-center justify-between text-[10px]">
              <span className="text-slate-400">{ar ? 'الأغطية' : 'Lids'}</span>
              <span className="font-mono text-slate-300">{metrics.lidCount}</span>
            </div>
            {metrics.bayW !== null && (
              <div className="flex items-center justify-between text-[10px]">
                <span className="text-slate-400">{ar ? 'عرض خزانة المناديل' : 'Bay width'}</span>
                <span className="font-mono text-slate-300">{metrics.bayW.toFixed(1)} mm</span>
              </div>
            )}
            {metrics.drawerClearanceX !== null && (
              <div className="flex items-center justify-between text-[10px]">
                <span className="text-slate-400">{ar ? 'خلوص الدرج لكل جانب' : 'Drawer clearance/side'}</span>
                <span className="font-mono text-emerald-300">
                  {metrics.drawerClearanceX.toFixed(2)} mm
                </span>
              </div>
            )}
            {metrics.hingeAxisZ !== null && (
              <div className="flex items-center justify-between text-[10px]">
                <span className="text-slate-400">{ar ? 'محور المفصلة (Z)' : 'Hinge axis (Z)'}</span>
                <span className="font-mono text-slate-300">{metrics.hingeAxisZ.toFixed(1)} mm</span>
              </div>
            )}
            <div className="flex items-center justify-between text-[10px]">
              <span className="text-slate-400">{ar ? 'أصغر عنصر' : 'Minimal feature'}</span>
              <span className="font-mono text-slate-300">{metrics.minimalFeatureMm.toFixed(2)} mm</span>
            </div>
          </div>
        )}

        <div className="text-[9.5px] leading-snug text-slate-500">
          {ar
            ? 'التعشيقات الثابتة بخلوص صفر (kerf = 0). الأجزاء المتحركة فقط (الأغطية الغاطسة والدرج والمفصلة) لها خلوص صريح ومعزول.'
            : 'Fixed joints are cut at zero clearance (kerf = 0). Only moving parts (drop-in lids, drawer, hinge) carry explicit isolated clearance.'}
        </div>
      </div>
    </div>
  );
}
