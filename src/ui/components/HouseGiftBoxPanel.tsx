/**
 * HouseGiftBoxPanel — Arabic RTL control surface for
 * «مولد بوكس الهدايا على شكل بيت» (hinged gift house / illuminated photo house).
 *
 * Six collapsible sections:
 *   • اختيار النموذج         — the two commercial archetypes
 *   • الأبعاد والسقف         — width / depth / walls / pitch / overhangs, eave + roof access
 *   • النوافذ والباب والقفل   — window rows, attic window shape, frames, latch, hearts
 *   • الإضاءة وبرواز الصورة   — roof photo, lamp mount, warm LED preview, cord notch
 *   • النصوص والزخارف        — roof / facade / couple text + uploaded SVG artwork
 *   • التشطيب ومعاينة الفتح  — finish scheme, master lid/latch showcase, parts summary
 *
 * The panel only patches a `HouseGiftBoxUiState`; App.tsx owns the state, the
 * material envelope (thickness + joinery) and the real generator, so this file
 * never touches geometry. Every numeric control is a native range slider paired
 * with the shared `NumberField`, and every patch is clamped to its stated range
 * before it leaves the panel.
 */

import React, { useMemo, useRef, useState } from 'react';
import {
  Boxes,
  Check,
  ChevronDown,
  ChevronUp,
  DoorOpen,
  Home,
  Layers3,
  Lightbulb,
  Palette,
  Ruler,
  Sparkles,
  Trash2,
  Type,
  Upload,
} from 'lucide-react';
import { NumberField } from './NumberField';
import {
  HOUSE_GIFT_BOX_DEFAULTS,
  HOUSE_GIFT_BOX_PRESETS,
  HOUSE_GIFT_BOX_PRESET_DEFAULTS,
  type HouseAtticWindowStyle,
  type HouseWindowStyle,
  type HouseDoorStyle,
  type HouseRoofShinglePattern,
  type HouseWallEngraveStyle,
  type HouseDecorEntry,
  type HouseDecorSlot,
  type HouseEaveStyle,
  type HouseFinishScheme,
  type HouseGiftBoxUiState,
  type HouseLampMountMode,
  type HousePhotoRoofSide,
  type HouseRoofAccess,
  type HouseRoofTextMode,
} from '../../engine-2d/generators/house-gift-box';
import { parseDecorFile } from '../../engine-2d/multi-svg-decor';

interface HouseGiftBoxPanelProps {
  lang: 'ar' | 'en';
  value: HouseGiftBoxUiState;
  onChange: (patch: Partial<HouseGiftBoxUiState>) => void;
  thickness: number;
  woodCount: number;
  acrylicCount: number;
  /** Master lid / latch opening, 0..100 (percent). */
  showcase: number;
  onShowcaseChange: (value: number) => void;
}

type SectionId = 'preset' | 'dims' | 'openings' | 'lighting' | 'decor' | 'finish';

/** Slider envelopes — the single source of truth for every clamp in this file. */
const LIMITS = {
  width: { min: 120, max: 360, step: 5 },
  depth: { min: 100, max: 320, step: 5 },
  wallHeight: { min: 70, max: 240, step: 5 },
  roofPitchDeg: { min: 25, max: 52, step: 1 },
  baseOverhang: { min: 0, max: 30, step: 1 },
  eaveOverhang: { min: 0, max: 35, step: 1 },
  showcase: { min: 0, max: 100, step: 1 },
} as const;

type Option<T extends string> = { id: T; ar: string; en: string };

const EAVE_STYLES: Option<HouseEaveStyle>[] = [
  { id: 'scalloped_oval', ar: 'موجة بيضاوي', en: 'Oval scallop' },
  { id: 'scalloped_round', ar: 'موجة دائري', en: 'Round scallop' },
  { id: 'straight', ar: 'مستقيمة', en: 'Straight' },
];

const ROOF_ACCESS_MODES: Option<HouseRoofAccess>[] = [
  { id: 'ridge_dual_wings', ar: 'ضلفتان مستقلتان من القمة', en: 'Dual ridge wings' },
  { id: 'ridge_single_wing', ar: 'ضلفة واحدة من القمة', en: 'Single ridge wing' },
  { id: 'rear_hinged_full', ar: 'سقف كامل يفتح للخلف', en: 'Rear-hinged lid' },
  { id: 'lift_off', ar: 'قابل للرفع بالكامل', en: 'Lift off' },
];

const WINDOW_ROWS: Option<'1' | '2'>[] = [
  { id: '1', ar: 'صف واحد', en: 'One row' },
  { id: '2', ar: 'صفان', en: 'Two rows' },
];

const ATTIC_SHAPES: Option<HouseAtticWindowStyle>[] = [
  { id: 'round_4pane', ar: 'دائري ٤ ضلف', en: 'Round 4-pane' },
  { id: 'arched_4pane', ar: 'مقوّس ٤ ضلف', en: 'Arched 4-pane' },
  { id: 'arched_sunburst', ar: 'مقوّس شمسي', en: 'Arched sunburst' },
  { id: 'heart', ar: 'قلب', en: 'Heart' },
  { id: 'none', ar: 'بدون', en: 'None' },
];

