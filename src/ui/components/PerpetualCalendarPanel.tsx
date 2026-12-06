/**
 * PerpetualCalendarPanel — Arabic RTL control surface for
 * «مولد التقويم الخشبي الدائم».
 *
 * Four tabs:
 *   • النموذج            — the 7 commercial presets (desk / wall badges)
 *   • الأبعاد والتركيب    — board, stand, tilt, ring / track clearances
 *   • اللغة والتاريخ      — English / Arabic / Hijri labels + the live 3D
 *                          date preview (month / day / weekday only)
 *   • التخصيص والزخارف    — title / quote, silhouette shapes, logo and
 *                          custom header / slider SVG uploads
 *
 * Every numeric control is paired with the shared `NumberField`; the panel only
 * patches a `PerpetualCalendarUiState` (thickness + joinery live in App). A date
 * change is routed through `onPreviewChange` so the 3D animates without
 * regenerating any geometry.
 */

import React, { useMemo, useRef, useState } from 'react';
import {
  CalendarCheck,
  CalendarDays,
  Languages,
  Ruler,
  Sparkles,
  Upload,
  Trash2,
  ShieldCheck,
  Boxes,
  Package,
  Layers3,
  RotateCw,
  Settings2,
} from 'lucide-react';
import { NumberField } from './NumberField';
import {
  PERPETUAL_CALENDAR_DEFAULTS,
  PERPETUAL_CALENDAR_PRESET_LIST,
  PERPETUAL_CALENDAR_PRESETS,
  buildCalendarLabels,
  calendarToday,
  normalizeNumeralStyle,
  resolveCalendarMounting,
  type CalendarCharmShape,
  type CalendarHeaderShape,
  type CalendarLocale,
  type CalendarMountMode,
  type CalendarNumeralStyle,
  type CalendarSliderShape,
  type CalendarWallHangerStyle,
  type CalendarWeekStart,
  type PerpetualCalendarOptions,
  type PerpetualCalendarPresetId,
  type PerpetualCalendarPreview,
} from '../../engine-2d/generators/perpetual-calendar';
import { parseDecorFile } from '../../engine-2d/multi-svg-decor';

export type PerpetualCalendarUiState = Omit<PerpetualCalendarOptions, 'thickness' | 'joinery'>;

export const PERPETUAL_CALENDAR_UI_DEFAULTS: PerpetualCalendarUiState = {
  ...PERPETUAL_CALENDAR_DEFAULTS,
  decor: [],
};

interface PerpetualCalendarPanelProps {
  lang: 'ar' | 'en';
  value: PerpetualCalendarUiState;
  onChange: (patch: Partial<PerpetualCalendarUiState>) => void;
  thickness: number;
  woodCount: number;
  acrylicCount: number;
  preview: PerpetualCalendarPreview;
  onPreviewChange: (patch: Partial<PerpetualCalendarPreview>) => void;
}

type PanelTab = 'preset' | 'build' | 'calendar' | 'decor';

/** Presets that genuinely lean back on a stand (the tilt slider matters). */
const TILTED_PRESETS: readonly PerpetualCalendarPresetId[] = [
  'honeycomb_wedge',
  'arch_cross_stand',
  'executive_rail_slider',
];

const LOCALES: { id: CalendarLocale; ar: string; en: string }[] = [
  { id: 'en', ar: 'إنجليزي', en: 'English' },
  { id: 'ar', ar: 'عربي ميلادي', en: 'Arabic' },
  { id: 'hijri', ar: 'عربي هجري', en: 'Hijri' },
];

const WEEK_STARTS: { id: CalendarWeekStart; ar: string; en: string }[] = [
  { id: 'sat', ar: 'السبت', en: 'Saturday' },
  { id: 'sun', ar: 'الأحد', en: 'Sunday' },
  { id: 'mon', ar: 'الإثنين', en: 'Monday' },
];

const NUMERAL_STYLES: { id: CalendarNumeralStyle; ar: string; en: string }[] = [
  { id: 'arabic_indic', ar: 'أرقام عربية (١، ٢، ٣...)', en: 'Arabic-Indic (١, ٢, ٣…)' },
  { id: 'western', ar: 'أرقام إنجليزية (1، 2، 3...)', en: 'Western (1, 2, 3…)' },
];

const MOUNT_MODES: { id: Exclude<CalendarMountMode, 'auto'>; ar: string; en: string }[] = [
  { id: 'desk_and_wall', ar: 'حائط ومكتب', en: 'Desk & wall' },
  { id: 'wall', ar: 'حائط فقط', en: 'Wall only' },
  { id: 'desk', ar: 'مكتب فقط', en: 'Desk only' },
];

