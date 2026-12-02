/**
 * QuadLantern properties panel — Arabic-first controls for the N-sided
 * (4/5/6), 3-tier Ramadan lantern generator.
 *
 * The panel only reports the lantern's own dimensions upwards; the global
 * material thickness lives in the Manufacturing section and is passed through
 * the normal generator params. A live metric strip shows the true slant angles
 * and part count so the tilt reads correctly before opening the 3D view.
 *
 * Custom slots accept raster images (PNG / JPG / WebP) AND SVG files. Every
 * upload is traced 100% client-side with `shape-tracer.ts`: a white
 * background is removed (border flood-fill + luminance threshold), all
 * significant closed contours are extracted (multi-island for inner cutouts),
 * simplified (RDP) and normalised. A cached copy of the file lets the live
 * `حساسية الخلفية البيضاء` / `تنعيم الحواف` sliders re-trace the SAME
 * upload without re-picking it. The generator re-runs its own fitContours
 * guard, so mechanical slots/tabs always survive at kerf = clearance = 0.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  quadLanternMetrics,
  type QuadLanternCrownStyle,
  type QuadLanternCustomOverride,
  type QuadLanternCutoutStyle,
  type QuadLanternOptions,
  type QuadLanternOverrideMode,
} from '../../engine-2d/generators/quad-lantern';
import { traceFileToContours } from '../../engine-2d/shape-tracer';
import { NumberField } from './NumberField';

export type QuadLanternUiState = Omit<QuadLanternOptions, 'thickness'>;

export const QUAD_LANTERN_DEFAULTS: QuadLanternUiState = {
  sideCount: 4,
  totalHeight: 240,
  baseBottomDiameter: 105,
  waistDiameter: 82,
  crownDiameter: 126,
  domeTopDiameter: 54,
  skirtRatio: 0.22,
  bodyRatio: 0.52,
  domeRatio: 0.26,
  cutoutStyle: 'classic_ramadan',
  crownStyle: 'ogee',
  includeHangingRing: true,
  includeTopCap: true,
  includeLEDOpening: true,
  customMainBody: null,
  customBaseSkirt: null,
  customBasePlate: null,
};

interface QuadLanternPanelProps {
  lang: 'ar' | 'en';
  value: QuadLanternUiState;
  onChange: (patch: Partial<QuadLanternUiState>) => void;
  thickness: number;
}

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

const CURVE_V = 0.62;

/** Simple front-elevation silhouette preview (normalised into a 64 × 88 box). */
function LanternPreview({ value }: { value: QuadLanternUiState }) {
  const path = useMemo(() => {
    const H = value.totalHeight;
    const Wb = value.baseBottomDiameter;
    const Ww = value.waistDiameter;
    const Wc = value.crownDiameter;
    const Wd = value.domeTopDiameter;
    const domeBase = Math.max(Wd, Wc * 0.72);
    const sr = value.skirtRatio ?? 0.22;
    const br = value.bodyRatio ?? 0.52;
    const dr = value.domeRatio ?? 0.26;
    const sum = sr + br + dr || 1;
    const zWaist = (H * sr) / sum;
    const zCrown = zWaist + (H * br) / sum;
    const zDome = zCrown + (H * dr) / sum;
    const capW = Wd + 12;
    const ringR = Math.max(4, Math.min(0.16 * H, (H - zDome - 2.6) / 2));
    const maxW = Math.max(Wb, Wc, capW, domeBase) * 1.05;
    const s = Math.min(56 / maxW, 78 / H);
    const ox = 32;
    const oy = 84;
    const X = (x: number) => (ox + x * s).toFixed(2);
    const Y = (y: number) => (oy - y * s).toFixed(2);
    const top = zDome + 2.6;
    const ringTop = top + 2 * ringR;
    const ogee = value.crownStyle !== 'straight';
    return [
      `M ${X(-Wb / 2)} ${Y(0)}`,
      `L ${X(-Ww / 2)} ${Y(zWaist)}`,
      `L ${X(-Wc / 2)} ${Y(zCrown)}`,
      ogee
        ? `C ${X(-Wc * CURVE_V)} ${Y(zCrown + 2)}, ${X(-Wd * CURVE_V)} ${Y(zDome - 2)}, ${X(-Wd / 2)} ${Y(zDome)}`
        : `L ${X(-Wd / 2)} ${Y(zDome)}`,
      `L ${X(-capW / 2)} ${Y(top)}`,
      `L ${X(capW / 2)} ${Y(top)}`,
      `L ${X(Wd / 2)} ${Y(zDome)}`,
      ogee
        ? `C ${X(Wd * CURVE_V)} ${Y(zDome - 2)}, ${X(Wc * CURVE_V)} ${Y(zCrown + 2)}, ${X(Wc / 2)} ${Y(zCrown)}`
        : `L ${X(Wc / 2)} ${Y(zCrown)}`,
      `L ${X(Ww / 2)} ${Y(zWaist)}`,
      `L ${X(Wb / 2)} ${Y(0)}`,
      'Z',
      // hanging ring
      `M ${X(-ringR)} ${Y(ringTop)}`,
      `a ${(ringR * s).toFixed(2)} ${(ringR * s).toFixed(2)} 0 1 0 ${(ringR * 2 * s).toFixed(2)} 0`,
      `a ${(ringR * s).toFixed(2)} ${(ringR * s).toFixed(2)} 0 1 0 ${(-ringR * 2 * s).toFixed(2)} 0`,
      'Z',
    ].join(' ');
  }, [value]);

  return (
    <svg viewBox="0 0 64 88" className="w-full h-full" aria-hidden="true">
      <path
        d={path}
        fill="rgba(251,146,60,0.14)"
        stroke="#fb923c"
        strokeWidth="1.1"
        strokeLinejoin="round"
        fillRule="evenodd"
      />
    </svg>
  );
}

