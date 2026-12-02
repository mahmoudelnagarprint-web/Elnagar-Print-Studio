/**
 * Elnagar Print Laser Studio — محرك التعشيق الذكي (خصائص التعشيق)
 *
 * The authoritative Arabic control surface for the studio-wide
 * `SmartJoineryEngine` contract. One `JoineryConfig` drives EVERY native
 * generator: tab distribution mode, tab width, finger count, corner margin,
 * gap ratio, material thickness and the press/kerf calibration presets.
 *
 * Layout rules:
 *  - Every slider is paired with a `NumberField` so exact millimetres can be
 *    typed (clamped + snapped by the shared component).
 *  - The slider that does NOT apply to the current `distributionMode` is kept
 *    interactable but visually de-emphasised (inactive), never hidden.
 *  - The live telemetry card is read straight from the generated parts'
 *    `JointRecord`s; it never invents numbers.
 *
 * The panel is RTL Arabic and matches the dark-slate palette used by the rest
 * of the properties sidebar (`bg-[#161b24]` cards, `border-[#232c3b]`).
 */

import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  Sparkles,
  Wrench,
} from 'lucide-react';
import {
  JOINERY_PRESETS,
  exportedSlotWidth,
  exportedTabWidth,
  type JoineryConfig,
  type JoineryTelemetry,
} from '../../engine-2d/joinery-engine';
import { NumberField } from './NumberField';

export interface JoinerySettingsPanelProps {
  /** Live authoritative joinery configuration (normalised). */
  config: JoineryConfig;
  /** Merge a partial patch into the live configuration. */
  onChange: (patch: Partial<JoineryConfig>) => void;
  /** Live telemetry gathered from the currently generated parts. */
  telemetry?: JoineryTelemetry;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Small building blocks                                                    */
/* ────────────────────────────────────────────────────────────────────────── */

interface SliderRowProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  /** false → the field does not apply to the current distribution mode. */
  active?: boolean;
  /** Tailwind accent class for the range thumb (e.g. `accent-orange-500`). */
  accentClass: string;
  inputClassName?: string;
  hint?: string;
  onChange: (v: number) => void;
}