const WALL_HANGER_STYLES: { id: CalendarWallHangerStyle; ar: string; en: string }[] = [
  { id: 'keyhole_twin', ar: 'مفتاح مزدوج Keyhole', en: 'Twin keyholes' },
  { id: 'keyhole_center', ar: 'مفتاح أوسط', en: 'Centre keyhole' },
  { id: 'round_holes_twin', ar: 'ثقبان دائريان 5 مم', en: 'Twin Ø5 holes' },
  { id: 'top_tab_hole', ar: 'أذن تعليق علوية', en: 'Top hanging ear' },
  { id: 'none', ar: 'بدون', en: 'None' },
];

const HIJRI_DAY_COUNTS: { id: '30' | '31'; ar: string; en: string }[] = [
  { id: '30', ar: '٣٠ يومًا', en: '30 days' },
  { id: '31', ar: '٣١ يومًا', en: '31 days' },
];

const HEADER_SHAPES: { id: CalendarHeaderShape; ar: string; en: string }[] = [
  { id: 'heart', ar: 'قلب', en: 'Heart' },
  { id: 'bee', ar: 'نحلة', en: 'Bee' },
  { id: 'leaf', ar: 'ورقة', en: 'Leaf' },
  { id: 'custom_svg', ar: 'رفع SVG', en: 'SVG' },
];

const CHARM_SHAPES: { id: CalendarCharmShape; ar: string; en: string }[] = [
  { id: 'smiley', ar: 'وجه مبتسم', en: 'Smiley' },
  { id: 'heart', ar: 'قلب', en: 'Heart' },
  { id: 'star', ar: 'نجمة', en: 'Star' },
  { id: 'custom_svg', ar: 'رفع SVG', en: 'SVG' },
];

const SLIDER_SHAPES: { id: CalendarSliderShape; ar: string; en: string }[] = [
  { id: 'duck', ar: 'بطة', en: 'Duck' },
  { id: 'panda', ar: 'باندا', en: 'Panda' },
  { id: 'heart', ar: 'قلب', en: 'Heart' },
  { id: 'star', ar: 'نجمة', en: 'Star' },
  { id: 'circle', ar: 'دائرة', en: 'Circle' },
  { id: 'custom_svg', ar: 'رفع SVG', en: 'SVG' },
];

/** Arabic-Indic digits for the verified label summary row. */
function arabicDigits(value: number): string {
  return String(Math.max(0, Math.trunc(value))).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[Number(d)]);
}

function Section({
  title,
  icon,
  children,
}: {
  title: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="border-t border-[#232c3b] pt-2.5 flex flex-col gap-2">
      <span className="text-[11px] font-bold text-orange-300 flex items-center gap-1.5">
        {icon}
        {title}
      </span>
      {children}
    </div>
  );
}

function SliderRow({
  label,
  value,
  min,
  max,
  step,
  onChange,
  unit = 'mm',
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  unit?: string;
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10.5px] text-slate-400">{label}</span>
        <NumberField value={value} min={min} max={max} step={step} unit={unit} onChange={onChange} />
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-orange-500 h-1"
      />
    </div>
  );
}

function Segmented<T extends string>({
  options,
  value,
  onChange,
  lang,
  cols = 2,
}: {
  options: { id: T; ar: string; en: string }[];
  value: T;
  onChange: (value: T) => void;
  lang: 'ar' | 'en';
  cols?: number;
}) {
  return (
    <div className={`grid gap-1 ${cols === 3 ? 'grid-cols-3' : cols === 4 ? 'grid-cols-4' : 'grid-cols-2'}`}>
      {options.map((option) => (
        <button
          key={option.id}
          onClick={() => onChange(option.id)}
          className={`px-1.5 py-1 rounded-md text-[9.5px] font-bold border transition cursor-pointer ${
            value === option.id
              ? 'bg-orange-500/20 border-orange-500/50 text-orange-300'
              : 'bg-[#151b26] border-[#2b3547] text-slate-400 hover:text-slate-200'
          }`}
        >
          {lang === 'ar' ? option.ar : option.en}
        </button>
      ))}
    </div>
  );
}