type SlotKey = 'customMainBody' | 'customBaseSkirt' | 'customBasePlate';

const SLOTS: Array<{
  key: SlotKey;
  ar: string;
  en: string;
  hintAr: string;
  hintEn: string;
  defaultMode: QuadLanternOverrideMode;
}> = [
  {
    key: 'customMainBody',
    ar: 'الجسم الرئيسي',
    en: 'Main body',
    hintAr: 'فتحة داخلية (تفريغ) أو شكل خارجي',
    hintEn: 'Inner cutout (void) or outer profile',
    defaultMode: 'outer',
  },
  {
    key: 'customBaseSkirt',
    ar: 'جوانب القاعدة',
    en: 'Base skirt',
    hintAr: 'فتحة داخلية أو شكل القدم/الجانب',
    hintEn: 'Inner cutout or foot/side silhouette',
    defaultMode: 'outer',
  },
  {
    key: 'customBasePlate',
    ar: 'لوح القاعدة',
    en: 'Bottom plate',
    hintAr: 'إطار خارجي أو فتحة مركزية',
    hintEn: 'Outer rim or central cutout',
    defaultMode: 'inner',
  },
];

/** Per-slot trace tuning state (live re-trace of the cached upload). */
interface SlotTraceOpts {
  threshold: number;
  simplification: number;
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

const TRACE_TARGET_MM = 200;

export function QuadLanternPanel({ lang, value, onChange, thickness }: QuadLanternPanelProps) {
  const ar = lang === 'ar';
  const [errors, setErrors] = useState<Partial<Record<SlotKey, string>>>({});
  const [busy, setBusy] = useState<Partial<Record<SlotKey, boolean>>>({});
  const [advanced, setAdvanced] = useState(false);
  const [traceOpts, setTraceOpts] = useState<Partial<Record<SlotKey, SlotTraceOpts>>>({});
  // Cached <File> per slot so the live sliders can re-trace without re-upload.
  const uploadsRef = useRef<Partial<Record<SlotKey, File>>>({});
  // Object URLs for the per-slot preview thumbnails (revoked on replace/unmount).
  const urlsRef = useRef<Partial<Record<SlotKey, string>>>({});
  const [, forceThumbs] = useState(0);

  useEffect(() => {
    return () => {
      for (const u of Object.values(urlsRef.current)) if (u) URL.revokeObjectURL(u);
      urlsRef.current = {};
    };
  }, []);

  const metrics = useMemo(() => {
    try {
      return quadLanternMetrics({ ...value, thickness });
    } catch {
      return null;
    }
  }, [value, thickness]);

  const styles: Array<{ id: QuadLanternCutoutStyle; ar: string; en: string }> = [
    { id: 'classic_ramadan', ar: 'نجوم وهلال', en: 'Ramadan classic' },
    { id: 'windows', ar: 'نوافذ مقوسة', en: 'Arched windows' },
    { id: 'plain', ar: 'بدون زخرفة', en: 'Plain' },
  ];

  const crowns: Array<{ id: QuadLanternCrownStyle; ar: string; en: string }> = [
    { id: 'ogee', ar: 'مقوس (أوجي)', en: 'Ogee' },
    { id: 'straight', ar: 'مستقيم', en: 'Straight' },
  ];

  const sides: Array<{ v: number; ar: string; en: string }> = [
    { v: 4, ar: 'رباعي', en: '4' },
    { v: 5, ar: 'خماسي', en: '5' },
    { v: 6, ar: 'سداسي', en: '6' },
  ];

  /** Normalise the three tier ratios so they always sum to 1. */
  const setRatio = (which: 'skirt' | 'body' | 'dome', pct: number) => {
    const cur = {
      skirt: value.skirtRatio ?? 0.22,
      body: value.bodyRatio ?? 0.52,
      dome: value.domeRatio ?? 0.26,
    };
    const next = { ...cur, [which]: Math.max(0.05, Math.min(0.9, pct / 100)) };
    const others = (['skirt', 'body', 'dome'] as const).filter((k) => k !== which);
    const targetRest = 1 - next[which];
    const oldRest = cur[others[0]] + cur[others[1]] || 1;
    next[others[0]] = (cur[others[0]] / oldRest) * targetRest;
    next[others[1]] = (cur[others[1]] / oldRest) * targetRest;
    onChange({ skirtRatio: next.skirt, bodyRatio: next.body, domeRatio: next.dome });
  };

  const patchOverride = (key: SlotKey, override: QuadLanternCustomOverride | null) => {
    onChange({ [key]: override } as Partial<QuadLanternUiState>);
  };

  /** Patch a transform field on an existing override (never re-traces). */
  const patchTransform = (
    key: SlotKey,
    patch: Partial<Pick<QuadLanternCustomOverride, 'scale' | 'offsetX' | 'offsetY' | 'flipX' | 'flipY'>>
  ) => {
    const ov = value[key];
    if (!ov) return;
    patchOverride(key, { ...ov, ...patch });
  };

  const optsFor = (key: SlotKey): SlotTraceOpts =>
    traceOpts[key] ?? { threshold: 0.5, simplification: 0.35 };

  /** Trace a File into its closed contours (multi-island), validating the result. */
  const traceFile = async (key: SlotKey, file: File, threshold: number, simplification: number) => {
    const result = await traceFileToContours(file, {
      threshold,
      simplification,
      targetWidthMm: TRACE_TARGET_MM,
    });
    const usable = (result.contours ?? []).filter((c) => {
      if (c.length < 3) return false;
      // Closed + finite only — never feed a broken contour to the generator.
      return c.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
    });
    if (usable.length === 0) {
      throw new Error(ar ? 'لم يُعثر على شكل مغلق واضح في الملف.' : 'No clear closed shape found in the file.');
    }
    return usable;
  };

  const handleFile = async (key: SlotKey, file: File | undefined) => {
    if (!file) return;
    setBusy((b) => ({ ...b, [key]: true }));
    setErrors((e) => ({ ...e, [key]: undefined }));
    try {
      const o = optsFor(key);
      const contours = await traceFile(key, file, o.threshold, o.simplification);
      const meta = SLOTS.find((s) => s.key === key)!;
      // Cache the upload so the live tuning sliders can re-trace it later.
      const oldUrl = urlsRef.current[key];
      if (oldUrl) URL.revokeObjectURL(oldUrl);
      uploadsRef.current[key] = file;
      urlsRef.current[key] = URL.createObjectURL(file);
      forceThumbs((n) => n + 1);
      patchOverride(key, {
        contours,
        mode: meta.defaultMode,
        fileName: file.name,
        scale: 0.85, // default 85% — the user fine-tunes with the sliders
        offsetX: 0,
        offsetY: 0,
        flipX: false,
        flipY: false,
      });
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

  /** Re-trace the cached upload with new live-tune settings (no re-upload). */
  const retrace = async (key: SlotKey, threshold: number, simplification: number) => {
    const file = uploadsRef.current[key];
    const ov = value[key] ?? null;
    if (!file || !ov) return;
    setBusy((b) => ({ ...b, [key]: true }));
    setErrors((e) => ({ ...e, [key]: undefined }));
    try {
      const contours = await traceFile(key, file, threshold, simplification);
      patchOverride(key, { ...ov, contours });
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

  const setTrace = (key: SlotKey, patch: Partial<SlotTraceOpts>) => {
    const next = { ...optsFor(key), ...patch };
    setTraceOpts((t) => ({ ...t, [key]: next }));
    void retrace(key, next.threshold, next.simplification);
  };

  const resetOverride = (key: SlotKey) => {
    patchOverride(key, null);
    uploadsRef.current[key] = undefined;
    const oldUrl = urlsRef.current[key];
    if (oldUrl) URL.revokeObjectURL(oldUrl);
    urlsRef.current[key] = undefined;
    forceThumbs((n) => n + 1);
    setTraceOpts((t) => {
      const n = { ...t };
      delete n[key];
      return n;
    });
    setErrors((e) => ({ ...e, [key]: undefined }));
  };

  const modeMeta: Record<QuadLanternOverrideMode, { ar: string; en: string }> = {
    inner: { ar: 'فتحة داخلية', en: 'Inner cutout' },
    outer: { ar: 'شكل خارجي', en: 'Outer profile' },
  };

  return (
    <div className="bg-[#161b24] rounded-xl border border-[#232c3b] overflow-hidden">
      <div className="px-3 py-2.5 flex items-center justify-between border-b border-[#232c3b] bg-[#161c27]">
        <span className="text-xs font-bold text-orange-400">
          {ar ? 'مولد الفانوس (رباعي / سداسي) — الأبعاد' : 'Ramadan Lantern (4–6 Sides) — Dimensions'}
        </span>
        <span className="text-[10px] font-mono text-slate-500">
          {metrics ? `${metrics.partCount} ${ar ? 'قطعة' : 'parts'}` : '—'}
        </span>
      </div>

      <div className="p-3 flex flex-col gap-3">
        <div className="flex gap-3">
          <div className="w-20 shrink-0 rounded-lg border border-[#232c3b] bg-[#0d1117] p-1">
            <LanternPreview value={value} />
          </div>
          <div className="flex-1 flex flex-col gap-2">
            <div>
              <div className="text-[11px] font-bold text-slate-300 mb-1">
                {ar ? 'عدد الأضلاع' : 'Sides'}
              </div>
              <div className="grid grid-cols-3 gap-1">
                {sides.map((s) => (
                  <button
                    key={s.v}
                    onClick={() => onChange({ sideCount: s.v })}
                    className={`px-1 py-1 rounded-lg text-[10px] font-bold transition cursor-pointer ${
                      value.sideCount === s.v
                        ? 'bg-orange-500 text-white'
                        : 'bg-[#1e2633] text-slate-300 hover:bg-[#2b3547]'
                    }`}
                  >
                    {ar ? s.ar : s.en}
                  </button>
                ))}
              </div>
            </div>
            <Slider
              label={ar ? 'الارتفاع الكلي' : 'Total height'}
              unit="mm"
              value={value.totalHeight}
              min={120}
              max={550}
              step={5}
              onChange={(v) => onChange({ totalHeight: v })}
            />
          </div>
        </div>

        <Slider
          label={ar ? 'قطر القاعدة (مسطّح)' : 'Base diameter (flat-to-flat)'}
          unit="mm"
          value={value.baseBottomDiameter}
          min={40}
          max={220}
          step={1}
          onChange={(v) => onChange({ baseBottomDiameter: v })}
        />
        <Slider
          label={ar ? 'قطر الوسط (مسطّح)' : 'Waist diameter (flat-to-flat)'}
          unit="mm"
          value={value.waistDiameter}
          min={30}
          max={200}
          step={1}
          onChange={(v) => onChange({ waistDiameter: v })}
        />
        <Slider
          label={ar ? 'قطر التاج (مسطّح)' : 'Crown diameter (flat-to-flat)'}
          unit="mm"
          value={value.crownDiameter}
          min={30}
          max={240}
          step={1}
          onChange={(v) => onChange({ crownDiameter: v })}
        />
        <Slider
          label={ar ? 'قطر قمة القبة (مسطّح)' : 'Dome top diameter (flat-to-flat)'}
          unit="mm"
          value={value.domeTopDiameter}
          min={20}
          max={160}
          step={1}
          onChange={(v) => onChange({ domeTopDiameter: v })}
        />

        {/* Tier ratios (advanced) */}
        <div className="rounded-lg border border-[#232c3b]">
          <button
            onClick={() => setAdvanced((a) => !a)}
            className="w-full flex items-center justify-between px-3 py-2 text-[11px] font-bold text-slate-300 cursor-pointer"
          >
            <span>{ar ? 'نِسب الطوابق (متقدم)' : 'Tier ratios (advanced)'}</span>
            <span className="text-slate-500">{advanced ? '▾' : '▸'}</span>
          </button>
          {advanced && (
            <div className="px-3 pb-2 flex flex-col gap-2">
              <Slider
                label={ar ? 'جوانب القاعدة' : 'Base skirt'}
                unit="%"
                value={(value.skirtRatio ?? 0.22) * 100}
                min={10}
                max={50}
                step={1}
                onChange={(v) => setRatio('skirt', v)}
              />
              <Slider
                label={ar ? 'الجسم' : 'Body'}
                unit="%"
                value={(value.bodyRatio ?? 0.52) * 100}
                min={20}
                max={70}
                step={1}
                onChange={(v) => setRatio('body', v)}
              />
              <Slider
                label={ar ? 'القبة' : 'Dome'}
                unit="%"
                value={(value.domeRatio ?? 0.26) * 100}
                min={10}
                max={50}
                step={1}
                onChange={(v) => setRatio('dome', v)}
              />
              <div className="text-[9px] text-slate-500">
                {ar ? 'تُطبَّع النسب تلقائيًا لتساوي 100%.' : 'Ratios are auto-normalised to 100%.'}
              </div>
            </div>
          )}
        </div>

        <div>
          <div className="text-[11px] font-bold text-slate-300 mb-1.5">
            {ar ? 'نمط الزخرفة' : 'Cutout style'}
          </div>
          <div className="grid grid-cols-3 gap-1">
            {styles.map((m) => (
              <button
                key={m.id}
                onClick={() => onChange({ cutoutStyle: m.id })}
                className={`px-1 py-1.5 rounded-lg text-[10px] font-bold transition cursor-pointer ${
                  value.cutoutStyle === m.id
                    ? 'bg-orange-500 text-white'
                    : 'bg-[#1e2633] text-slate-300 hover:bg-[#2b3547]'
                }`}
              >
                {ar ? m.ar : m.en}
              </button>
            ))}
          </div>
        </div>

        <div>
          <div className="text-[11px] font-bold text-slate-300 mb-1.5">
            {ar ? 'شكل التاج' : 'Crown style'}
          </div>
          <div className="grid grid-cols-2 gap-1">
            {crowns.map((m) => (
              <button
                key={m.id}
                onClick={() => onChange({ crownStyle: m.id })}
                className={`px-1 py-1.5 rounded-lg text-[10px] font-bold transition cursor-pointer ${
                  (value.crownStyle ?? 'ogee') === m.id
                    ? 'bg-orange-500 text-white'
                    : 'bg-[#1e2633] text-slate-300 hover:bg-[#2b3547]'
                }`}
              >
                {ar ? m.ar : m.en}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <Toggle
            label={ar ? 'حلقة التعليق' : 'Hanging ring'}
            on={value.includeHangingRing !== false}
            onChange={() => onChange({ includeHangingRing: value.includeHangingRing === false })}
          />
          <Toggle
            label={ar ? 'غطاء القمة' : 'Top cap'}
            on={value.includeTopCap !== false}
            onChange={() => onChange({ includeTopCap: value.includeTopCap === false })}
          />
          <Toggle
            label={ar ? 'فتحة الإضاءة (LED)' : 'LED opening'}
            on={value.includeLEDOpening !== false}
            onChange={() => onChange({ includeLEDOpening: value.includeLEDOpening === false })}
          />
        </div>

        {/* Custom image / SVG overrides */}
        <div className="rounded-lg border border-[#232c3b] p-2 flex flex-col gap-2.5">
          <div className="text-[11px] font-bold text-slate-300">
            {ar ? 'تخصيص بالصورة أو SVG' : 'Customize with image or SVG'}
          </div>
          {SLOTS.map((slot) => {
            const ov = value[slot.key] ?? null;
            const o = optsFor(slot.key);
            const thumb = urlsRef.current[slot.key];
            return (
              <div
                key={slot.key}
                className={`rounded-lg border p-2 flex flex-col gap-1.5 ${
                  ov ? 'border-orange-500/30 bg-orange-500/5' : 'border-[#232c3b] bg-[#12161f]'
                }`}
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
                    {ov ? (
                      <div className="text-[9px] font-mono text-emerald-300 truncate" title={ov.fileName}>
                        {ov.fileName ?? (ar ? 'مرفوع ✓' : 'Uploaded ✓')}
                      </div>
                    ) : (
                      <div className="text-[9px] text-slate-500 truncate">{ar ? slot.hintAr : slot.hintEn}</div>
                    )}
                  </div>
                  <label className="shrink-0 px-2 py-1 rounded-lg text-[9.5px] font-bold bg-gradient-to-r from-orange-500 to-amber-500 text-slate-950 hover:from-orange-400 hover:to-amber-400 cursor-pointer">
                    {busy[slot.key] ? (ar ? 'جارٍ التتبع…' : 'Tracing…') : ar ? 'رفع صورة أو SVG' : 'Upload image or SVG'}
                    <input
                      type="file"
                      accept=".svg,image/png,image/jpeg,image/webp,image/svg+xml"
                      className="hidden"
                      onChange={(e) => {
                        void handleFile(slot.key, e.target.files?.[0]);
                        e.currentTarget.value = '';
                      }}
                    />
                  </label>
                  {ov && (
                    <button
                      onClick={() => resetOverride(slot.key)}
                      className="shrink-0 px-2 py-1 rounded-lg text-[9.5px] font-bold bg-rose-600/20 text-rose-300 hover:bg-rose-600/30 cursor-pointer"
                    >
                      {ar ? 'حذف / افتراضي' : 'Clear / default'}
                    </button>
                  )}
                </div>

                {ov && (
                  <>
                    {/* Inner / outer mode */}
                    <div className="grid grid-cols-2 gap-1">
                      {(['inner', 'outer'] as QuadLanternOverrideMode[]).map((mode) => (
                        <button
                          key={mode}
                          disabled={busy[slot.key]}
                          onClick={() => patchOverride(slot.key, { ...ov, mode })}
                          className={`px-1.5 py-1 rounded text-[9.5px] font-bold transition cursor-pointer ${
                            ov.mode === mode
                              ? 'bg-orange-500 text-white'
                              : 'bg-[#1e2633] text-slate-400 hover:bg-[#2b3547]'
                          }`}
                        >
                          {ar ? modeMeta[mode].ar : modeMeta[mode].en}
                        </button>
                      ))}
                    </div>

                    {/* Live tuning (re-traces the cached upload, no re-pick) */}
                    <div className="flex flex-col gap-1.5">
                      <Slider
                        label={ar ? 'حساسية الخلفية البيضاء' : 'White background sensitivity'}
                        unit="%"
                        value={o.threshold}
                        min={0}
                        max={1}
                        step={0.01}
                        onChange={(v) => setTrace(slot.key, { threshold: v })}
                      />
                      <Slider
                        label={ar ? 'تنعيم الحواف' : 'Edge smoothing'}
                        unit="%"
                        value={o.simplification}
                        min={0}
                        max={1}
                        step={0.01}
                        onChange={(v) => setTrace(slot.key, { simplification: v })}
                      />
                    </div>

                    {/* Transform: scale, offsets, flips */}
                    <div className="flex flex-col gap-1.5 border-t border-[#232c3b]/70 pt-1.5">
                      <Slider
                        label={ar ? 'حجم الشكل / الزخرفة (%)' : 'Artwork scale (％)'}
                        unit="%"
                        value={(ov.scale ?? 1) * 100}
                        min={20}
                        max={120}
                        step={1}
                        onChange={(v) =>
                          patchTransform(slot.key, { scale: Math.max(0.2, Math.min(1.2, v / 100)) })
                        }
                      />
                      <Slider
                        label={ar ? 'إزاحة رأسية Y (مم)' : 'Vertical offset Y (mm)'}
                        unit="mm"
                        value={ov.offsetY ?? 0}
                        min={-30}
                        max={30}
                        step={1}
                        onChange={(v) => patchTransform(slot.key, { offsetY: v })}
                      />
                      <Slider
                        label={ar ? 'إزاحة أفقية X (مم)' : 'Horizontal offset X (mm)'}
                        unit="mm"
                        value={ov.offsetX ?? 0}
                        min={-25}
                        max={25}
                        step={1}
                        onChange={(v) => patchTransform(slot.key, { offsetX: v })}
                      />
                      <div className="grid grid-cols-2 gap-1">
                        <button
                          onClick={() => patchTransform(slot.key, { flipY: !(ov.flipY ?? false) })}
                          className={`px-1.5 py-1 rounded text-[9.5px] font-bold transition cursor-pointer ${
                            ov.flipY
                              ? 'bg-orange-500 text-white'
                              : 'bg-[#1e2633] text-slate-400 hover:bg-[#2b3547]'
                          }`}
                        >
                          {ar ? 'قلب رأسي ↕' : 'Flip vertical ↕'}
                        </button>
                        <button
                          onClick={() => patchTransform(slot.key, { flipX: !(ov.flipX ?? false) })}
                          className={`px-1.5 py-1 rounded text-[9.5px] font-bold transition cursor-pointer ${
                            ov.flipX
                              ? 'bg-orange-500 text-white'
                              : 'bg-[#1e2633] text-slate-400 hover:bg-[#2b3547]'
                          }`}
                        >
                          {ar ? 'قلب أفقي ↔' : 'Flip horizontal ↔'}
                        </button>
                      </div>
                    </div>
                    <div className="text-[9px] text-slate-500 leading-snug">
                      {ar
                        ? 'يُعاد التتبع تلقائيًا مع كل تعديل — القفل الميكانيكي (الفتحات واللسانات) يبقى كما هو.'
                        : 'Live re-trace on every change — mechanical slots and tabs always survive.'}
                    </div>
                  </>
                )}

                {errors[slot.key] && (
                  <div className="text-[9.5px] text-rose-400 leading-snug">{errors[slot.key]}</div>
                )}
              </div>
            );
          })}
        </div>

        {metrics && (
          <div className="rounded-lg border border-orange-500/30 bg-orange-500/10 px-2 py-1.5 flex flex-col gap-1">
            <div className="flex items-center justify-between text-[10px]">
              <span className="text-slate-400">{ar ? 'زوايا الميل الحقيقية' : 'True slant angles'}</span>
              <span className="font-mono font-black text-orange-300">
                {metrics.skirtAngleDeg.toFixed(1)}° / {metrics.bodyAngleDeg.toFixed(1)}° /{' '}
                {metrics.domeAngleDeg.toFixed(1)}°
              </span>
            </div>
            <div className="flex items-center justify-between text-[10px]">
              <span className="text-slate-400">{ar ? 'أطوال الميل' : 'Slant lengths'}</span>
              <span className="font-mono text-slate-300">
                {metrics.skirtSlantLength.toFixed(1)} / {metrics.bodySlantLength.toFixed(1)} /{' '}
                {metrics.domeSlantLength.toFixed(1)} mm
              </span>
            </div>
            <div className="flex items-center justify-between text-[10px]">
              <span className="text-slate-400">{ar ? 'سماكة الشق' : 'Slot thickness'}</span>
              <span className="font-mono text-emerald-300">
                {(metrics.thickness / Math.max(0.2, Math.cos((metrics.bodyAngleDeg * Math.PI) / 180))).toFixed(3)} mm
              </span>
            </div>
          </div>
        )}

        <div className="text-[9.5px] leading-snug text-slate-500">
          {ar
            ? 'الجسم والقواعد تُقصّ بارتفاع الميل الحقيقي وتُميل بزاوية دقيقة لتتعاشق مع الألواح الأفقية الثلاثة.'
            : 'Panels are cut at the true slant length and tilted by the exact angle so they interlock with the three horizontal plates.'}
        </div>
      </div>
    </div>
  );
}