const WINDOW_STYLES: Option<HouseWindowStyle>[] = [
  { id: 'rect_4pane', ar: 'مستطيل ٤ ضلف', en: 'Rect 4-pane' },
  { id: 'arched_4pane', ar: 'مقوّس ٤ ضلف', en: 'Arched 4-pane' },
  { id: 'shuttered_rect', ar: 'مستطيل بشيش', en: 'Shuttered rect' },
  { id: 'round_sunburst', ar: 'دائري شمسي', en: 'Round sunburst' },
  { id: 'arched_sunburst', ar: 'مقوّس شمسي', en: 'Arched sunburst' },
  { id: 'heart', ar: 'قلب', en: 'Heart' },
];

const DOOR_STYLES: Option<HouseDoorStyle>[] = [
  { id: 'arched_classic', ar: 'مقوّس كلاسيك', en: 'Arched classic' },
  { id: 'arched_heart_window', ar: 'مقوّس بنافذة قلب', en: 'Arched heart window' },
  { id: 'rect_panel', ar: 'مستطيل بلوحات', en: 'Rect panel' },
  { id: 'french_tall', ar: 'فرنسي طويل مضيء', en: 'Tall French' },
  { id: 'none', ar: 'بدون باب', en: 'No door' },
];

const SHINGLE_PATTERNS: Option<HouseRoofShinglePattern>[] = [
  { id: 'none', ar: 'بدون', en: 'None' },
  { id: 'rounded_scales', ar: 'قشور مستديرة', en: 'Rounded scales' },
  { id: 'hex_tiles', ar: 'بلاط سداسي', en: 'Hex tiles' },
];

const WALL_ENGRAVES: Option<HouseWallEngraveStyle>[] = [
  { id: 'none', ar: 'بدون', en: 'None' },
  { id: 'bricks', ar: 'طوب', en: 'Bricks' },
  { id: 'vertical_siding', ar: 'تكسية رأسية', en: 'Vertical siding' },
  { id: 'timber_frame', ar: 'هيكل خشبي', en: 'Timber frame' },
];

const PHOTO_SIDES: Option<HousePhotoRoofSide>[] = [
  { id: 'front', ar: 'وجه واحد', en: 'One side' },
  { id: 'both', ar: 'وجهين', en: 'Both sides' },
  { id: 'none', ar: 'بدون', en: 'None' },
];

const LAMP_MODES: Option<HouseLampMountMode>[] = [
  { id: 'tealight_38mm', ar: 'شمعة LED 38مم', en: 'LED tealight 38 mm' },
  { id: 'socket_28mm', ar: 'دواية 28مم', en: 'Bulb socket 28 mm' },
  { id: 'usb_strip', ar: 'شريط USB', en: 'USB strip' },
  { id: 'none', ar: 'بدون', en: 'None' },
];

const ROOF_TEXT_MODES: Option<HouseRoofTextMode>[] = [
  { id: 'both', ar: 'الوجهان', en: 'Both sides' },
  { id: 'front', ar: 'الوجه الأمامي', en: 'Front only' },
  { id: 'none', ar: 'بدون', en: 'None' },
];

const FINISH_SCHEMES: { id: HouseFinishScheme; ar: string; en: string; swatch: string }[] = [
  { id: 'rose_white', ar: 'وردي وأبيض', en: 'Rose & white', swatch: 'from-rose-300 via-rose-100 to-white' },
  { id: 'black_white', ar: 'أسود مضيء وأبيض', en: 'Lit black & white', swatch: 'from-slate-900 via-slate-700 to-slate-100' },
  { id: 'natural_walnut', ar: 'خشب طبيعي وجوزي', en: 'Natural & walnut', swatch: 'from-amber-700 via-amber-500 to-stone-300' },
];

const DECOR_SLOTS: Option<HouseDecorSlot>[] = [
  { id: 'front_gable', ar: 'مثلث الواجهة', en: 'Front gable' },
  { id: 'roof_front', ar: 'سقف أمامي', en: 'Roof front' },
  { id: 'roof_back', ar: 'سقف خلفي', en: 'Roof back' },
  { id: 'door_panel', ar: 'لوحة الباب', en: 'Door panel' },
];

const DECOR_MODES: Option<HouseDecorEntry['mode']>[] = [
  { id: 'cut', ar: 'تفريغ', en: 'Cut' },
  { id: 'engrave', ar: 'حفر', en: 'Engrave' },
  { id: 'overlay_acrylic', ar: 'أكريليك بارز', en: 'Acrylic overlay' },
];

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

const clampInt = (value: number, min: number, max: number) => Math.round(clamp(value, min, max));