function SliderRow({
  label,
  value,
  min,
  max,
  step,
  unit,
  active = true,
  accentClass,
  inputClassName,
  hint,
  onChange,
}: SliderRowProps) {
  return (
    <div
      className={`flex flex-col gap-1 transition-opacity ${
        active ? '' : 'opacity-40'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <label className="text-[11px] text-slate-400 font-medium leading-tight">
          {label}
        </label>
        <NumberField
          value={value}
          min={min}
          max={max}
          step={step}
          unit={unit}
          onChange={onChange}
          inputClassName={inputClassName}
        />
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className={`w-full h-1.5 bg-[#232c3b] rounded-lg appearance-none cursor-pointer ${accentClass}`}
      />
      {hint && (
        <span className="text-[9.5px] text-slate-500 leading-tight">{hint}</span>
      )}
    </div>
  );
}

function StatCell({
  label,
  value,
  tone = 'text-slate-200',
  hint,
}: {
  label: string;
  value: string;
  tone?: string;
  hint?: string;
}) {
  return (
    <div className="rounded-md bg-[#12161f] border border-[#232c3b] px-2 py-1.5 flex flex-col gap-0.5 min-w-0">
      <span className="text-[9px] text-slate-500 leading-tight truncate">{label}</span>
      <span className={`text-[12px] font-mono font-bold leading-tight truncate ${tone}`}>
        {value}
      </span>
      {hint && (
        <span className="text-[8.5px] text-slate-600 leading-tight truncate">{hint}</span>
      )}
    </div>
  );
}

const MODES: ReadonlyArray<{
  id: JoineryConfig['distributionMode'];
  label: string;
  hint: string;
}> = [
  { id: 'auto', label: 'تلقائي ذكي', hint: 'يستنتج عدد الأسنان من عرض السن والمقاس' },
  { id: 'fixed_width', label: 'عرض سن ثابت', hint: 'يثبّت عرض السن ويحسب العدد المناسب' },
  { id: 'fixed_count', label: 'عدد أسنان محدد', hint: 'يثبّت عدد الأسنان ويحسب العرض' },
];

/* ────────────────────────────────────────────────────────────────────────── */
/*  Panel                                                                    */
/* ────────────────────────────────────────────────────────────────────────── */

export function JoinerySettingsPanel({
  config,
  onChange,
  telemetry,
}: JoinerySettingsPanelProps) {
  const [advancedOpen, setAdvancedOpen] = useState(false);

  // Mode-dependent emphasis: `fixed_count` fixes the count, everything else
  // drives the layout from the tab width.
  const tabWidthActive = config.distributionMode !== 'fixed_count';
  const fingerCountActive = config.distributionMode === 'fixed_count';

  // Cheap authoritative 1:1 difference for the current calibration. With the
  // default preset this is exactly 0.000 mm; the CLI gate remains the final
  // world-space verifier, which the label states explicitly.
  const theoreticalWidthDiff = Math.abs(
    exportedTabWidth(config.tabWidth, config.kerf) -
      exportedSlotWidth(config.tabWidth, config)
  );
  const worstError =
    telemetry?.maxTabSlotWidthDiff ?? theoreticalWidthDiff;

  const totalJoints = telemetry?.totalJoints ?? 0;
  const pairedJoints = telemetry?.pairedJoints ?? 0;
  const clampedEdges = telemetry?.clampedEdges ?? 0;
  const warnings = telemetry?.warnings ?? [];
  const effectiveTabByDepth =
    telemetry?.effectiveTabByDepth ??
    `${config.thickness.toFixed(1)} × ${config.thickness.toFixed(1)}`;

  const isPresetActive = (kerf: number, clearance: number) =>
    Math.abs(config.kerf - kerf) < 1e-9 && Math.abs(config.clearance - clearance) < 1e-9;

  return (
    <div
      dir="rtl"
      className="bg-[#161b24] rounded-xl border border-[#232c3b] overflow-hidden"
    >
      {/* ── Header ───────────────────────────────────────────────────────── */}
      <div className="px-3 py-2.5 bg-gradient-to-l from-orange-500/10 via-transparent to-emerald-500/5 border-b border-[#232c3b]">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[11.5px] font-black text-orange-300 flex items-center gap-1.5 leading-tight">
            <Sparkles size={13} className="shrink-0" />
            محرك التعشيق الذكي (خصائص التعشيق)
          </h3>
          <span className="text-[8px] font-bold px-1.5 py-px rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 shrink-0">
            SMART
          </span>
        </div>
        <p className="text-[9px] text-slate-500 leading-tight mt-0.5">
          محرك واحد يحكم كل المولدات — القياس المعياري 1:1 بصفر كيرف وصفر خلوص.
        </p>
      </div>

      <div className="p-3 flex flex-col gap-3">
        {/* ── 1. Distribution mode ──────────────────────────────────────── */}
        <div className="flex flex-col gap-1.5">
          <span className="text-[11px] text-slate-400 font-medium">توزيع الأسنان</span>
          <div className="grid grid-cols-3 gap-1">
            {MODES.map((mode) => {
              const selected = config.distributionMode === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  title={mode.hint}
                  onClick={() => onChange({ distributionMode: mode.id })}
                  className={`px-1 py-1.5 rounded-md text-[9.5px] font-bold leading-tight transition cursor-pointer border ${
                    selected
                      ? 'bg-orange-500 text-slate-950 border-orange-400 shadow-sm shadow-orange-500/30'
                      : 'bg-[#1e2633] text-slate-300 border-[#2b3547] hover:bg-[#252f40]'
                  }`}
                >
                  {mode.label}
                </button>
              );
            })}
          </div>
          <span className="text-[9px] text-slate-500 leading-tight">
            {MODES.find((m) => m.id === config.distributionMode)?.hint}
          </span>
        </div>

        {/* ── 2. Live geometry fields ───────────────────────────────────── */}
        <div className="border-t border-[#232c3b] pt-2.5 flex flex-col gap-2.5">
          <SliderRow
            label="عرض السن (tabWidth مم)"
            value={config.tabWidth}
            min={3}
            max={45}
            step={0.5}
            unit="مم"
            active={tabWidthActive}
            accentClass={tabWidthActive ? 'accent-orange-500' : 'accent-slate-600'}
            inputClassName="text-orange-300"
            hint={
              tabWidthActive
                ? 'العرض الاسمي للسان الذكري — تُشتق الفتحة الأنثوية منه.'
                : 'غير فعّال في وضع «عدد أسنان محدد» (العرض يُحسب تلقائياً).'
            }
            onChange={(v) => onChange({ tabWidth: v })}
          />

          <SliderRow
            label="عدد الأسنان (fingerCount)"
            value={config.fingerCount}
            min={1}
            max={24}
            step={1}
            unit="سن"
            active={fingerCountActive}
            accentClass={fingerCountActive ? 'accent-emerald-500' : 'accent-slate-600'}
            inputClassName="text-emerald-300"
            hint={
              fingerCountActive
                ? 'عدد أسنان ثابت لكل حافة (يُخفَّض تلقائياً عند ضيق الحافة).'
                : 'غير فعّال إلا في وضع «عدد أسنان محدد».'
            }
            onChange={(v) => onChange({ fingerCount: v })}
          />

          <SliderRow
            label="هامش الأركان (cornerMargin مم)"
            value={config.cornerMargin}
            min={3}
            max={35}
            step={0.5}
            unit="مم"
            accentClass="accent-sky-500"
            inputClassName="text-sky-300"
            hint="مسافة الأمان بين أول/آخر سن وحدّ اللوح."
            onChange={(v) => onChange({ cornerMargin: v })}
          />

          <SliderRow
            label="نسبة الفراغ (gapRatio)"
            value={config.gapRatio}
            min={0.5}
            max={2.2}
            step={0.05}
            unit="×"
            accentClass="accent-amber-500"
            inputClassName="text-amber-300"
            hint="الفراغ بين الأسنان = عرض السن × النسبة."
            onChange={(v) => onChange({ gapRatio: v })}
          />

          <SliderRow
            label="سُمك الخامة (thickness مم)"
            value={config.thickness}
            min={1}
            max={12}
            step={0.1}
            unit="مم"
            accentClass="accent-orange-500"
            inputClassName="text-orange-300"
            hint="متزامن مع قسم «التصنيع» — عمق الفتحة يساوي سُمك الخامة دائماً."
            onChange={(v) => onChange({ thickness: v })}
          />
        </div>

        {/* ── 3. Advanced press / kerf calibration ──────────────────────── */}
        <div className="rounded-lg border border-[#232c3b] bg-[#12161f] overflow-hidden">
          <button
            type="button"
            onClick={() => setAdvancedOpen((v) => !v)}
            className="w-full px-2.5 py-2 flex items-center justify-between gap-2 text-[10.5px] font-bold text-slate-300 hover:bg-[#1a212d] transition cursor-pointer"
          >
            <span className="flex items-center gap-1.5">
              <Wrench size={11} className="text-amber-400" />
              معايرة الكبس والليزر (متقدم — قابل للطي)
            </span>
            {advancedOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          </button>

          {advancedOpen && (
            <div className="px-2.5 pb-2.5 flex flex-col gap-2.5 border-t border-[#232c3b] pt-2">
              {/* Quick presets sourced from the engine contract */}
              <div className="flex flex-col gap-1">
                <span className="text-[10px] text-slate-400 font-medium">المعايرة السريعة</span>
                {JOINERY_PRESETS.map((preset) => {
                  const active = isPresetActive(preset.kerf, preset.clearance);
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() =>
                        onChange({ kerf: preset.kerf, clearance: preset.clearance })
                      }
                      className={`text-start px-2 py-1 rounded-md text-[9.5px] font-bold leading-tight border transition cursor-pointer ${
                        active
                          ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/40'
                          : 'bg-[#1e2633] text-slate-300 border-[#2b3547] hover:bg-[#252f40]'
                      }`}
                    >
                      {preset.labelAr}
                    </button>
                  );
                })}
              </div>

              <SliderRow
                label="تعويض الكيرف (kerf مم)"
                value={config.kerf}
                min={-0.2}
                max={0.2}
                step={0.01}
                unit="مم"
                accentClass="accent-rose-500"
                inputClassName="text-rose-300"
                hint="يوسّع اللسان الذكري ويضيّق الفتحة بنفس المقدار (شعاع الليزر ÷ 2)."
                onChange={(v) => onChange({ kerf: v })}
              />

              <SliderRow
                label="خلوص التجميع (clearance مم)"
                value={config.clearance}
                min={0}
                max={0.3}
                step={0.01}
                unit="مم"
                accentClass="accent-teal-500"
                inputClassName="text-teal-300"
                hint="يوسّع الفتحة الأنثوية فقط — لا يمسّ اللسان أبداً."
                onChange={(v) => onChange({ clearance: v })}
              />

              <div className="flex items-center justify-between gap-2 rounded-md bg-[#0d1117] border border-[#232c3b] px-2 py-1.5">
                <div className="flex flex-col min-w-0">
                  <span className="text-[9px] text-slate-500 leading-tight">فرق التطابق الحالي</span>
                  <span className="text-[11px] font-mono font-bold text-emerald-300 leading-tight">
                    {Math.abs(theoreticalWidthDiff) < 1e-9
                      ? '0.000 مم'
                      : `${theoreticalWidthDiff.toFixed(3)} مم`}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onChange({
                      kerf: 0,
                      clearance: 0,
                      tabDepthMode: 'flush',
                      tabDepthDelta: 0,
                      cornerRelief: 'sharp',
                    })
                  }
                  className="flex items-center gap-1 px-2 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-[9.5px] font-bold transition cursor-pointer shrink-0"
                >
                  <RotateCcw size={10} />
                  استعادة القياسي 1:1
                </button>
              </div>
            </div>
          )}
        </div>

        {/* ── 4. Live geometric telemetry ───────────────────────────────── */}
        <div className="rounded-lg border border-[#2b3547] bg-[#0f141c] p-2.5 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10.5px] font-bold text-slate-200 flex items-center gap-1.5">
              <Activity size={12} className="text-emerald-400" />
              مؤشر الحالة الهندسي الحي
            </span>
            <span
              className={`text-[8px] font-bold px-1.5 py-px rounded border shrink-0 ${
                telemetry
                  ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/25'
                  : 'bg-slate-500/10 text-slate-400 border-slate-500/25'
              }`}
            >
              {telemetry ? 'LIVE' : 'بانتظار التوليد'}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <StatCell
              label="وصلات مطابقة (أزواج)"
              value={String(totalJoints)}
              tone="text-emerald-300"
              hint={`${pairedJoints} زوج لسان/فتحة`}
            />
            <StatCell
              label="اللسان × عمق الفتحة (مم)"
              value={effectiveTabByDepth}
              tone="text-sky-300"
              hint="عمق = سُمك الخامة"
            />
            <StatCell
              label="أسوأ خطأ (مم)"
              value={`${worstError.toFixed(3)} مم`}
              tone={worstError > 1e-6 ? 'text-amber-300' : 'text-emerald-300'}
              hint="نظري — بوابة CLI هي المرجع"
            />
            <StatCell
              label="حواف مقيّدة (clamped)"
              value={String(clampedEdges)}
              tone={clampedEdges > 0 ? 'text-amber-300' : 'text-slate-200'}
              hint="تم تقليص عدد الأسنان للتوافق"
            />
          </div>

          {(warnings.length > 0 || clampedEdges > 0) && (
            <div className="flex flex-col gap-1">
              <span className="flex items-center gap-1 text-[9px] font-bold text-amber-300 bg-amber-500/10 border border-amber-500/25 rounded px-1.5 py-1">
                <AlertTriangle size={10} className="shrink-0" />
                تحذيرات هندسية ({warnings.length + clampedEdges})
              </span>
              {warnings.slice(0, 3).map((warning, i) => (
                <span
                  key={`${warning}-${i}`}
                  className="text-[8.5px] text-amber-200/80 leading-tight text-start truncate"
                  title={warning}
                >
                  • {warning}
                </span>
              ))}
            </div>
          )}

          <span className="text-[8.5px] text-slate-600 leading-tight">
            كل الأرقام مأخوذة من سجلات التعشيق الحقيقية للقطع المولّدة الآن.
          </span>
        </div>
      </div>
    </div>
  );
}

export default JoinerySettingsPanel;
