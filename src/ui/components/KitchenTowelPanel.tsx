/**
 * KitchenTowelPanel — Arabic RTL control surface for
 * «مولد حامل مناديل المطبخ ومنظم التوابل».
 *
 * Three tabs:
 *   • الأبعاد       — the four commercial archetypes + roll dimensions
 *   • الهيكل       — shelf / basket / drawer / knob / clearance controls
 *   • الزخارف      — multi-slot SVG / image / Arabic+English text studio
 *
 * Every numeric control is paired with the shared `NumberField`; the panel
 * only patches a `KitchenTowelUiState`. App.tsx owns the state and feeds the
 * real generator, so this file never touches geometry.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Ruler,
  Layers3,
  Sparkles,
  Upload,
  Type,
  Trash2,
  Image as ImageIcon,
  Check,
  ShieldCheck,
  Boxes,
  Package,
} from 'lucide-react';
import { NumberField } from './NumberField';
import {
  KITCHEN_BACKPLATE_SHAPES,
  KITCHEN_CORBEL_STYLES,
  KITCHEN_DECOR_PRESETS,
  KITCHEN_DECOR_SLOTS,
  KITCHEN_LOCK_STYLES,
  KITCHEN_TOWEL_DEFAULTS,
  KITCHEN_TOWEL_PRESETS,
  KITCHEN_WALL_MOUNTS,
  kitchenBackplateIssue,
  solveKitchenTowel,
  type KitchenBackplateShapeId,
  type KitchenBasketFrontStyle,
  type KitchenCaddyPlaqueMode,
  type KitchenCorbelStyle,
  type KitchenDecorEntry,
  type KitchenDecorMode,
  type KitchenDecorSlotId,
  type KitchenDecorSource,
  type KitchenDrawerKnobStyle,
  type KitchenDrawerTopStyle,
  type KitchenKnobPosition,
  type KitchenShelfStyle,
  type KitchenSpindleLockStyle,
  type KitchenTowelOptions,
  type KitchenTowelPresetId,
  type KitchenWallMount,
} from '../../engine-2d/generators/kitchen-towel-organizer';
import { parseDecorFile } from '../../engine-2d/multi-svg-decor';
import { vectorizeText } from '../../engine-2d/text-vectorizer';

export type KitchenTowelUiState = Omit<KitchenTowelOptions, 'thickness' | 'joinery'>;

export const KITCHEN_TOWEL_UI_DEFAULTS: KitchenTowelUiState = {
  ...KITCHEN_TOWEL_DEFAULTS,
  decor: [],
};

interface KitchenTowelPanelProps {
  lang: 'ar' | 'en';
  value: KitchenTowelUiState;
  onChange: (patch: Partial<KitchenTowelUiState>) => void;
  thickness: number;
  woodCount: number;
  acrylicCount: number;
  overlayCount: number;
}

type PanelTab = 'dims' | 'structure' | 'decor';

const DECOR_MODES: { id: KitchenDecorMode; ar: string; en: string }[] = [
  { id: 'engrave', ar: 'حفر', en: 'Engrave' },
  { id: 'cut', ar: 'تفريغ', en: 'Cut' },
  { id: 'overlay_acrylic', ar: 'أكريليك بارز', en: 'Acrylic' },
];

const SOURCE_MODES: { id: KitchenDecorSource; ar: string; en: string; icon: React.ReactNode }[] = [
  { id: 'preset', ar: 'زخرفة جاهزة', en: 'Preset', icon: <Sparkles size={11} /> },
  { id: 'custom_svg', ar: 'SVG مخصص', en: 'SVG', icon: <Upload size={11} /> },
  { id: 'custom_image', ar: 'صورة', en: 'Image', icon: <ImageIcon size={11} /> },
];

const SHELF_STYLES: { id: KitchenShelfStyle; ar: string; en: string }[] = [
  { id: 'solid', ar: 'رف صلب', en: 'Solid' },
  { id: 'fretwork', ar: 'رف مخرم', en: 'Fretwork' },
];

const BASKET_STYLES: { id: KitchenBasketFrontStyle; ar: string; en: string }[] = [
  { id: 'slotted_vintage', ar: 'فتحات كلاسيكية', en: 'Slotted' },
  { id: 'solid_engraved', ar: 'واجهة منقوشة', en: 'Engraved' },
  { id: 'arch_cutout', ar: 'قوس مفرغ', en: 'Arch' },
];

const KNOB_STYLES: { id: KitchenDrawerKnobStyle; ar: string; en: string }[] = [
  { id: 'layered_circle', ar: 'مقبض دائري طبقي', en: 'Layered knob' },
  { id: 'finger_notch', ar: 'فتحة إصبع', en: 'Finger notch' },
];

const KNOB_POSITIONS: { id: KitchenKnobPosition; ar: string; en: string }[] = [
  { id: 'top_left', ar: 'أعلى الوسط (متماثل)', en: 'Upper centre' },
  { id: 'center', ar: 'المنتصف', en: 'Centre' },
];

const DRAWER_TOP_STYLES: { id: KitchenDrawerTopStyle; ar: string; en: string }[] = [
  { id: 'flat', ar: 'سقف مسطح', en: 'Flat deck' },
  { id: 'back_lip', ar: 'حافة خلفية', en: 'Back lip' },
  { id: 'side_lips', ar: 'حافتان جانبيتان', en: 'Side lips' },
];

const CADDY_PLAQUE_MODES: { id: KitchenCaddyPlaqueMode; ar: string; en: string }[] = [
  { id: 'overlay', ar: 'لوحات بارزة', en: 'Overlay plaques' },
  { id: 'engrave', ar: 'نقش مباشر', en: 'Direct engrave' },
];

const SLOT_LABELS = new Map(KITCHEN_DECOR_SLOTS.map((s) => [s.id, s.name]));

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

export function KitchenTowelPanel({
  lang,
  value,
  onChange,
  thickness,
  woodCount,
  acrylicCount,
  overlayCount,
}: KitchenTowelPanelProps) {
  const ar = lang === 'ar';
  const [tab, setTab] = useState<PanelTab>('dims');
  const [activeSlot, setActiveSlot] = useState<KitchenDecorSlotId>('backplate_text');
  const [draft, setDraft] = useState<KitchenDecorEntry>({
    slot: 'backplate_text',
    source: 'preset',
    presetId: 'olive_flourish',
    mode: 'engrave',
  });
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [textDraft, setTextDraft] = useState('BON APPETIT');
  const [fontId, setFontId] = useState('bold_classic');
  const [silhouetteError, setSilhouetteError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const silhouetteRef = useRef<HTMLInputElement | null>(null);

  const decor = useMemo(() => value.decor ?? [], [value.decor]);
  const preset = value.preset ?? 'wall_cutting_board';
  const solve = useMemo(
    () => solveKitchenTowel({ ...value, thickness }),
    [value, thickness]
  );

  useEffect(() => {
    const existing = decor.find((entry) => entry.slot === activeSlot);
    setDraft(
      existing
        ? { ...existing }
        : {
            slot: activeSlot,
            source: 'preset',
            presetId:
              activeSlot === 'backplate_header'
                ? 'wheat'
                : activeSlot.startsWith('drawer_')
                  ? 'spice_rosette'
                  : 'olive_flourish',
            mode: 'engrave',
          }
    );
    setUploadError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSlot]);

  const upsertDecor = (entry: KitchenDecorEntry) => {
    const next = decor.filter((item) => item.slot !== entry.slot);
    next.push(entry);
    onChange({ decor: next });
  };

  const removeDecor = (slot: KitchenDecorSlotId) => {
    onChange({ decor: decor.filter((item) => item.slot !== slot) });
  };

  const patchDraft = (patch: Partial<KitchenDecorEntry>) =>
    setDraft((prev) => ({ ...prev, ...patch }));

  const handleFile = async (file: File | null) => {
    if (!file) return;
    setUploadError(null);
    setUploading(true);
    try {
      const parsed = await parseDecorFile(file, {
        targetWidthMm: 140,
        simplification: 0.35,
      });
      if (!parsed.contours.length) {
        setUploadError(ar ? 'لم يُعثر على شكل قابل للقص.' : 'No usable shape was found.');
        return;
      }
      patchDraft({
        source: parsed.source === 'raster' ? 'custom_image' : 'custom_svg',
        contours: parsed.contours,
        presetId: undefined,
        fileName: file.name,
      });
    } catch {
      setUploadError(ar ? 'تعذّر قراءة الملف — جرّب SVG أو PNG واضح.' : 'Could not read the file.');
    } finally {
      setUploading(false);
    }
  };

  const handleSilhouetteFile = async (file: File | null) => {
    if (!file) return;
    setSilhouetteError(null);
    try {
      const parsed = await parseDecorFile(file, { targetWidthMm: 260, simplification: 0.25 });
      if (!parsed.contours.length) {
        setSilhouetteError(ar ? 'لا يوجد مسار مغلق في الملف.' : 'No closed outline was found.');
        return;
      }
      const patch = {
        backplateShape: 'custom_svg' as KitchenBackplateShapeId,
        backplateCustomContours: parsed.contours,
      };
      const issue = kitchenBackplateIssue({ ...value, ...patch, thickness });
      setSilhouetteError(issue);
      onChange(patch);
    } catch {
      setSilhouetteError(ar ? 'تعذّر قراءة ملف الشكل.' : 'Could not read the silhouette file.');
    }
  };

  const backplateIssue =
    preset.startsWith('wall') && value.backplateShape === 'custom_svg'
      ? kitchenBackplateIssue({ ...value, thickness })
      : null;

  const handleText = () => {
    setUploadError(null);
    const res = vectorizeText({
      text: textDraft,
      fontId,
      sizeMm: 46,
      letterSpacingMm: 0.6,
      boldOffsetMm: 0.25,
    });
    if (!res || res.contours.length === 0) {
      setUploadError(
        ar
          ? 'محرّك النصوص يحتاج متصفحًا (Canvas). جرّب SVG أو صورة.'
          : 'Text vectoriser needs a browser canvas — try an SVG or image.'
      );
      return;
    }
    patchDraft({
      source: 'custom_svg',
      contours: res.contours.map((c) => c.points),
      presetId: undefined,
      fileName: `${textDraft.slice(0, 18)}.text`,
    });
  };

  const applyPreset = (id: KitchenTowelPresetId) => {
    onChange({
      preset: id,
      ...(id === 'counter_vertical_tower'
        ? { drawerCount: 2, drawerCols: 1 }
        : {}),
      ...(id === 'counter_aframe_drawers' ? { drawerCols: 2 } : {}),
      ...(id === 'wall_crest_basket'
        ? { basketFrontStyle: 'slotted_vintage' as KitchenBasketFrontStyle }
        : {}),
      ...(id === 'counter_open_caddy'
        ? { caddyCompartments: 2, crateSlots: 2, caddyTopClearance: 100 }
        : {}),
    });
    setActiveSlot(
      id === 'wall_cutting_board'
        ? 'backplate_text'
        : id === 'wall_crest_basket'
          ? 'backplate_header'
          : id === 'counter_vertical_tower'
            ? 'drawer_1'
            : 'drawer_1'
    );
  };

  const tabDefs: { id: PanelTab; ar: string; en: string; icon: React.ReactNode }[] = [
    { id: 'dims', ar: 'الأبعاد', en: 'Dimensions', icon: <Ruler size={11} /> },
    { id: 'structure', ar: 'الهيكل', en: 'Structure', icon: <Layers3 size={11} /> },
    { id: 'decor', ar: 'الزخارف', en: 'Decor', icon: <Sparkles size={11} /> },
  ];

  return (
    <div className="bg-[#161b24] rounded-xl border border-[#232c3b] overflow-hidden">
      <div className="px-3 py-2 bg-[#121821] border-b border-[#232c3b] flex items-center justify-between">
        <span className="text-[11px] font-black text-orange-300 flex items-center gap-1.5">
          <Package size={14} /> {ar ? 'حامل مناديل المطبخ ومنظم التوابل' : 'Kitchen Towel & Spice Organizer'}
        </span>
        <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
          {thickness.toFixed(1)} mm
        </span>
      </div>

      <div className="grid grid-cols-3 gap-1 p-2 pb-0">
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
        {tab === 'dims' && (
          <>
            <div className="grid grid-cols-2 gap-1">
              {KITCHEN_TOWEL_PRESETS.map((meta) => (
                <button
                  key={meta.id}
                  onClick={() => applyPreset(meta.id)}
                  className={`px-1.5 py-1.5 rounded-md text-[9.5px] font-bold border transition text-right cursor-pointer ${
                    preset === meta.id
                      ? 'bg-orange-500/20 border-orange-500/50 text-orange-300'
                      : 'bg-[#151b26] border-[#2b3547] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {ar ? meta.name.ar : meta.name.en}
                </button>
              ))}
            </div>

            <Section title={ar ? 'مقاسات رول المناديل' : 'Paper towel roll'} icon={<Ruler size={12} />}>
              <SliderRow
                label={ar ? 'طول الرول' : 'Roll length'}
                value={value.rollLength ?? 235}
                min={200}
                max={300}
                step={5}
                onChange={(v) => onChange({ rollLength: v })}
              />
              <SliderRow
                label={ar ? 'أقصى قطر للرول' : 'Max roll diameter'}
                value={value.rollMaxDiameter ?? 130}
                min={100}
                max={155}
                step={1}
                onChange={(v) => onChange({ rollMaxDiameter: v })}
              />
              <SliderRow
                label={ar ? 'سُمك عمود الخشب' : 'X-spindle width'}
                value={value.spindleDiameter ?? 28}
                min={22}
                max={34}
                step={1}
                onChange={(v) => onChange({ spindleDiameter: v })}
              />
              <label className="flex items-center justify-between gap-2 text-[10.5px] text-slate-400 cursor-pointer">
                <span>{ar ? 'عرض رول المناديل الاسترشادي في 3D' : '3D roll reference preview'}</span>
                <input
                  type="checkbox"
                  checked={value.showPaperRollPreview !== false}
                  onChange={(e) => onChange({ showPaperRollPreview: e.target.checked })}
                  className="accent-orange-500"
                />
              </label>
            </Section>

            <Section title={ar ? 'أبعاد الحامل' : 'Holder dimensions'} icon={<Boxes size={12} />}>
              {preset.startsWith('wall') ? (
                <>
                  <SliderRow
                    label={ar ? 'عرض اللوح الخلفي' : 'Backplate width'}
                    value={value.backplateWidth ?? solve.width}
                    min={(value.rollLength ?? 235) + 30}
                    max={460}
                    step={5}
                    onChange={(v) => onChange({ backplateWidth: v })}
                  />
                  <SliderRow
                    label={ar ? 'ارتفاع اللوح الخلفي' : 'Backplate height'}
                    value={value.backplateHeight ?? solve.height}
                    min={300}
                    max={520}
                    step={5}
                    onChange={(v) => onChange({ backplateHeight: v })}
                  />
                </>
              ) : (
                <>
                  <div className="text-[10px] text-slate-500">
                    {ar ? 'عرض إجمالي' : 'Overall width'}: {solve.width.toFixed(1)} mm
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {ar ? 'ارتفاع إجمالي' : 'Overall height'}: {solve.height.toFixed(1)} mm
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {ar ? 'عمق إجمالي' : 'Overall depth'}: {solve.depth.toFixed(1)} mm
                  </div>
                </>
              )}
            </Section>
          </>
        )}

        {tab === 'structure' && (
          <>
            {preset === 'wall_cutting_board' && (
              <Section title={ar ? 'الرف العلوي' : 'Upper shelf'} icon={<Layers3 size={12} />}>
                <SliderRow
                  label={ar ? 'عمق الرف' : 'Shelf depth'}
                  value={value.shelfDepth ?? 100}
                  min={85}
                  max={130}
                  step={5}
                  onChange={(v) => onChange({ shelfDepth: v, basketDepth: v })}
                />
                <Segmented
                  options={SHELF_STYLES}
                  value={value.shelfStyle ?? 'solid'}
                  onChange={(v) => onChange({ shelfStyle: v })}
                  lang={lang}
                />
                <label className="flex items-center justify-between gap-2 text-[10.5px] text-slate-400 cursor-pointer">
                  <span>{ar ? 'فتحات تعليق مخفية' : 'Hidden keyhole slots'}</span>
                  <input
                    type="checkbox"
                    checked={value.includeKeyholeSlots !== false}
                    onChange={(e) => onChange({ includeKeyholeSlots: e.target.checked })}
                    className="accent-orange-500"
                  />
                </label>
              </Section>
            )}

            {preset === 'wall_crest_basket' && (
              <Section title={ar ? 'سلة التوابل' : 'Spice basket'} icon={<Layers3 size={12} />}>
                <SliderRow
                  label={ar ? 'عمق السلة' : 'Basket depth'}
                  value={value.basketDepth ?? 100}
                  min={80}
                  max={140}
                  step={5}
                  onChange={(v) => onChange({ basketDepth: v, shelfDepth: v })}
                />
                <SliderRow
                  label={ar ? 'ارتفاع الواجهة' : 'Front height'}
                  value={value.basketFrontHeight ?? 52}
                  min={34}
                  max={80}
                  step={2}
                  onChange={(v) => onChange({ basketFrontHeight: v })}
                />
                <SliderRow
                  label={ar ? 'ارتفاع الخلف' : 'Back height'}
                  value={value.basketBackHeight ?? 90}
                  min={55}
                  max={120}
                  step={2}
                  onChange={(v) => onChange({ basketBackHeight: v })}
                />
                <Segmented
                  options={BASKET_STYLES}
                  value={value.basketFrontStyle ?? 'slotted_vintage'}
                  onChange={(v) => onChange({ basketFrontStyle: v })}
                  lang={lang}
                  cols={3}
                />
              </Section>
            )}

            {preset.startsWith('wall') && (
              <Section
                title={ar ? 'شكل اللوح الخلفي الجداري' : 'Wall backplate shape'}
                icon={<Layers3 size={12} />}
              >
                <div className="grid grid-cols-3 gap-1">
                  {KITCHEN_BACKPLATE_SHAPES.map((shape) => (
                    <button
                      key={shape.id}
                      onClick={() =>
                        onChange({
                          backplateShape: shape.id,
                          ...(shape.id === 'custom_svg'
                            ? { backplateCustomContours: value.backplateCustomContours ?? [] }
                            : {}),
                        })
                      }
                      className={`px-1 py-1 rounded-md text-[8.5px] font-bold border transition cursor-pointer ${
                        (value.backplateShape ?? 'cutting_board') === shape.id
                          ? 'bg-orange-500/20 border-orange-500/50 text-orange-300'
                          : 'bg-[#151b26] border-[#2b3547] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {ar ? shape.name.ar : shape.name.en}
                    </button>
                  ))}
                </div>
                <button
                  onClick={() => silhouetteRef.current?.click()}
                  className="px-2 py-1 rounded-md bg-[#151b26] border border-[#2b3547] text-[9.5px] font-bold text-slate-300 flex items-center justify-center gap-1 cursor-pointer"
                >
                  <Upload size={11} /> {ar ? 'رفع شكل SVG مخصص للخلفية' : 'Upload custom SVG silhouette'}
                </button>
                <input
                  ref={silhouetteRef}
                  type="file"
                  accept=".svg,image/svg+xml"
                  className="hidden"
                  onChange={(e) => {
                    void handleSilhouetteFile(e.target.files?.[0] ?? null);
                    e.target.value = '';
                  }}
                />
                {(silhouetteError || backplateIssue) && (
                  <span className="text-[9.5px] leading-snug text-amber-400">
                    {silhouetteError || backplateIssue}
                  </span>
                )}
                <span className="text-[10.5px] text-slate-400 mt-1">
                  {ar ? 'فتحات التعليق الجداري' : 'Wall mounting holes'}
                </span>
                <Segmented
                  options={KITCHEN_WALL_MOUNTS.map((m) => ({ id: m.id, ar: m.name.ar, en: m.name.en }))}
                  value={value.wallMount ?? 'hanging_hole'}
                  onChange={(v) => onChange({ wallMount: v as KitchenWallMount })}
                  lang={lang}
                />
                {preset === 'wall_cutting_board' && (
                  <>
                    <span className="text-[10.5px] text-slate-400 mt-1">
                      {ar ? 'شكل كوابيل الرف' : 'Shelf corbel style'}
                    </span>
                    <Segmented
                      options={KITCHEN_CORBEL_STYLES.map((c) => ({ id: c.id, ar: c.name.ar, en: c.name.en }))}
                      value={value.corbelStyle ?? 'classic_curved'}
                      onChange={(v) => onChange({ corbelStyle: v as KitchenCorbelStyle })}
                      lang={lang}
                      cols={3}
                    />
                  </>
                )}
              </Section>
            )}

            {preset === 'counter_vertical_tower' && (
              <Section title={ar ? 'برج الأدراج' : 'Drawer tower'} icon={<Layers3 size={12} />}>
                <SliderRow
                  label={ar ? 'عدد الأدراج' : 'Drawers'}
                  value={value.drawerCount ?? 2}
                  min={1}
                  max={3}
                  step={1}
                  onChange={(v) => onChange({ drawerCount: Math.round(v) })}
                  unit=""
                />
                <SliderRow
                  label={ar ? 'خلوص الانزلاق (لكل جانب)' : 'Slide clearance / side'}
                  value={value.drawerSideClearance ?? 1.0}
                  min={0.5}
                  max={2.5}
                  step={0.1}
                  onChange={(v) => onChange({ drawerSideClearance: v })}
                />
              </Section>
            )}

            {preset === 'counter_aframe_drawers' && (
              <Section title={ar ? 'قاعدة الأدراج' : 'Drawer base'} icon={<Layers3 size={12} />}>
                <Segmented
                  options={[
                    { id: '1', ar: 'درج عريض', en: 'One wide' },
                    { id: '2', ar: 'درجان متجاوران', en: 'Twin drawers' },
                  ]}
                  value={String(value.drawerCols ?? 2) as '1' | '2'}
                  onChange={(v) => onChange({ drawerCols: v === '1' ? 1 : 2 })}
                  lang={lang}
                />
                <SliderRow
                  label={ar ? 'خلوص الانزلاق (لكل جانب)' : 'Slide clearance / side'}
                  value={value.drawerSideClearance ?? 1.0}
                  min={0.5}
                  max={2.5}
                  step={0.1}
                  onChange={(v) => onChange({ drawerSideClearance: v })}
                />
                <SliderRow
                  label={ar ? 'ارتفاع حاجز الصينية' : 'Tray rail height'}
                  value={value.trayRailHeight ?? 36}
                  min={24}
                  max={55}
                  step={2}
                  onChange={(v) => onChange({ trayRailHeight: v })}
                />
                <label className="flex items-center justify-between gap-2 text-[10.5px] text-slate-400 cursor-pointer">
                  <span>{ar ? 'فاصل صينية التوابل' : 'Tray centre divider'}</span>
                  <input
                    type="checkbox"
                    checked={value.includeTrayDivider !== false}
                    onChange={(e) => onChange({ includeTrayDivider: e.target.checked })}
                    className="accent-orange-500"
                  />
                </label>
                <span className="text-[10.5px] text-slate-400 mt-1">
                  {ar ? 'سقف الأدراج (drawerTopDeck)' : 'Drawer top deck'}
                </span>
                <Segmented
                  options={DRAWER_TOP_STYLES.map((d) => ({ id: d.id, ar: d.ar, en: d.en }))}
                  value={value.drawerTopStyle ?? 'flat'}
                  onChange={(v) => onChange({ drawerTopStyle: v as KitchenDrawerTopStyle })}
                  lang={lang}
                  cols={3}
                />
              </Section>
            )}

            {preset === 'counter_open_caddy' && (
              <Section
                title={ar ? 'الصندوق المفتوح المقسّم' : 'Open-top divided caddy'}
                icon={<Boxes size={12} />}
              >
                <SliderRow
                  label={ar ? 'عدد الخانات المفتوحة' : 'Open compartments'}
                  value={value.caddyCompartments ?? 2}
                  min={1}
                  max={3}
                  step={1}
                  onChange={(v) => onChange({ caddyCompartments: Math.round(v) })}
                  unit=""
                />
                <SliderRow
                  label={ar ? 'شقوق الصناديق الجانبية' : 'Crate slots / side'}
                  value={value.crateSlots ?? 2}
                  min={0}
                  max={3}
                  step={1}
                  onChange={(v) => onChange({ crateSlots: Math.round(v) })}
                  unit=""
                />
                <SliderRow
                  label={ar ? 'الخلوص العلوي تحت الرول' : 'Clearance under the roll'}
                  value={value.caddyTopClearance ?? 100}
                  min={90}
                  max={110}
                  step={5}
                  onChange={(v) => onChange({ caddyTopClearance: v })}
                />
                <span className="text-[10.5px] text-slate-400 mt-1">
                  {ar ? 'لوحات الواجهة الأمامية' : 'Front plaques'}
                </span>
                <Segmented
                  options={CADDY_PLAQUE_MODES.map((m) => ({ id: m.id, ar: m.ar, en: m.en }))}
                  value={value.caddyPlaqueMode ?? 'overlay'}
                  onChange={(v) => onChange({ caddyPlaqueMode: v as KitchenCaddyPlaqueMode })}
                  lang={lang}
                />
              </Section>
            )}

            {(preset === 'counter_vertical_tower' || preset === 'counter_aframe_drawers') && (
              <Section title={ar ? 'المقابض' : 'Handles'} icon={<Boxes size={12} />}>
                <Segmented
                  options={KNOB_STYLES}
                  value={value.drawerKnobStyle ?? 'layered_circle'}
                  onChange={(v) => onChange({ drawerKnobStyle: v })}
                  lang={lang}
                />
                <Segmented
                  options={KNOB_POSITIONS}
                  value={value.drawerKnobPosition ?? 'top_left'}
                  onChange={(v) => onChange({ drawerKnobPosition: v })}
                  lang={lang}
                />
              </Section>
            )}

            <Section
              title={ar ? 'نمط قفل العمود الدوّار' : 'Spindle lock style'}
              icon={<Package size={12} />}
            >
              <div className="grid grid-cols-3 gap-1">
                {KITCHEN_LOCK_STYLES.map((lock) => (
                  <button
                    key={lock.id}
                    onClick={() => onChange({ spindleLockStyle: lock.id as KitchenSpindleLockStyle })}
                    className={`px-1 py-1 rounded-md text-[8.5px] font-bold border transition cursor-pointer ${
                      (value.spindleLockStyle ?? 'd_lock') === lock.id
                        ? 'bg-orange-500/20 border-orange-500/50 text-orange-300'
                        : 'bg-[#151b26] border-[#2b3547] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {ar ? lock.name.ar : lock.name.en}
                  </button>
                ))}
              </div>
            </Section>

            <Section title={ar ? 'تأكيد الخلوص الآمن' : 'Safety clearance'} icon={<ShieldCheck size={12} />}>
              <div className="flex items-center justify-between text-[10.5px]">
                <span className="text-slate-400">
                  {ar ? 'خلوص دوران الرول' : 'Roll radial clearance'}
                </span>
                <span
                  className={`font-mono font-bold ${
                    solve.clearances.minMm >= 12 - 1e-6 ? 'text-emerald-400' : 'text-red-400'
                  }`}
                >
                  {Number.isFinite(solve.clearances.minMm)
                    ? `${solve.clearances.minMm.toFixed(1)} mm`
                    : '—'}
                  {solve.clearances.minMm >= 12 - 1e-6 ? ' ✓' : ' ✗'}
                </span>
              </div>
              <div className="text-[9px] text-slate-500">
                {ar
                  ? 'الشرط: ≥ 12 مم بين الرول الكامل وأي جدار أو رف أو ظهر.'
                  : 'Contract: ≥ 12 mm between a full roll and any wall, shelf or backplate.'}
              </div>
              <div className="grid grid-cols-3 gap-1 text-center text-[9.5px]">
                <span className="rounded bg-[#0d1117] border border-[#2b3547] py-1 text-slate-300">
                  MDF {woodCount}
                </span>
                <span className="rounded bg-[#0d1117] border border-[#2b3547] py-1 text-amber-300">
                  Overlay {overlayCount}
                </span>
                <span className="rounded bg-[#0d1117] border border-[#2b3547] py-1 text-emerald-300">
                  Acrylic {acrylicCount}
                </span>
              </div>
            </Section>
          </>
        )}

        {tab === 'decor' && (
          <>
            <Section title={ar ? 'الوضع والموضع' : 'Placement'} icon={<Sparkles size={12} />}>
              <select
                value={activeSlot}
                onChange={(e) => setActiveSlot(e.target.value as KitchenDecorSlotId)}
                className="w-full px-2 py-1 rounded-md bg-[#0d1117] border border-[#2b3547] text-[10.5px] text-slate-200 outline-none"
              >
                {KITCHEN_DECOR_SLOTS.map((slot) => (
                  <option key={slot.id} value={slot.id}>
                    {ar ? slot.name.ar : slot.name.en}
                  </option>
                ))}
              </select>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10.5px] text-slate-400">
                  {ar ? 'الوضع' : 'Mode'}
                </span>
                <div className="flex gap-1">
                  {DECOR_MODES.map((mode) => (
                    <button
                      key={mode.id}
                      onClick={() => patchDraft({ mode: mode.id })}
                      className={`px-1.5 py-0.5 rounded text-[9px] font-bold border cursor-pointer ${
                        draft.mode === mode.id
                          ? 'bg-orange-500/20 border-orange-500/50 text-orange-300'
                          : 'bg-[#151b26] border-[#2b3547] text-slate-400'
                      }`}
                    >
                      {ar ? mode.ar : mode.en}
                    </button>
                  ))}
                </div>
              </div>
            </Section>

            <Section title={ar ? 'مصدر الزخرفة' : 'Artwork source'} icon={<ImageIcon size={12} />}>
              <div className="grid grid-cols-3 gap-1">
                {SOURCE_MODES.map((src) => (
                  <button
                    key={src.id}
                    onClick={() => {
                      patchDraft({ source: src.id });
                      if (src.id !== 'preset') fileRef.current?.click();
                    }}
                    className={`flex items-center justify-center gap-1 px-1 py-1 rounded-md text-[9px] font-bold border cursor-pointer ${
                      draft.source === src.id
                        ? 'bg-orange-500/20 border-orange-500/50 text-orange-300'
                        : 'bg-[#151b26] border-[#2b3547] text-slate-400'
                    }`}
                  >
                    {src.icon}
                    {ar ? src.ar : src.en}
                  </button>
                ))}
              </div>
              <input
                ref={fileRef}
                type="file"
                accept=".svg,image/svg+xml,image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  void handleFile(e.target.files?.[0] ?? null);
                  e.target.value = '';
                }}
              />
              {uploading && (
                <span className="text-[9.5px] text-orange-300">
                  {ar ? 'جارٍ التحليل…' : 'Tracing…'}
                </span>
              )}
              {uploadError && <span className="text-[9.5px] text-red-400">{uploadError}</span>}
              {draft.fileName && (
                <span className="text-[9px] text-slate-500 truncate">
                  {ar ? 'الملف' : 'File'}: {draft.fileName}
                </span>
              )}

              <div className="flex flex-col gap-1">
                <span className="text-[10px] text-slate-500">
                  {ar ? 'أو اكتب نصًا عربيًا / إنجليزيًا' : 'Or type Arabic / English text'}
                </span>
                <div className="flex gap-1">
                  <input
                    value={textDraft}
                    onChange={(e) => setTextDraft(e.target.value)}
                    className="flex-1 min-w-0 px-2 py-1 rounded-md bg-[#0d1117] border border-[#2b3547] text-[10.5px] text-slate-200 outline-none"
                    placeholder="BON APPETIT / مطبخنا"
                  />
                  <button
                    onClick={handleText}
                    className="px-2 py-1 rounded-md bg-orange-500/20 border border-orange-500/50 text-orange-300 text-[9.5px] font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <Type size={11} /> {ar ? 'تحويل' : 'Vectorise'}
                  </button>
                </div>
                <select
                  value={fontId}
                  onChange={(e) => setFontId(e.target.value)}
                  className="w-full px-2 py-1 rounded-md bg-[#0d1117] border border-[#2b3547] text-[10px] text-slate-300 outline-none"
                >
                  <option value="bold_classic">Cairo Bold</option>
                  <option value="arabic_naskh">Arabic Naskh</option>
                  <option value="english_bold">English Bold</option>
                  <option value="script">Script</option>
                </select>
              </div>

              {draft.source === 'preset' && (
                <select
                  value={draft.presetId ?? 'olive_flourish'}
                  onChange={(e) => patchDraft({ presetId: e.target.value })}
                  className="w-full px-2 py-1 rounded-md bg-[#0d1117] border border-[#2b3547] text-[10px] text-slate-300 outline-none"
                >
                  {KITCHEN_DECOR_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {ar ? p.name.ar : p.name.en}
                    </option>
                  ))}
                </select>
              )}
            </Section>

            <Section title={ar ? 'الحجم والموضع' : 'Size & offset'} icon={<Ruler size={12} />}>
              <SliderRow
                label={ar ? 'مقياس الزخرفة' : 'Scale'}
                value={draft.scale ?? 1}
                min={0.3}
                max={2.5}
                step={0.05}
                onChange={(v) => patchDraft({ scale: v })}
                unit="×"
              />
              <SliderRow
                label={ar ? 'الدوران' : 'Rotation'}
                value={draft.rotationDeg ?? 0}
                min={-180}
                max={180}
                step={5}
                onChange={(v) => patchDraft({ rotationDeg: v })}
                unit="°"
              />
              <SliderRow
                label={ar ? 'إزاحة أفقية' : 'Offset X'}
                value={draft.offsetX ?? 0}
                min={-60}
                max={60}
                step={1}
                onChange={(v) => patchDraft({ offsetX: v })}
              />
              <SliderRow
                label={ar ? 'إزاحة رأسية' : 'Offset Y'}
                value={draft.offsetY ?? 0}
                min={-60}
                max={60}
                step={1}
                onChange={(v) => patchDraft({ offsetY: v })}
              />
            </Section>

            <div className="flex gap-1">
              <button
                onClick={() => upsertDecor({ ...draft, slot: activeSlot })}
                className="flex-1 px-2 py-1.5 rounded-md bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-[10px] font-bold flex items-center justify-center gap-1 cursor-pointer"
              >
                <Check size={12} /> {ar ? 'تطبيق الزخرفة' : 'Apply decoration'}
              </button>
              <button
                onClick={() => removeDecor(activeSlot)}
                className="px-2 py-1.5 rounded-md bg-red-500/10 border border-red-500/30 text-red-300 text-[10px] font-bold flex items-center gap-1 cursor-pointer"
              >
                <Trash2 size={12} /> {ar ? 'حذف' : 'Remove'}
              </button>
            </div>

            <div className="text-[9.5px] text-slate-500">
              {ar ? 'الزخارف المطبقة' : 'Applied decorations'}: {decor.length}
              {decor.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-1">
                  {decor.map((entry) => (
                    <span
                      key={entry.slot}
                      className="px-1.5 py-0.5 rounded bg-[#0d1117] border border-[#2b3547] text-[9px] text-slate-400"
                    >
                      {ar
                        ? SLOT_LABELS.get(entry.slot)?.ar ?? entry.slot
                        : SLOT_LABELS.get(entry.slot)?.en ?? entry.slot}
                      {' · '}
                      {ar
                        ? DECOR_MODES.find((m) => m.id === entry.mode)?.ar
                        : DECOR_MODES.find((m) => m.id === entry.mode)?.en}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