function numberOr(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function booleanOr(value: boolean | undefined, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function stringOr(value: string | undefined, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function pickOr<T extends string>(value: T | undefined, fallback: T): T {
  return value === undefined ? fallback : value;
}

function optionLabel<T extends string>(options: Option<T>[], id: T, ar: boolean): string {
  const match = options.find((option) => option.id === id);
  if (!match) return id;
  return ar ? match.ar : match.en;
}

/** Re-reads a `<select>` value without an `any`/union cast. */
function pickOption<T extends string>(options: Option<T>[], raw: string, fallback: T): T {
  const match = options.find((option) => option.id === raw);
  return match ? match.id : fallback;
}

function Section({
  title,
  icon,
  open,
  onToggle,
  children,
}: {
  title: string;
  icon?: React.ReactNode;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="border-t border-[#232c3b] pt-2.5 flex flex-col gap-2">
      <button onClick={onToggle} className="w-full flex items-center justify-between gap-2 cursor-pointer">
        <span className="text-[11px] font-bold text-orange-300 flex items-center gap-1.5">
          {icon}
          {title}
        </span>
        {open ? <ChevronUp size={12} className="text-slate-500" /> : <ChevronDown size={12} className="text-slate-500" />}
      </button>
      {open && <div className="flex flex-col gap-2">{children}</div>}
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

function FieldRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-[10.5px] text-slate-400">{label}</span>
      {children}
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
  options: Option<T>[];
  value: T;
  onChange: (value: T) => void;
  lang: 'ar' | 'en';
  cols?: 2 | 3 | 4;
}) {
  const grid = cols === 4 ? 'grid-cols-4' : cols === 3 ? 'grid-cols-3' : 'grid-cols-2';
  return (
    <div className={`grid gap-1 ${grid}`}>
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

function ToggleRow({
  label,
  checked,
  onChange,
  lang,
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  lang: 'ar' | 'en';
}) {
  return (
    <button
      onClick={() => onChange(!checked)}
      className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md bg-[#151b26] border border-[#2b3547] hover:border-[#3b475c] transition cursor-pointer"
    >
      <span className="text-[10px] text-slate-300 text-right leading-tight">{label}</span>
      <span
        className={`shrink-0 px-1.5 py-0.5 rounded text-[9px] font-bold ${
          checked
            ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
            : 'bg-slate-600/20 text-slate-400 border border-slate-600/40'
        }`}
      >
        {checked ? (lang === 'ar' ? 'مفعّل' : 'ON') : lang === 'ar' ? 'متوقف' : 'OFF'}
      </span>
    </button>
  );
}

function TextInput({
  value,
  onChange,
  maxLength = 28,
}: {
  value: string;
  onChange: (next: string) => void;
  maxLength?: number;
}) {
  return (
    <input
      type="text"
      value={value}
      maxLength={maxLength}
      onChange={(e) => onChange(e.target.value.slice(0, maxLength))}
      className="w-36 px-1.5 py-0.5 rounded-md bg-[#0d1117] border border-[#2b3547] text-[10px] font-mono text-orange-300 text-center outline-none focus:border-orange-500/60"
    />
  );
}

function SummaryChip({ label, value }: { label: string; value: string }) {
  return (
    <span className="px-1.5 py-1 rounded bg-[#151b26] border border-[#232c3b] flex flex-col gap-0.5 min-w-0">
      <span className="text-[8.5px] text-slate-500 leading-tight">{label}</span>
      <span className="text-[10px] text-orange-300 font-mono">{value}</span>
    </span>
  );
}

export function HouseGiftBoxPanel({
  lang,
  value,
  onChange,
  thickness,
  woodCount,
  acrylicCount,
  showcase,
  onShowcaseChange,
}: HouseGiftBoxPanelProps) {
  const ar = lang === 'ar';
  const defaults = HOUSE_GIFT_BOX_DEFAULTS;
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [selectedDecor, setSelectedDecor] = useState<number | null>(null);
  const [openSections, setOpenSections] = useState<Record<SectionId, boolean>>({
    preset: true,
    dims: true,
    openings: true,
    lighting: true,
    decor: true,
    finish: true,
  });

  const toggleSection = (id: SectionId) => setOpenSections((prev) => ({ ...prev, [id]: !prev[id] }));

  const preset = value.preset ?? 'hinged_gift_house';
  const width = numberOr(value.width, numberOr(defaults.width, 220));
  const depth = numberOr(value.depth, numberOr(defaults.depth, 170));
  const wallHeight = numberOr(value.wallHeight, numberOr(defaults.wallHeight, 120));
  const roofPitchDeg = numberOr(value.roofPitchDeg, numberOr(defaults.roofPitchDeg, 38));
  const baseOverhang = numberOr(value.baseOverhang, numberOr(defaults.baseOverhang, 6));
  const eaveOverhang = numberOr(value.eaveOverhang, numberOr(defaults.eaveOverhang, 10));
  const eaveStyle = pickOr(value.eaveStyle, pickOr<HouseEaveStyle>(defaults.eaveStyle, 'scalloped_oval'));
  const roofAccess = pickOr(value.roofAccess, pickOr<HouseRoofAccess>(defaults.roofAccess, 'rear_hinged_full'));
  const windowRows: 1 | 2 = value.windowRows === 2 ? 2 : 1;
  const atticStyle = pickOr(value.atticWindowStyle, pickOr<HouseAtticWindowStyle>(defaults.atticWindowStyle, 'arched_4pane'));
  const windowStyle = pickOr(value.windowStyle, pickOr<HouseWindowStyle>(defaults.windowStyle, 'arched_4pane'));
  const doorStyle = pickOr(value.doorStyle, pickOr<HouseDoorStyle>(defaults.doorStyle, 'arched_classic'));
  const shinglePattern = pickOr(value.roofShinglePattern, pickOr<HouseRoofShinglePattern>(defaults.roofShinglePattern, 'none'));
  const wallEngrave = pickOr(value.wallEngraveStyle, pickOr<HouseWallEngraveStyle>(defaults.wallEngraveStyle, 'none'));
  const hasCarryHandle = booleanOr(value.hasCarryHandle, booleanOr(defaults.hasCarryHandle, false));
  const hasWallLantern = booleanOr(value.hasWallLantern, booleanOr(defaults.hasWallLantern, false));
  const hasTopCollar = booleanOr(value.hasTopCollar, booleanOr(defaults.hasTopCollar, true));
  const photoSide = pickOr(value.roofPhotoSide, pickOr<HousePhotoRoofSide>(defaults.roofPhotoSide, 'front'));
  const lampMount = pickOr(value.lampMountMode, pickOr<HouseLampMountMode>(defaults.lampMountMode, 'tealight_38mm'));
  const roofTextMode = pickOr(value.roofTextMode, pickOr<HouseRoofTextMode>(defaults.roofTextMode, 'both'));
  const finishScheme = pickOr(value.finishScheme, pickOr<HouseFinishScheme>(defaults.finishScheme, 'rose_white'));
  const includeWindowFrames = booleanOr(value.includeWindowFrames, booleanOr(defaults.includeWindowFrames, true));
  const includeFrontLatch = booleanOr(value.includeFrontLatch, booleanOr(defaults.includeFrontLatch, true));
  const includeIntertwinedHearts = booleanOr(
    value.includeIntertwinedHearts,
    booleanOr(defaults.includeIntertwinedHearts, true)
  );
  const showLedPreview = booleanOr(value.showLedPreview, booleanOr(defaults.showLedPreview, false));
  const includeCordNotch = booleanOr(value.includeCordNotch, booleanOr(defaults.includeCordNotch, true));

  const decor = useMemo(() => value.decor ?? [], [value.decor]);
  const uploads = useMemo(
    () => decor.map((entry, index) => ({ entry, index })).filter((item) => item.entry.source === 'custom_svg'),
    [decor]
  );
  // A plain number keeps `patchDecor` free of nullable narrowing inside callbacks.
  const selectedDecorIndex = selectedDecor ?? -1;
  const selectedEntry =
    selectedDecorIndex >= 0 && decor[selectedDecorIndex]?.source === 'custom_svg'
      ? decor[selectedDecorIndex]
      : undefined;

  /**
   * Approximate roof maths shown to the maker before generation. The ridge runs
   * front-to-back along `depth`; the front/back gables are triangles whose base
   * is `width`, so the peak and the slope length follow `width` and the pitch,
   * while the cut roof panel length follows `depth` plus both eave overhangs.
   */
  const geometry = useMemo(() => {
    const pitchRad = (clamp(roofPitchDeg, 5, 75) * Math.PI) / 180;
    // Preset 1 runs its ridge along the width (gables on the sides); preset 2
    // faces the gable forward, so its ridge spans the depth.
    const halfSpan = preset === 'hinged_gift_house' ? depth / 2 : width / 2;
    const peak = halfSpan * Math.tan(pitchRad);
    const slopeLength = halfSpan / Math.cos(pitchRad) + eaveOverhang;
    const roofPanelLength = (preset === 'hinged_gift_house' ? width : depth) + eaveOverhang * 2;
    return { slopeLength, peak, roofPanelLength, totalHeight: wallHeight + peak };
  }, [preset, width, depth, wallHeight, roofPitchDeg, eaveOverhang]);

  const showcasePercent = clampInt(showcase, LIMITS.showcase.min, LIMITS.showcase.max);
  const applyShowcase = (next: number) => onShowcaseChange(clampInt(next, LIMITS.showcase.min, LIMITS.showcase.max));

  const patchDecor = (index: number, patch: Partial<HouseDecorEntry>) => {
    onChange({ decor: decor.map((entry, i) => (i === index ? { ...entry, ...patch } : entry)) });
  };

  const removeDecor = (index: number) => {
    onChange({ decor: decor.filter((_, i) => i !== index) });
    setSelectedDecor((prev) => {
      if (prev === null || prev === index) return null;
      return prev > index ? prev - 1 : prev;
    });
  };

  const handleUpload = async (file: File | null) => {
    if (!file) return;
    setUploadError(null);
    setUploading(true);
    try {
      const parsed = await parseDecorFile(file, {
        targetWidthMm: clamp(width * 0.6, 40, 180),
        simplification: 0.35,
      });
      if (!parsed.contours.length) {
        setUploadError(ar ? 'لم يُعثر على شكل قابل للاستخدام.' : 'No usable shape was found.');
        return;
      }
      const entry: HouseDecorEntry = {
        slot: 'front_gable',
        source: 'custom_svg',
        contours: parsed.contours,
        mode: 'engrave',
        fileName: file.name,
      };
      const next = [...decor, entry];
      onChange({ decor: next });
      setSelectedDecor(next.length - 1);
    } catch {
      setUploadError(ar ? 'تعذّر قراءة الملف — جرّب SVG واضحًا.' : 'Could not read the file.');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="bg-[#161b24] rounded-xl border border-[#232c3b] overflow-hidden">
      <div className="px-3 py-2 bg-[#121821] border-b border-[#232c3b] flex items-center justify-between gap-2">
        <span className="text-[11px] font-black text-orange-300 flex items-center gap-1.5">
          <Home size={14} /> {ar ? 'بوكس هدايا على شكل بيت' : 'House Gift Box'}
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

      <div className="p-3 flex flex-col gap-2.5">
        {/* 1 — Preset */}
        <Section title={ar ? 'اختيار النموذج' : 'Preset'} icon={<Boxes size={12} />} open={openSections.preset} onToggle={() => toggleSection('preset')}>
          <div className="grid grid-cols-1 gap-1.5">
            {HOUSE_GIFT_BOX_PRESETS.map((meta) => {
              const active = preset === meta.id;
              return (
                <button
                  key={meta.id}
                  onClick={() =>
                    onChange({
                      preset: meta.id,
                      // Switching the commercial model restores its canonical
                      // dimensions (the same numbers the catalog presets use).
                      ...HOUSE_GIFT_BOX_PRESET_DEFAULTS[meta.id],
                    })
                  }
                  className={`px-2 py-1.5 rounded-md border text-right transition cursor-pointer ${
                    active
                      ? 'bg-orange-500/20 border-orange-500/50 text-orange-300'
                      : 'bg-[#151b26] border-[#2b3547] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <span className="flex items-center justify-between gap-1.5">
                    <span className="text-[10px] font-bold leading-tight">{ar ? meta.ar : meta.en}</span>
                    {active && <Check size={11} className="shrink-0" />}
                  </span>
                  <span
                    className={`block text-[8.5px] font-normal leading-snug mt-0.5 ${
                      active ? 'text-orange-200/80' : 'text-slate-500'
                    }`}
                  >
                    {ar ? meta.descAr : meta.descEn}
                  </span>
                </button>
              );
            })}
          </div>
          <span className="text-[8.5px] text-slate-500 leading-snug">
            {ar
              ? 'تغيير النموذج يحافظ على أبعادك وزخارفك الحالية — عدّل ما يلزم من الأقسام التالية.'
              : 'Switching the preset keeps your current sizes and artwork — adjust below as needed.'}
          </span>
        </Section>

        {/* 2 — Dimensions & roof */}
        <Section title={ar ? 'الأبعاد والسقف' : 'Dimensions & roof'} icon={<Ruler size={12} />} open={openSections.dims} onToggle={() => toggleSection('dims')}>
          <SliderRow label={ar ? 'العرض (مم)' : 'Width (mm)'} value={width} min={LIMITS.width.min}
            max={LIMITS.width.max} step={LIMITS.width.step}
            onChange={(v) => onChange({ width: clampInt(v, LIMITS.width.min, LIMITS.width.max) })} />
          <SliderRow label={ar ? 'العمق (مم)' : 'Depth (mm)'} value={depth} min={LIMITS.depth.min}
            max={LIMITS.depth.max} step={LIMITS.depth.step}
            onChange={(v) => onChange({ depth: clampInt(v, LIMITS.depth.min, LIMITS.depth.max) })} />
          <SliderRow label={ar ? 'ارتفاع الجدران (مم)' : 'Wall height (mm)'} value={wallHeight}
            min={LIMITS.wallHeight.min} max={LIMITS.wallHeight.max} step={LIMITS.wallHeight.step}
            onChange={(v) => onChange({ wallHeight: clampInt(v, LIMITS.wallHeight.min, LIMITS.wallHeight.max) })} />
          <SliderRow label={ar ? 'زاوية ميل السقف (°)' : 'Roof pitch (°)'} value={roofPitchDeg}
            min={LIMITS.roofPitchDeg.min} max={LIMITS.roofPitchDeg.max} step={LIMITS.roofPitchDeg.step} unit="°"
            onChange={(v) => onChange({ roofPitchDeg: clampInt(v, LIMITS.roofPitchDeg.min, LIMITS.roofPitchDeg.max) })} />
          <SliderRow label={ar ? 'بروز القاعدة (مم)' : 'Base overhang (mm)'} value={baseOverhang}
            min={LIMITS.baseOverhang.min} max={LIMITS.baseOverhang.max} step={LIMITS.baseOverhang.step}
            onChange={(v) => onChange({ baseOverhang: clampInt(v, LIMITS.baseOverhang.min, LIMITS.baseOverhang.max) })} />
          <SliderRow label={ar ? 'بروز السقف (مم)' : 'Eave overhang (mm)'} value={eaveOverhang}
            min={LIMITS.eaveOverhang.min} max={LIMITS.eaveOverhang.max} step={LIMITS.eaveOverhang.step}
            onChange={(v) => onChange({ eaveOverhang: clampInt(v, LIMITS.eaveOverhang.min, LIMITS.eaveOverhang.max) })} />

          <span className="text-[10.5px] text-slate-400 mt-1">{ar ? 'حافة السقف' : 'Eave edge'}</span>
          <Segmented options={EAVE_STYLES} value={eaveStyle} onChange={(next) => onChange({ eaveStyle: next })} lang={lang} />

          <span className="text-[10.5px] text-slate-400 mt-1">{ar ? 'طريقة فتح السقف' : 'Roof access'}</span>
          <Segmented
            options={ROOF_ACCESS_MODES}
            value={roofAccess}
            onChange={(next) => onChange({ roofAccess: next })}
            lang={lang}
            cols={3}
          />
        </Section>

        {/* 3 — Windows, door & latch */}
        <Section title={ar ? 'النوافذ والباب والقفل' : 'Windows, door & latch'} icon={<DoorOpen size={12} />} open={openSections.openings} onToggle={() => toggleSection('openings')}>
          <span className="text-[10.5px] text-slate-400">{ar ? 'صفوف النوافذ' : 'Window rows'}</span>
          <Segmented
            options={WINDOW_ROWS}
            value={windowRows === 2 ? '2' : '1'}
            onChange={(next) => onChange({ windowRows: next === '2' ? 2 : 1 })}
            lang={lang}
          />

          <span className="text-[10.5px] text-slate-400 mt-1">{ar ? 'شكل النوافذ' : 'Window style'}</span>
          <Segmented options={WINDOW_STYLES} value={windowStyle} onChange={(next) => onChange({ windowStyle: next })} lang={lang} cols={2} />
          <span className="text-[10.5px] text-slate-400 mt-1">{ar ? 'شكل الباب' : 'Door style'}</span>
          <Segmented options={DOOR_STYLES} value={doorStyle} onChange={(next) => onChange({ doorStyle: next })} lang={lang} cols={2} />
          <span className="text-[10.5px] text-slate-400 mt-1">{ar ? 'شكل شباك المثلث' : 'Gable window shape'}</span>
          <Segmented options={ATTIC_SHAPES} value={atticStyle} onChange={(next) => onChange({ atticWindowStyle: next })} lang={lang} cols={3} />

          <ToggleRow label={ar ? 'إطارات نوافذ بارزة أبيض/أكريليك' : 'Raised white / acrylic window frames'}
            checked={includeWindowFrames} onChange={(next) => onChange({ includeWindowFrames: next })} lang={lang} />
          <ToggleRow label={ar ? 'قفل أمامي خشبي + قفل ديكوري' : 'Wooden front latch + decorative lock'}
            checked={includeFrontLatch} onChange={(next) => onChange({ includeFrontLatch: next })} lang={lang} />
          <ToggleRow label={ar ? 'قلوب متداخلة' : 'Intertwined hearts'}
            checked={includeIntertwinedHearts} onChange={(next) => onChange({ includeIntertwinedHearts: next })} lang={lang} />
        </Section>

        {/* 4 — Lighting & photo frame */}
        <Section title={ar ? 'الإضاءة وبرواز الصورة' : 'Lighting & photo frame'} icon={<Lightbulb size={12} />} open={openSections.lighting} onToggle={() => toggleSection('lighting')}>
          <span className="text-[10.5px] text-slate-400">{ar ? 'نافذة صورة على السقف' : 'Roof photo window'}</span>
          <Segmented
            options={PHOTO_SIDES}
            value={photoSide}
            onChange={(next) => onChange({ roofPhotoSide: next })}
            lang={lang}
            cols={3}
          />

          <span className="text-[10.5px] text-slate-400 mt-1">{ar ? 'فتحة الإضاءة السفلية' : 'Bottom lamp mount'}</span>
          <select
            value={lampMount}
            onChange={(e) => onChange({ lampMountMode: pickOption(LAMP_MODES, e.target.value, lampMount) })}
            className="w-full px-2 py-1 rounded-md bg-[#0d1117] border border-[#2b3547] text-[10.5px] text-slate-200 outline-none focus:border-orange-500/60"
          >
            {LAMP_MODES.map((mode) => (
              <option key={mode.id} value={mode.id}>
                {ar ? mode.ar : mode.en}
              </option>
            ))}
          </select>

          <ToggleRow label={ar ? 'معاينة الإضاءة الدافئة في 3D' : 'Warm LED preview in 3D'}
            checked={showLedPreview} onChange={(next) => onChange({ showLedPreview: next })} lang={lang} />
          <ToggleRow label={ar ? 'فتحة سلك الكهرباء الخلفية' : 'Rear power-cord notch'}
            checked={includeCordNotch} onChange={(next) => onChange({ includeCordNotch: next })} lang={lang} />
        </Section>

        {/* 5 — Texts & artwork */}
        <Section title={ar ? 'النصوص والزخارف' : 'Texts & artwork'} icon={<Type size={12} />} open={openSections.decor} onToggle={() => toggleSection('decor')}>
          <FieldRow label={ar ? 'عبارة السقف البارزة' : 'Raised roof text'}>
            <TextInput
              value={stringOr(value.roofText, stringOr(defaults.roofText, ''))}
              onChange={(next) => onChange({ roofText: next })}
              maxLength={24}
            />
          </FieldRow>
          <FieldRow label={ar ? 'عبارة الواجهة المفرّغة' : 'Cut-out facade text'}>
            <TextInput
              value={stringOr(value.facadeText, stringOr(defaults.facadeText, ''))}
              onChange={(next) => onChange({ facadeText: next })}
              maxLength={28}
            />
          </FieldRow>
          <FieldRow label={ar ? 'أسماء داخل القلوب' : 'Names inside hearts'}>
            <TextInput
              value={stringOr(value.coupleNames, stringOr(defaults.coupleNames, ''))}
              onChange={(next) => onChange({ coupleNames: next })}
              maxLength={24}
            />
          </FieldRow>

          <span className="text-[10.5px] text-slate-400 mt-1">{ar ? 'موضع نقش السقف' : 'Roof text sides'}</span>
          <Segmented
            options={ROOF_TEXT_MODES}
            value={roofTextMode}
            onChange={(next) => onChange({ roofTextMode: next })}
            lang={lang}
            cols={3}
          />

          <div className="border-t border-[#232c3b] pt-2 flex flex-col gap-1.5">
            <span className="text-[10px] font-bold text-slate-300 flex items-center gap-1.5">
              <Sparkles size={11} className="text-orange-300" />
              {ar ? 'رسومات SVG مرفوعة' : 'Uploaded SVG artwork'}
            </span>
            <button
              onClick={() => fileRef.current?.click()}
              disabled={uploading}
              className="px-2 py-1.5 rounded-md bg-[#151b26] border border-[#2b3547] text-[9.5px] font-bold text-slate-300 flex items-center justify-center gap-1 cursor-pointer disabled:opacity-60"
            >
              <Upload size={11} />
              {uploading ? (ar ? 'جارٍ التحليل…' : 'Tracing…') : ar ? 'رفع رسم SVG للواجهة' : 'Upload facade SVG'}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".svg,image/svg+xml"
              className="hidden"
              onChange={(e) => {
                void handleUpload(e.target.files?.[0] ?? null);
                e.target.value = '';
              }}
            />

            {uploads.length === 0 ? (
              <span className="text-[9px] text-slate-500">{ar ? 'لا توجد رسومات مرفوعة بعد.' : 'No artwork uploaded yet.'}</span>
            ) : (
              <div className="flex flex-col gap-1">
                {uploads.map(({ entry, index }) => {
                  const active = selectedDecor === index;
                  return (
                    <div
                      key={`${entry.fileName ?? 'svg'}-${index}`}
                      className={`flex items-center justify-between gap-2 px-2 py-1 rounded-md border ${
                        active ? 'bg-orange-500/10 border-orange-500/40' : 'bg-[#0f141d] border-[#232c3b]'
                      }`}
                    >
                      <button
                        onClick={() => setSelectedDecor(index)}
                        className="flex-1 min-w-0 flex flex-col items-start text-right cursor-pointer"
                      >
                        <span className="text-[9.5px] text-slate-300 truncate w-full">{entry.fileName ?? 'SVG'}</span>
                        <span className="text-[8.5px] text-slate-500 truncate w-full">
                          {optionLabel(DECOR_SLOTS, entry.slot, ar)} · {optionLabel(DECOR_MODES, entry.mode, ar)}
                        </span>
                      </button>
                      <button
                        onClick={() => removeDecor(index)}
                        className="shrink-0 px-1.5 py-0.5 rounded bg-red-500/10 border border-red-500/30 text-red-300 text-[9px] font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <Trash2 size={10} /> {ar ? 'حذف' : 'Remove'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {selectedEntry && (
              <div className="flex flex-col gap-1.5 rounded-md bg-[#0f141d] border border-[#232c3b] p-2">
                <span className="text-[10px] text-slate-400">{ar ? 'مكان الزخرفة' : 'Decoration slot'}</span>
                <Segmented
                  options={DECOR_SLOTS}
                  value={selectedEntry.slot}
                  onChange={(next) => patchDecor(selectedDecorIndex, { slot: next })}
                  lang={lang}
                />
                <span className="text-[10px] text-slate-400 mt-1">{ar ? 'طريقة التنفيذ' : 'Execution mode'}</span>
                <Segmented
                  options={DECOR_MODES}
                  value={selectedEntry.mode}
                  onChange={(next) => patchDecor(selectedDecorIndex, { mode: next })}
                  lang={lang}
                  cols={3}
                />
              </div>
            )}

            <span className="text-[8.5px] text-slate-500 leading-snug">
              {ar
                ? 'تُلائم الرسومات المرفوعة تلقائيًا داخل منطقة الأمان (keep-out) قبل التوليد — الحواف الحرة لا تُقطع.'
                : 'Uploaded artwork is auto-fitted inside the keep-out zone before generation — free edges are never cut.'}
            </span>
            {uploadError && <span className="text-[9.5px] text-red-400">{uploadError}</span>}
          </div>
        </Section>

        {/* 6 — Finish & opening showcase */}
        <Section title={ar ? 'التشطيب ومعاينة الفتح' : 'Finish & opening preview'} icon={<Palette size={12} />} open={openSections.finish} onToggle={() => toggleSection('finish')}>
          <div className="grid grid-cols-3 gap-1">
            {FINISH_SCHEMES.map((scheme) => {
              const active = finishScheme === scheme.id;
              return (
                <button
                  key={scheme.id}
                  onClick={() => onChange({ finishScheme: scheme.id })}
                  className={`px-1.5 py-1.5 rounded-md border transition cursor-pointer flex flex-col items-stretch gap-1 ${
                    active
                      ? 'bg-orange-500/20 border-orange-500/50 text-orange-300'
                      : 'bg-[#151b26] border-[#2b3547] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <span className={`block h-3 rounded-sm bg-gradient-to-br ${scheme.swatch} border border-white/20`} />
                  <span className="text-[9px] font-bold leading-tight text-center">{ar ? scheme.ar : scheme.en}</span>
                </button>
              );
            })}
          </div>

          <SliderRow label={ar ? 'فتح السقف والقفل (%)' : 'Roof & latch opening (%)'} value={showcasePercent}
            min={LIMITS.showcase.min} max={LIMITS.showcase.max} step={LIMITS.showcase.step}
            unit="%" onChange={applyShowcase} />
          <span className="text-[8.5px] text-slate-500 leading-snug">
            {ar
              ? 'شريط المعاينة يحرّك السقف المفصلي والقفل الأمامي في 3D فقط دون إعادة توليد القطع.'
              : 'This slider animates the hinged roof and front latch in 3D only — no geometry rebuild.'}
          </span>

          <div className="flex flex-col gap-1">
            <span className="text-[9.5px] text-slate-400 flex items-center gap-1">
              <Layers3 size={11} /> {ar ? 'تفصيل القطع' : 'Parts breakdown'}
            </span>
            <div className="grid grid-cols-3 gap-1">
              <SummaryChip label={ar ? 'عدد قطع MDF' : 'MDF parts'} value={String(woodCount)} />
              <SummaryChip label={ar ? 'عدد قطع الأكريليك' : 'Acrylic parts'} value={String(acrylicCount)} />
              <SummaryChip
                label={ar ? 'سماكة المادة' : 'Material thickness'}
                value={`${thickness.toFixed(1)} mm`}
              />
            </div>
          </div>

          <div className="border-t border-[#232c3b] pt-2 flex flex-col gap-1.5">
            <span className="text-[10px] font-bold text-slate-300 flex items-center gap-1.5"><Sparkles size={11} className="text-orange-300" />{ar ? 'تفاصيل مرجعية إضافية' : 'Extra reference details'}</span>
            <ToggleRow label={ar ? 'مقبض حمل علوي' : 'Top carry handle'} checked={hasCarryHandle} onChange={(next) => onChange({ hasCarryHandle: next })} lang={lang} />
            <ToggleRow label={ar ? 'حلقة تقوية داخلية علوية' : 'Internal top stiffening collar'} checked={hasTopCollar} onChange={(next) => onChange({ hasTopCollar: next })} lang={lang} />
            <ToggleRow label={ar ? 'فانوس جداري صغير فوق الباب' : 'Mini wall lantern above the door'} checked={hasWallLantern} onChange={(next) => onChange({ hasWallLantern: next })} lang={lang} />
            <span className="text-[10px] text-slate-400 mt-1">{ar ? 'نقش قشور السقف' : 'Roof shingle engraving'}</span>
            <Segmented options={SHINGLE_PATTERNS} value={shinglePattern} onChange={(next) => onChange({ roofShinglePattern: next })} lang={lang} cols={3} />
            <span className="text-[10px] text-slate-400 mt-1">{ar ? 'نقش سطح الجدران' : 'Wall surface engraving'}</span>
            <Segmented options={WALL_ENGRAVES} value={wallEngrave} onChange={(next) => onChange({ wallEngraveStyle: next })} lang={lang} cols={2} />
          </div>

          <div className="rounded-lg bg-[#0f141d] border border-[#232c3b] p-2 flex flex-col gap-1.5">
            <span className="text-[10px] font-bold text-slate-300 flex items-center gap-1">
              <Sparkles size={11} className="text-orange-300" /> {ar ? 'ملخص هندسي تقديري' : 'Approximate geometry'}
            </span>
            <div className="grid grid-cols-2 gap-1">
              <SummaryChip label={ar ? 'طول ميل السقف' : 'Roof slope length'} value={`${geometry.slopeLength.toFixed(1)} mm`} />
              <SummaryChip label={ar ? 'ارتفاع قمة المثلث' : 'Gable peak height'} value={`${geometry.peak.toFixed(1)} mm`} />
              <SummaryChip label={ar ? 'طول لوح السقف' : 'Roof panel length'} value={`${geometry.roofPanelLength.toFixed(1)} mm`} />
              <SummaryChip label={ar ? 'الارتفاع الكلي' : 'Overall height'} value={`${geometry.totalHeight.toFixed(1)} mm`} />
            </div>
            <span className="text-[8.5px] text-slate-500 leading-snug">
              {ar
                ? 'القيم تقديرية من العرض والعمق وزاوية الميل قبل احتساب سماكة المادة والمفاصل.'
                : 'Estimated from width, depth and pitch before material thickness and joinery are applied.'}
            </span>
          </div>
        </Section>
      </div>
    </div>
  );
}

export default HouseGiftBoxPanel;