export function PerpetualCalendarPanel({
  lang,
  value,
  onChange,
  thickness,
  woodCount,
  acrylicCount,
  preview,
  onPreviewChange,
}: PerpetualCalendarPanelProps) {
  const ar = lang === 'ar';
  const [tab, setTab] = useState<PanelTab>('preset');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [logoFileName, setLogoFileName] = useState<string | null>(null);
  const [sliderFileName, setSliderFileName] = useState<string | null>(null);
  const [headerFileName, setHeaderFileName] = useState<string | null>(null);
  const logoRef = useRef<HTMLInputElement | null>(null);
  const sliderSvgRef = useRef<HTMLInputElement | null>(null);
  const headerSvgRef = useRef<HTMLInputElement | null>(null);

  const preset = value.preset ?? 'arch_rainbow_rings';
  const presetMeta = PERPETUAL_CALENDAR_PRESETS[preset];
  const locale = value.calendarLocale ?? 'en';
  const weekStartsOn = value.weekStartsOn ?? 'sat';
  const numeralStyle = normalizeNumeralStyle(
    value.numeralStyle ?? (locale === 'en' ? 'western' : 'arabic_indic')
  );
  const mounting = resolveCalendarMounting(value);
  const isHijri = locale === 'hijri';
  const isTilted = TILTED_PRESETS.includes(preset);

  const labels = useMemo(
    () =>
      buildCalendarLabels({
        calendarLocale: locale,
        weekStartsOn,
        numeralStyle,
        hijriDayCount: value.hijriDayCount,
      }),
    // `thickness` participates in the dependency set so the label block stays in
    // lock-step with the geometry that actually cuts it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locale, weekStartsOn, numeralStyle, value.hijriDayCount, thickness]
  );

  const applyPreset = (id: PerpetualCalendarPresetId) => {
    const defaults = PERPETUAL_CALENDAR_PRESETS[id].defaults;
    // Merge ONLY the geometric defaults — thickness / joinery live in App, and
    // the label language is the user's own choice, never the preset's.
    onChange({
      preset: id,
      ...(defaults.width !== undefined ? { width: defaults.width } : {}),
      ...(defaults.height !== undefined ? { height: defaults.height } : {}),
      ...(defaults.baseDepth !== undefined ? { baseDepth: defaults.baseDepth } : {}),
      ...(defaults.standDepth !== undefined ? { standDepth: defaults.standDepth } : {}),
      ...(defaults.tiltAngleDeg !== undefined ? { tiltAngleDeg: defaults.tiltAngleDeg } : {}),
      ...(defaults.mountStyle !== undefined ? { mountStyle: defaults.mountStyle } : {}),
    });
  };

  const handleUpload = async (
    file: File | null,
    target: 'logo' | 'slider' | 'header'
  ) => {
    if (!file) return;
    setUploadError(null);
    setUploading(true);
    try {
      const parsed = await parseDecorFile(file, {
        targetWidthMm: target === 'logo' ? 90 : 60,
        simplification: 0.3,
      });
      if (!parsed.contours.length) {
        setUploadError(ar ? 'لم يُعثر على شكل قابل للقص.' : 'No usable shape was found.');
        return;
      }
      if (target === 'logo') {
        setLogoFileName(file.name);
        onChange({ logoContours: parsed.contours });
      } else if (target === 'slider') {
        setSliderFileName(file.name);
        onChange({ customSliderSvg: parsed.contours, sliderShape: 'custom_svg' });
      } else {
        setHeaderFileName(file.name);
        onChange({ customHeaderSvg: parsed.contours, headerShape: 'custom_svg' });
      }
    } catch {
      setUploadError(ar ? 'تعذّر قراءة الملف — جرّب SVG واضحًا.' : 'Could not read the file.');
    } finally {
      setUploading(false);
    }
  };

  const tabDefs: { id: PanelTab; ar: string; en: string; icon: React.ReactNode }[] = [
    { id: 'preset', ar: 'النموذج', en: 'Preset', icon: <CalendarDays size={11} /> },
    { id: 'build', ar: 'الأبعاد والتركيب', en: 'Build & fit', icon: <Ruler size={11} /> },
    { id: 'calendar', ar: 'اللغة والتاريخ', en: 'Language & date', icon: <Languages size={11} /> },
    { id: 'decor', ar: 'التخصيص والزخارف', en: 'Custom & decor', icon: <Sparkles size={11} /> },
  ];

  return (
    <div className="bg-[#161b24] rounded-xl border border-[#232c3b] overflow-hidden">
      <div className="px-3 py-2 bg-[#121821] border-b border-[#232c3b] flex items-center justify-between gap-2">
        <span className="text-[11px] font-black text-orange-300 flex items-center gap-1.5">
          <Package size={14} /> {ar ? 'مولد التقويم الخشبي الدائم' : 'Perpetual Wooden Calendar'}
        </span>
        <span className="flex items-center gap-1.5 shrink-0">
          <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-red-500/10 text-red-300 border border-red-500/25">
            {woodCount} MDF
          </span>
          <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/25">
            {acrylicCount} ✦
          </span>
          <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
            {thickness.toFixed(1)} mm
          </span>
        </span>
      </div>

      <div className="grid grid-cols-4 gap-1 p-2 pb-0">
        {tabDefs.map((item) => (
          <button
            key={item.id}
            onClick={() => setTab(item.id)}
            className={`flex items-center justify-center gap-1 px-1 py-1.5 rounded-t-lg text-[9.5px] font-bold border-b-2 transition cursor-pointer ${
              tab === item.id
                ? 'bg-[#1a212d] text-orange-300 border-orange-500'
                : 'text-slate-400 border-transparent hover:text-slate-200'
            }`}
          >
            {item.icon}
            {ar ? item.ar : item.en}
          </button>
        ))}
      </div>

      <div className="p-3 flex flex-col gap-2.5">
        {tab === 'preset' && (
          <>
            <div className="grid grid-cols-2 gap-1">
              {PERPETUAL_CALENDAR_PRESET_LIST.map((meta) => (
                <button
                  key={meta.id}
                  onClick={() => applyPreset(meta.id)}
                  className={`px-1.5 py-1.5 rounded-md text-[9.5px] font-bold border transition text-right cursor-pointer ${
                    preset === meta.id
                      ? 'bg-orange-500/20 border-orange-500/50 text-orange-300'
                      : 'bg-[#151b26] border-[#2b3547] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <span className="flex items-center justify-between gap-1">
                    <span className="leading-tight">
                      {ar ? meta.name.ar : meta.name.en}
                    </span>
                    <span
                      className={`shrink-0 px-1 py-0.5 rounded text-[8px] font-mono border ${
                        meta.mount === 'wall'
                          ? 'bg-sky-500/10 text-sky-300 border-sky-500/25'
                          : 'bg-amber-500/10 text-amber-300 border-amber-500/25'
                      }`}
                    >
                      {meta.mount === 'wall' ? (ar ? 'حائط' : 'wall') : ar ? 'مكتب' : 'desk'}
                    </span>
                  </span>
                </button>
              ))}
            </div>

            <Section title={ar ? 'ملخص النموذج المحدد' : 'Selected preset'} icon={<CalendarDays size={12} />}>
              <div className="text-[10px] leading-snug text-slate-400">
                {ar ? presetMeta.blurb.ar : presetMeta.blurb.en}
              </div>
              <div className="grid grid-cols-3 gap-1 text-[9px] text-slate-400">
                <span className="px-2 py-1 rounded bg-[#0f141d] border border-[#232c3b] text-center">
                  {ar ? 'عرض' : 'W'} {Math.round(value.width ?? 210)} mm
                </span>
                <span className="px-2 py-1 rounded bg-[#0f141d] border border-[#232c3b] text-center">
                  {ar ? 'ارتفاع' : 'H'} {Math.round(value.height ?? 275)} mm
                </span>
                <span className="px-2 py-1 rounded bg-[#0f141d] border border-[#232c3b] text-center">
                  {ar ? 'قاعدة' : 'Base'} {Math.round(value.baseDepth ?? 90)} mm
                </span>
              </div>
            </Section>

            <Section title={ar ? 'التركيب' : 'Mounting'} icon={<Boxes size={12} />}>
              <div className="text-[10px] text-slate-500 leading-snug">
                {presetMeta.mount === 'wall'
                  ? ar
                    ? 'نموذج جداري — يمكن إضافة أقدام مكتبية اختيارية.'
                    : 'Wall preset — optional desk feet can be added.'
                  : ar
                    ? 'نموذج مكتبي بقاعدة وحامل مناسب للطاولة.'
                    : 'Desk preset with a table-footprint base and stand.'}
              </div>
            </Section>
          </>
        )}

        {tab === 'build' && (
          <>
            <Section title={ar ? 'اللوح الرئيسي' : 'Main board'} icon={<Ruler size={12} />}>
              <SliderRow
                label={ar ? 'العرض (مم)' : 'Width (mm)'}
                value={value.width ?? 210}
                min={150}
                max={380}
                step={5}
                onChange={(v) => onChange({ width: v })}
              />
              <SliderRow
                label={ar ? 'الارتفاع (مم)' : 'Height (mm)'}
                value={value.height ?? 275}
                min={110}
                max={340}
                step={5}
                onChange={(v) => onChange({ height: v })}
              />
            </Section>

            <Section title={ar ? 'القاعدة والحامل' : 'Base & stand'} icon={<Layers3 size={12} />}>
              <SliderRow
                label={ar ? 'عمق القاعدة (مم)' : 'Base depth (mm)'}
                value={value.baseDepth ?? 90}
                min={0}
                max={160}
                step={5}
                onChange={(v) => onChange({ baseDepth: v })}
              />
              <SliderRow
                label={ar ? 'عمق الحامل (مم)' : 'Stand depth (mm)'}
                value={value.standDepth ?? 100}
                min={60}
                max={160}
                step={5}
                onChange={(v) => onChange({ standDepth: v })}
              />
              <SliderRow
                label={ar ? 'زاوية الميل (°)' : 'Tilt angle (°)'}
                value={value.tiltAngleDeg ?? 12}
                min={0}
                max={25}
                step={1}
                unit="°"
                onChange={(v) => onChange({ tiltAngleDeg: v })}
              />
              <div className="text-[9px] text-slate-500 leading-snug">
                {isTilted
                  ? ar
                    ? 'هذا النموذج يعتمد على الميل فعليًا — تظهر قاعدة الحامل المائلة في 3D.'
                    : 'This preset genuinely leans back — the tilted stand shows in 3D.'
                  : ar
                    ? 'هذا النموذج منتظم عموديًا؛ الميل للتوضيح فقط.'
                    : 'This preset stands upright; tilt is a hint only.'}
              </div>
            </Section>

            <Section
              title={ar ? 'التثبيت وأخرام التعليق على الحائط' : 'Mounting & wall hangers'}
              icon={<Boxes size={12} />}
            >
              <span className="text-[10.5px] text-slate-400">
                {ar ? 'طريقة التثبيت' : 'Mount mode'}
              </span>
              <Segmented
                options={MOUNT_MODES}
                value={mounting.mountMode}
                onChange={(v) => onChange({ mountMode: v })}
                lang={lang}
                cols={3}
              />
              <span className="text-[10.5px] text-slate-400 mt-1">
                {ar ? 'شكل خرم التعليق' : 'Wall hanger style'}
              </span>
              <Segmented
                options={WALL_HANGER_STYLES}
                value={mounting.wallHangerStyle}
                onChange={(v) => onChange({ wallHangerStyle: v })}
                lang={lang}
                cols={3}
              />
              <div className="text-[9px] text-slate-500 leading-snug">
                {mounting.wallEnabled
                  ? ar
                    ? `التعليق مفعّل — ${mounting.wallHangerStyle === 'top_tab_hole' ? 'أذن علوية (الخرم ٥.٥ مم)' : mounting.wallHangerStyle === 'round_holes_twin' ? 'ثقبان ٥ مم' : 'فتحة مفتاح ١٤ مم'} بهامش ٨ مم عن الحافة وخلوص ٥ مم عن المسارات.`
                    : `Wall hanging enabled — ${mounting.wallHangerStyle} with an 8 mm edge margin and 5 mm track clearance.`
                  : ar
                    ? 'الخرم غير مفعّلة لهذا الوضع — اختر «حائط ومكتب» أو «حائط فقط».'
                    : 'Hangers are off for this mount mode — pick Desk & wall or Wall only.'}
              </div>
              {mounting.wallHangerStyle !== 'round_holes_twin' &&
                mounting.wallHangerStyle !== 'top_tab_hole' &&
                mounting.wallHangerStyle !== 'none' && (
                  <div className="text-[9px] text-amber-300/80 leading-snug">
                    {ar
                      ? 'ملاحظة: على النماذج القوسية/المائلة يتحول الخرم تلقائيًا إلى أذن علوية آمنة.'
                      : 'Note: arch / tilted boards automatically use the safe top ear instead.'}
                  </div>
                )}
            </Section>

            <Section title={ar ? 'الخلوصات الميكانيكية' : 'Mechanical clearances'} icon={<Settings2 size={12} />}>
              <SliderRow
                label={ar ? 'خلوص الحلقات (مم)' : 'Ring clearance (mm)'}
                value={value.ringClearanceMm ?? 0.5}
                min={0.2}
                max={2.5}
                step={0.1}
                onChange={(v) => onChange({ ringClearanceMm: v })}
              />
              <SliderRow
                label={ar ? 'خلوص المنزلقات (مم)' : 'Slider clearance (mm)'}
                value={value.trackClearanceMm ?? 0.6}
                min={0.2}
                max={2.5}
                step={0.1}
                onChange={(v) => onChange({ trackClearanceMm: v })}
              />
              <SliderRow
                label={ar ? 'عرض المسار (مم)' : 'Track width (mm)'}
                value={value.trackWidthMm ?? 12}
                min={9}
                max={20}
                step={0.5}
                onChange={(v) => onChange({ trackWidthMm: v })}
              />
              <SliderRow
                label={ar ? 'عرض إطار الحلقة (مم)' : 'Ring rim width (mm)'}
                value={value.ringRimWidthMm ?? 3.5}
                min={2}
                max={8}
                step={0.5}
                onChange={(v) => onChange({ ringRimWidthMm: v })}
              />
              <label className="flex items-center justify-between gap-2 text-[10.5px] text-slate-400 cursor-pointer">
                <span>{ar ? 'خطوط إرشاد اللصق (Engrave)' : 'Glue guides (Engrave)'}</span>
                <input
                  type="checkbox"
                  checked={value.includeGlueGuides !== false}
                  onChange={(e) => onChange({ includeGlueGuides: e.target.checked })}
                  className="accent-orange-500"
                />
              </label>
            </Section>

            <Section title={ar ? 'ملخص القطع' : 'Parts summary'} icon={<ShieldCheck size={12} />}>
              <div className="flex items-center justify-between px-2 py-1.5 rounded-lg bg-[#0f141d] border border-[#232c3b]">
                <span className="text-[9.5px] text-slate-400">{ar ? 'تفصيل القطع' : 'Parts breakdown'}</span>
                <span className="flex items-center gap-2 text-[9.5px] font-mono">
                  <span className="px-1.5 py-0.5 rounded bg-red-500/10 text-red-300 border border-red-500/25">
                    {woodCount} MDF
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/25">
                    {acrylicCount} ✦
                  </span>
                </span>
              </div>
            </Section>
          </>
        )}

        {tab === 'calendar' && (
          <>
            <Section title={ar ? 'اللغة والتقويم' : 'Language & calendar'} icon={<Languages size={12} />}>
              <span className="text-[10.5px] text-slate-400">{ar ? 'لغة النقش' : 'Engraved language'}</span>
              <Segmented
                options={LOCALES}
                value={locale}
                onChange={(v) =>
                  onChange({
                    calendarLocale: v,
                    // Locale changes re-seed the auto numeral style; the user
                    // can still override it freely afterwards.
                    numeralStyle: v === 'en' ? 'western' : 'arabic_indic',
                  })
                }
                lang={lang}
                cols={3}
              />

              <span className="text-[10.5px] text-slate-400 mt-1">
                {ar ? 'بداية الأسبوع' : 'Week starts on'}
              </span>
              <Segmented
                options={WEEK_STARTS}
                value={weekStartsOn}
                onChange={(v) => onChange({ weekStartsOn: v })}
                lang={lang}
                cols={3}
              />

              <span className="text-[10.5px] text-slate-400 mt-1">
                {ar ? 'نمط الأرقام' : 'Numeral style'}
              </span>
              <Segmented
                options={NUMERAL_STYLES}
                value={numeralStyle}
                onChange={(v) => onChange({ numeralStyle: v })}
                lang={lang}
              />

              {isHijri && (
                <>
                  <span className="text-[10.5px] text-slate-400 mt-1">
                    {ar ? 'عدد أيام الشهر' : 'Days in month'}
                  </span>
                  <Segmented
                    options={HIJRI_DAY_COUNTS}
                    value={String(value.hijriDayCount ?? 30) === '31' ? '31' : '30'}
                    onChange={(v) => onChange({ hijriDayCount: v === '31' ? 31 : 30 })}
                    lang={lang}
                  />
                </>
              )}

              <div className="mt-1 flex flex-wrap items-center gap-1">
                <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/25 text-[9px] font-mono">
                  {`${ar ? arabicDigits(labels.monthsShort.length) : labels.monthsShort.length} ${
                    ar ? 'شهر' : 'months'
                  } · ${ar ? arabicDigits(labels.weekdaysShort.length) : labels.weekdaysShort.length} ${
                    ar ? 'أيام' : 'days'
                  } · ${ar ? arabicDigits(labels.dayCount) : labels.dayCount} ${ar ? 'يوم' : 'days'}`}
                </span>
                <span className="px-1.5 py-0.5 rounded bg-[#0f141d] text-slate-300 border border-[#232c3b] text-[9px] font-mono">
                  {labels.monthsShort[0]} · {labels.weekdaysShort[0]}
                </span>
                <span className="text-[8.5px] text-emerald-400 flex items-center gap-0.5">
                  <ShieldCheck size={10} /> {ar ? 'مُتحقَّق' : 'verified'}
                </span>
              </div>
            </Section>

            <Section title={ar ? 'معاينة التاريخ الحية (3D)' : 'Live date preview (3D)'} icon={<CalendarCheck size={12} />}>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10.5px] text-slate-400">{ar ? 'الشهر' : 'Month'}</span>
                <NumberField
                  value={preview.month}
                  min={1}
                  max={12}
                  step={1}
                  unit=""
                  onChange={(v) => onPreviewChange({ month: Math.round(v) })}
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10.5px] text-slate-400">{ar ? 'اليوم' : 'Day'}</span>
                <NumberField
                  value={Math.min(preview.day, labels.dayCount)}
                  min={1}
                  max={labels.dayCount}
                  step={1}
                  unit=""
                  onChange={(v) => onPreviewChange({ day: Math.round(v) })}
                />
              </div>
              <span className="text-[10.5px] text-slate-400">{ar ? 'يوم الأسبوع' : 'Weekday'}</span>
              <select
                value={preview.weekday}
                onChange={(e) => onPreviewChange({ weekday: Number(e.target.value) })}
                className="w-full px-2 py-1 rounded-md bg-[#0d1117] border border-[#2b3547] text-[10.5px] text-slate-200 outline-none focus:border-orange-500/60"
              >
                {labels.weekdaysShort.map((day, index) => (
                  <option key={day + index} value={index}>
                    {index} — {day}
                  </option>
                ))}
              </select>
              <button
                onClick={() => onPreviewChange(calendarToday(weekStartsOn))}
                className="w-full px-2 py-1.5 rounded-md bg-orange-500/15 border border-orange-500/40 text-orange-300 text-[10px] font-bold flex items-center justify-center gap-1 cursor-pointer"
              >
                <CalendarCheck size={12} /> {ar ? 'تاريخ اليوم' : "Today's date"}
              </button>
              <div className="text-[9px] text-slate-500 leading-snug">
                {ar
                  ? 'تحريك التاريخ يحرّك الحلقات والمنزلقات في 3D فقط دون إعادة توليد القطع.'
                  : 'Moving the date animates rings / sliders in 3D only — no geometry rebuild.'}
              </div>
            </Section>
          </>
        )}

        {tab === 'decor' && (
          <>
            <Section title={ar ? 'النصوص' : 'Texts'} icon={<Sparkles size={12} />}>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10.5px] text-slate-400">{ar ? 'العنوان' : 'Title'}</span>
                <input
                  type="text"
                  value={value.title ?? ''}
                  onChange={(e) => onChange({ title: e.target.value.slice(0, 28) })}
                  className="w-36 px-1.5 py-0.5 rounded-md bg-[#0d1117] border border-[#2b3547] text-[10px] font-mono text-orange-300 text-center outline-none focus:border-orange-500/60"
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10.5px] text-slate-400">{ar ? 'العبارة' : 'Quote'}</span>
                <input
                  type="text"
                  value={value.quote ?? ''}
                  onChange={(e) => onChange({ quote: e.target.value.slice(0, 28) })}
                  className="w-36 px-1.5 py-0.5 rounded-md bg-[#0d1117] border border-[#2b3547] text-[10px] font-mono text-orange-300 text-center outline-none focus:border-orange-500/60"
                />
              </div>
            </Section>

            <Section title={ar ? 'الأشكال' : 'Shapes'} icon={<Layers3 size={12} />}>
              <span className="text-[10.5px] text-slate-400">{ar ? 'شكل العنوان' : 'Header shape'}</span>
              <Segmented
                options={HEADER_SHAPES}
                value={value.headerShape ?? 'heart'}
                onChange={(v) => onChange({ headerShape: v })}
                lang={lang}
                cols={4}
              />
              <span className="text-[10.5px] text-slate-400 mt-1">{ar ? 'شكل المنزلق' : 'Slider shape'}</span>
              <Segmented
                options={SLIDER_SHAPES}
                value={value.sliderShape ?? 'star'}
                onChange={(v) => onChange({ sliderShape: v })}
                lang={lang}
                cols={3}
              />
              <span className="text-[10.5px] text-slate-400 mt-1">{ar ? 'شكل التعليقة' : 'Charm shape'}</span>
              <Segmented
                options={CHARM_SHAPES}
                value={value.charmShape ?? 'smiley'}
                onChange={(v) => onChange({ charmShape: v })}
                lang={lang}
                cols={4}
              />
            </Section>

            <Section title={ar ? 'إضافات اللوح' : 'Board extras'} icon={<RotateCw size={12} />}>
              <SliderRow
                label={ar ? 'أقراص المناسبات الخاصة' : 'Special-event discs'}
                value={value.specialEventDiscs ?? 0}
                min={0}
                max={3}
                step={1}
                unit=""
                onChange={(v) => onChange({ specialEventDiscs: Math.round(v) })}
              />
              <label className="flex items-center justify-between gap-2 text-[10.5px] text-slate-400 cursor-pointer">
                <span>{ar ? 'شق كارت عمل / قلم' : 'Business-card / pen slot'}</span>
                <input
                  type="checkbox"
                  checked={value.includeCardSlot === true}
                  onChange={(e) => onChange({ includeCardSlot: e.target.checked })}
                  className="accent-orange-500"
                />
              </label>
            </Section>

            <Section title={ar ? 'رفع SVG' : 'SVG uploads'} icon={<Upload size={12} />}>
              <button
                onClick={() => logoRef.current?.click()}
                className="px-2 py-1 rounded-md bg-[#151b26] border border-[#2b3547] text-[9.5px] font-bold text-slate-300 flex items-center justify-center gap-1 cursor-pointer"
              >
                <Upload size={11} /> {ar ? 'رفع لوجو SVG' : 'Upload logo SVG'}
              </button>
              <input
                ref={logoRef}
                type="file"
                accept=".svg,image/svg+xml"
                className="hidden"
                onChange={(e) => {
                  void handleUpload(e.target.files?.[0] ?? null, 'logo');
                  e.target.value = '';
                }}
              />
              {(logoFileName || (value.logoContours?.length ?? 0) > 0) && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[9px] text-slate-500 truncate">
                    {ar ? 'اللوجو' : 'Logo'}: {logoFileName ?? 'SVG'}
                  </span>
                  <button
                    onClick={() => {
                      setLogoFileName(null);
                      onChange({ logoContours: [] });
                    }}
                    className="px-1.5 py-0.5 rounded bg-red-500/10 border border-red-500/30 text-red-300 text-[9px] font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 size={10} /> {ar ? 'حذف' : 'Remove'}
                  </button>
                </div>
              )}

              <button
                onClick={() => sliderSvgRef.current?.click()}
                className="px-2 py-1 rounded-md bg-[#151b26] border border-[#2b3547] text-[9.5px] font-bold text-slate-300 flex items-center justify-center gap-1 cursor-pointer"
              >
                <Upload size={11} /> {ar ? 'رفع شكل منزلق SVG' : 'Upload slider SVG'}
              </button>
              <input
                ref={sliderSvgRef}
                type="file"
                accept=".svg,image/svg+xml"
                className="hidden"
                onChange={(e) => {
                  void handleUpload(e.target.files?.[0] ?? null, 'slider');
                  e.target.value = '';
                }}
              />
              {(sliderFileName || (value.customSliderSvg?.length ?? 0) > 0) && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[9px] text-slate-500 truncate">
                    {ar ? 'المنزلق' : 'Slider'}: {sliderFileName ?? 'SVG'}
                  </span>
                  <button
                    onClick={() => {
                      setSliderFileName(null);
                      onChange({ customSliderSvg: [] });
                    }}
                    className="px-1.5 py-0.5 rounded bg-red-500/10 border border-red-500/30 text-red-300 text-[9px] font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 size={10} /> {ar ? 'حذف' : 'Remove'}
                  </button>
                </div>
              )}

              <button
                onClick={() => headerSvgRef.current?.click()}
                className="px-2 py-1 rounded-md bg-[#151b26] border border-[#2b3547] text-[9.5px] font-bold text-slate-300 flex items-center justify-center gap-1 cursor-pointer"
              >
                <Upload size={11} /> {ar ? 'رفع شكل عنوان SVG' : 'Upload header SVG'}
              </button>
              <input
                ref={headerSvgRef}
                type="file"
                accept=".svg,image/svg+xml"
                className="hidden"
                onChange={(e) => {
                  void handleUpload(e.target.files?.[0] ?? null, 'header');
                  e.target.value = '';
                }}
              />
              {(headerFileName || (value.customHeaderSvg?.length ?? 0) > 0) && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[9px] text-slate-500 truncate">
                    {ar ? 'العنوان' : 'Header'}: {headerFileName ?? 'SVG'}
                  </span>
                  <button
                    onClick={() => {
                      setHeaderFileName(null);
                      onChange({ customHeaderSvg: [] });
                    }}
                    className="px-1.5 py-0.5 rounded bg-red-500/10 border border-red-500/30 text-red-300 text-[9px] font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 size={10} /> {ar ? 'حذف' : 'Remove'}
                  </button>
                </div>
              )}

              {uploading && (
                <span className="text-[9.5px] text-orange-300">{ar ? 'جارٍ التحليل…' : 'Tracing…'}</span>
              )}
              {uploadError && <span className="text-[9.5px] text-red-400">{uploadError}</span>}
            </Section>
          </>
        )}
      </div>
    </div>
  );
}
