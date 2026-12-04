/**
 * RamadanCrescentPanel — Arabic RTL control surface for
 * «مولد هلال رمضان والفانوس الدوّار».
 *
 * Three tabs:
 *   • الأبعاد        — presets + crescent / lantern / base dimensions
 *   • الزخارف        — the multi-slot decoration studio (preset / SVG / image,
 *                       cut / engrave / gold-acrylic overlay, fit + mirrors)
 *   • الحركة والأدراج — drawer mode / running clearance / turntable RPM
 *
 * Every numeric control uses the shared `NumberField`; the panel only patches
 * a `RamadanCrescentUiState`. App.tsx owns the state and feeds the real
 * generator, so this file never touches geometry.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Moon,
  Sparkles,
  Upload,
  RotateCw,
  Layers3,
  SlidersHorizontal,
  Image as ImageIcon,
  X,
  Check,
  Gauge,
  Boxes,
} from 'lucide-react';
import { NumberField } from './NumberField';
import {
  RAMADAN_CRESCENT_DEFAULTS,
  RAMADAN_CRESCENT_PRESETS,
  RAMADAN_DECOR_PRESETS,
  RAMADAN_DECOR_SLOTS,
  type RamadanBaseDrawerMode,
  type RamadanCrescentOptions,
  type RamadanCrescentPreset,
  type RamadanDecorEntry,
  type RamadanDecorMode,
  type RamadanDecorSlotId,
  type RamadanDecorSource,
} from '../../engine-2d/generators/ramadan-crescent';
import { parseDecorFile } from '../../engine-2d/multi-svg-decor';

export type RamadanCrescentUiState = Omit<RamadanCrescentOptions, 'thickness' | 'joinery'>;

export const RAMADAN_CRESCENT_UI_DEFAULTS: RamadanCrescentUiState = {
  ...RAMADAN_CRESCENT_DEFAULTS,
  decor: [],
};

interface RamadanCrescentPanelProps {
  lang: 'ar' | 'en';
  value: RamadanCrescentUiState;
  onChange: (patch: Partial<RamadanCrescentUiState>) => void;
  thickness: number;
  woodCount: number;
  acrylicCount: number;
}

type PanelTab = 'dims' | 'decor' | 'motion';

const DRAWER_MODES: { id: RamadanBaseDrawerMode; ar: string; en: string }[] = [
  { id: 'double', ar: 'درجان', en: 'Two drawers' },
  { id: 'single', ar: 'درج واحد', en: 'One drawer' },
  { id: 'none', ar: 'بدون أدراج', en: 'No drawers' },
];

const DECOR_MODES: { id: RamadanDecorMode; ar: string; en: string }[] = [
  { id: 'engrave', ar: 'نقش', en: 'Engrave' },
  { id: 'cut', ar: 'قطع', en: 'Cut' },
  { id: 'overlay_acrylic', ar: 'أكريليك ذهبي', en: 'Gold acrylic' },
];

const SOURCE_MODES: { id: RamadanDecorSource; ar: string; en: string; icon: React.ReactNode }[] = [
  { id: 'preset', ar: 'زخرفة جاهزة', en: 'Preset', icon: <Sparkles size={11} /> },
  { id: 'custom_svg', ar: 'SVG مخصص', en: 'Custom SVG', icon: <Upload size={11} /> },
  { id: 'custom_image', ar: 'صورة', en: 'Image', icon: <ImageIcon size={11} /> },
];

const PRESET_LABELS: Record<RamadanCrescentPreset, { ar: string; en: string }> = {
  classic: { ar: 'كلاسيكي', en: 'Classic' },
  royal: { ar: 'ملكي فاخر', en: 'Royal' },
  minimal: { ar: 'مينيمال', en: 'Minimal' },
};

const SLOT_GROUP_LABELS: Record<string, { ar: string; en: string }> = {
  crescent: { ar: 'الهلال', en: 'Crescent' },
  lantern: { ar: 'الفانوس', en: 'Lantern' },
  base: { ar: 'القاعدة', en: 'Base' },
  drawers: { ar: 'الأدراج', en: 'Drawers' },
  pedestal: { ar: 'المنصة', en: 'Pedestal' },
};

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

function Row({ label, children }: { label: string; children: React.ReactNode }) {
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
  options: { id: T; ar: string; en: string }[];
  value: T;
  onChange: (value: T) => void;
  lang: 'ar' | 'en';
  cols?: number;
}) {
  return (
    <div className={`grid gap-1 ${cols === 3 ? 'grid-cols-3' : 'grid-cols-2'}`}>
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

export function RamadanCrescentPanel({
  lang,
  value,
  onChange,
  thickness,
  woodCount,
  acrylicCount,
}: RamadanCrescentPanelProps) {
  const ar = lang === 'ar';
  const [tab, setTab] = useState<PanelTab>('dims');
  const [activeSlot, setActiveSlot] = useState<RamadanDecorSlotId>('lantern_all');
  const [draft, setDraft] = useState<RamadanDecorEntry>({
    slot: 'lantern_all',
    source: 'preset',
    presetId: 'arabesque_8',
    mode: 'engrave',
  });
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const decor = useMemo(() => value.decor ?? [], [value.decor]);

  // Load the existing decoration of the selected slot into the editor.
  useEffect(() => {
    const existing = decor.find((entry) => entry.slot === activeSlot);
    setDraft(
      existing
        ? { ...existing }
        : {
            slot: activeSlot,
            source: 'preset',
            presetId: activeSlot.startsWith('lantern_') ? 'arabesque_8' : 'hilal_star',
            mode: 'engrave',
          }
    );
    setUploadError(null);
    // The draft intentionally reloads only when the slot or applied list changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSlot]);

  const applyPreset = (preset: RamadanCrescentPreset) => {
    const def = RAMADAN_CRESCENT_PRESETS[preset];
    onChange({
      preset,
      ...(def.width !== undefined ? { width: def.width } : {}),
      ...(def.depth !== undefined ? { depth: def.depth } : {}),
      ...(def.baseHeight !== undefined ? { baseHeight: def.baseHeight } : {}),
      ...(def.lanternHeight !== undefined ? { lanternHeight: def.lanternHeight } : {}),
      ...(def.crescentRadius !== undefined ? { crescentRadius: def.crescentRadius } : {}),
      ...(def.crescentBand !== undefined ? { crescentBand: def.crescentBand } : {}),
      ...(def.drawerMode !== undefined ? { drawerMode: def.drawerMode } : {}),
    });
  };

  const upsertDecor = (entry: RamadanDecorEntry) => {
    const next = decor.filter((item) => item.slot !== entry.slot);
    next.push(entry);
    onChange({ decor: next });
  };

  const removeDecor = (slot: RamadanDecorSlotId) => {
    onChange({ decor: decor.filter((item) => item.slot !== slot) });
  };

  const patchDraft = (patch: Partial<RamadanDecorEntry>) =>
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
        setUploadError(ar ? 'لم يُعثر على شكل قابل للقص في الملف.' : 'No usable shape was found in the file.');
        return;
      }
      patchDraft({
        source: parsed.source === 'raster' ? 'custom_image' : 'custom_svg',
        contours: parsed.contours,
        presetId: undefined,
        fileName: file.name,
      });
    } catch {
      setUploadError(ar ? 'تعذّر قراءة الملف — جرّب SVG أو PNG واضح.' : 'Could not read the file — try a clean SVG or PNG.');
    } finally {
      setUploading(false);
    }
  };

  const activeSlotMeta = RAMADAN_DECOR_SLOTS.find((slot) => slot.id === activeSlot);
  const appliedCount = decor.length;

  return (
    <div className="bg-[#161b24] rounded-xl border border-[#232c3b] overflow-hidden">
      <div className="px-3 py-2 bg-[#121821] border-b border-[#232c3b] flex items-center justify-between">
        <span className="text-[11px] font-black text-orange-300 flex items-center gap-1.5">
          <Moon size={14} /> {ar ? 'هلال رمضان والفانوس الدوّار' : 'Ramadan Crescent & Spinning Lantern'}
        </span>
        <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
          {thickness.toFixed(1)} mm
        </span>
      </div>

      {/* Tabs */}
      <div className="grid grid-cols-3 gap-1 p-2 pb-0">
        {([
          { id: 'dims', ar: 'الأبعاد', en: 'Dimensions', icon: <Layers3 size={11} /> },
          { id: 'decor', ar: 'الزخارف', en: 'Decorations', icon: <Sparkles size={11} /> },
          { id: 'motion', ar: 'الحركة والأدراج', en: 'Motion & drawers', icon: <RotateCw size={11} /> },
        ] as { id: PanelTab; ar: string; en: string; icon: React.ReactNode }[]).map((item) => (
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
        {/* ── DIMENSIONS ───────────────────────────────────────────────────── */}
        {tab === 'dims' && (
          <>
            <div className="grid grid-cols-3 gap-1">
              {(['classic', 'royal', 'minimal'] as RamadanCrescentPreset[]).map((preset) => (
                <button
                  key={preset}
                  onClick={() => applyPreset(preset)}
                  className={`px-1 py-1.5 rounded-md text-[9.5px] font-bold border transition cursor-pointer ${
                    value.preset === preset
                      ? 'bg-orange-500/20 border-orange-500/50 text-orange-300'
                      : 'bg-[#151b26] border-[#2b3547] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {ar ? PRESET_LABELS[preset].ar : PRESET_LABELS[preset].en}
                </button>
              ))}
            </div>

            <Section title={ar ? 'القاعدة' : 'Base'} icon={<Boxes size={12} />}>
              <Row label={ar ? 'العرض' : 'Width'}>
                <NumberField value={value.width} min={260} max={760} step={5} unit="mm" onChange={(v) => onChange({ width: v })} />
              </Row>
              <Row label={ar ? 'العمق' : 'Depth'}>
                <NumberField value={value.depth} min={190} max={620} step={5} unit="mm" onChange={(v) => onChange({ depth: v })} />
              </Row>
              <Row label={ar ? 'ارتفاع القاعدة' : 'Base height'}>
                <NumberField value={value.baseHeight} min={90} max={280} step={5} unit="mm" onChange={(v) => onChange({ baseHeight: v })} />
              </Row>
              <Row label={ar ? 'ارتفاع الواجهة' : 'Apron height'}>
                <NumberField
                  value={value.apronHeight ?? 26}
                  min={14}
                  max={46}
                  step={2}
                  unit="mm"
                  onChange={(v) => onChange({ apronHeight: v })}
                />
              </Row>
            </Section>

            <Section title={ar ? 'الهلال المجوّف' : 'Hollow crescent'} icon={<Moon size={12} />}>
              <Row label={ar ? 'نصف القطر' : 'Outer radius'}>
                <NumberField
                  value={value.crescentRadius ?? 108}
                  min={70}
                  max={150}
                  step={2}
                  unit="mm"
                  onChange={(v) => onChange({ crescentRadius: v })}
                />
              </Row>
              <Row label={ar ? 'سماكة الحزام' : 'Band thickness'}>
                <NumberField
                  value={value.crescentBand ?? 14}
                  min={8}
                  max={24}
                  step={1}
                  unit="mm"
                  onChange={(v) => onChange({ crescentBand: v })}
                />
              </Row>
            </Section>

            <Section title={ar ? 'الفانوس السداسي' : 'Hexagonal lantern'} icon={<Sparkles size={12} />}>
              <Row label={ar ? 'الارتفاع' : 'Height'}>
                <NumberField
                  value={value.lanternHeight ?? 260}
                  min={160}
                  max={420}
                  step={10}
                  unit="mm"
                  onChange={(v) => onChange({ lanternHeight: v })}
                />
              </Row>
              <Row label={ar ? 'قطر الأسفل' : 'Bottom Ø'}>
                <NumberField
                  value={value.lanternBottomDiameter ?? 150}
                  min={90}
                  max={220}
                  step={5}
                  unit="mm"
                  onChange={(v) => onChange({ lanternBottomDiameter: v })}
                />
              </Row>
              <Row label={ar ? 'قطر الوسط' : 'Waist Ø'}>
                <NumberField
                  value={value.lanternWaistDiameter ?? 118}
                  min={70}
                  max={200}
                  step={5}
                  unit="mm"
                  onChange={(v) => onChange({ lanternWaistDiameter: v })}
                />
              </Row>
              <Row label={ar ? 'قطر التاج' : 'Crown Ø'}>
                <NumberField
                  value={value.lanternCrownDiameter ?? 184}
                  min={110}
                  max={260}
                  step={5}
                  unit="mm"
                  onChange={(v) => onChange({ lanternCrownDiameter: v })}
                />
              </Row>
              <Row label={ar ? 'قطر القبة' : 'Dome Ø'}>
                <NumberField
                  value={value.lanternDomeTopDiameter ?? 78}
                  min={40}
                  max={140}
                  step={5}
                  unit="mm"
                  onChange={(v) => onChange({ lanternDomeTopDiameter: v })}
                />
              </Row>
            </Section>
          </>
        )}

        {/* ── DECORATION STUDIO ────────────────────────────────────────────── */}
        {tab === 'decor' && (
          <>
            <Section title={ar ? 'السطح المستهدف' : 'Target surface'} icon={<Sparkles size={12} />}>
              <select
                value={activeSlot}
                onChange={(e) => setActiveSlot(e.target.value as RamadanDecorSlotId)}
                className="w-full px-2 py-1.5 rounded-md bg-[#0d1117] border border-[#2b3547] text-[10.5px] text-orange-300 outline-none focus:border-orange-500/60"
              >
                {RAMADAN_DECOR_SLOTS.map((slot) => (
                  <option key={slot.id} value={slot.id}>
                    {ar ? SLOT_GROUP_LABELS[slot.group]?.ar ?? slot.group : SLOT_GROUP_LABELS[slot.group]?.en ?? slot.group}
                    {' — '}
                    {ar ? slot.name.ar : slot.name.en}
                    {decor.some((entry) => entry.slot === slot.id) ? ' ✓' : ''}
                  </option>
                ))}
              </select>
              <span className="text-[9.5px] text-slate-500">
                {ar
                  ? `المقاس الفعلي للقطعة: ${(value.crescentRadius ?? 108).toFixed(0)} / ${(value.lanternHeight ?? 260).toFixed(0)} مم — يتم احتواء الرسم تلقائياً مع هامش ٤ مم.`
                  : `Live host size ${(value.crescentRadius ?? 108).toFixed(0)} / ${(value.lanternHeight ?? 260).toFixed(0)} mm — auto-fitted with a ≥4 mm keep-out.`}
              </span>
            </Section>

            <Section title={ar ? 'المصدر' : 'Source'}>
              <div className="grid grid-cols-3 gap-1">
                {SOURCE_MODES.map((source) => (
                  <button
                    key={source.id}
                    onClick={() => {
                      if (source.id === 'preset') {
                        patchDraft({ source: 'preset', contours: undefined, fileName: undefined });
                      } else if (source.id === 'custom_svg' || source.id === 'custom_image') {
                        fileRef.current?.click();
                      }
                    }}
                    className={`flex items-center justify-center gap-1 px-1 py-1.5 rounded-md text-[9px] font-bold border transition cursor-pointer ${
                      draft.source === source.id
                        ? 'bg-orange-500/20 border-orange-500/50 text-orange-300'
                        : 'bg-[#151b26] border-[#2b3547] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {source.icon}
                    {ar ? source.ar : source.en}
                  </button>
                ))}
              </div>
              <input
                ref={fileRef}
                type="file"
                accept=".svg,image/svg+xml,image/png,image/jpeg,image/webp,image/bmp"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0] ?? null;
                  void handleFile(file);
                  e.target.value = '';
                }}
              />
              {draft.source === 'preset' && (
                <select
                  value={draft.presetId ?? 'hilal_star'}
                  onChange={(e) => patchDraft({ presetId: e.target.value, contours: undefined, fileName: undefined })}
                  className="w-full px-2 py-1.5 rounded-md bg-[#0d1117] border border-[#2b3547] text-[10.5px] text-orange-300 outline-none focus:border-orange-500/60"
                >
                  {RAMADAN_DECOR_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {ar ? preset.name.ar : preset.name.en}
                    </option>
                  ))}
                </select>
              )}
              {draft.source !== 'preset' && (
                <div className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-md bg-[#0f141d] border border-[#232c3b]">
                  <span className="text-[9.5px] text-slate-400 truncate">
                    {uploading
                      ? ar ? 'جارٍ تحليل الملف…' : 'Parsing file…'
                      : draft.fileName ?? (ar ? 'لم يتم اختيار ملف' : 'No file selected')}
                  </span>
                  <button
                    onClick={() => fileRef.current?.click()}
                    className="text-[9px] font-bold text-orange-300 hover:text-orange-200 cursor-pointer"
                  >
                    {ar ? 'استبدال' : 'Replace'}
                  </button>
                </div>
              )}
              {uploadError && <span className="text-[9.5px] text-rose-400">{uploadError}</span>}
              {draft.contours && draft.contours.length > 0 && (
                <span className="text-[9px] font-mono text-emerald-400">
                  {draft.contours.length} {ar ? 'مسار' : 'paths'} ·{' '}
                  {draft.contours.reduce((sum, loop) => sum + loop.length, 0)} {ar ? 'نقطة' : 'points'}
                </span>
              )}
            </Section>

            <Section title={ar ? 'طريقة التنفيذ' : 'Decoration mode'}>
              <Segmented
                options={DECOR_MODES}
                value={draft.mode}
                onChange={(mode) => patchDraft({ mode })}
                lang={lang}
                cols={3}
              />
              <span className="text-[9px] text-slate-500 leading-relaxed">
                {draft.mode === 'cut'
                  ? ar
                    ? 'فتحة كاملة في الخشب — تُقص على طبقة MDF الحمراء.'
                    : 'Through-cut in the wood — red MDF cut layer.'
                  : draft.mode === 'overlay_acrylic'
                    ? ar
                      ? 'قطعة منفصلة من الأكريليك الذهبي تُركب على الوجه.'
                      : 'Separate gold-mirror acrylic part mounted on the face.'
                    : ar
                      ? 'نقش سطحي على طبقة LAYER_ENGRAVE الزرقاء.'
                      : 'Surface engraving on the blue LAYER_ENGRAVE.'}
              </span>
            </Section>

            <Section title={ar ? 'الملاءمة' : 'Fit & orientation'} icon={<SlidersHorizontal size={12} />}>
              <Row label={ar ? 'التكبير %' : 'Scale %'}>
                <NumberField
                  value={Math.round((draft.scale ?? 1) * 100)}
                  min={20}
                  max={300}
                  step={5}
                  unit="%"
                  onChange={(v) => patchDraft({ scale: Math.max(0.05, Math.min(4, v / 100)) })}
                />
              </Row>
              <Row label={ar ? 'الدوران' : 'Rotation'}>
                <NumberField
                  value={draft.rotationDeg ?? 0}
                  min={-180}
                  max={180}
                  step={5}
                  unit="°"
                  onChange={(v) => patchDraft({ rotationDeg: v })}
                />
              </Row>
              <Row label={ar ? 'إزاحة أفقية' : 'Offset X'}>
                <NumberField
                  value={draft.offsetX ?? 0}
                  min={-80}
                  max={80}
                  step={1}
                  unit="mm"
                  onChange={(v) => patchDraft({ offsetX: v })}
                />
              </Row>
              <Row label={ar ? 'إزاحة رأسية' : 'Offset Y'}>
                <NumberField
                  value={draft.offsetY ?? 0}
                  min={-80}
                  max={80}
                  step={1}
                  unit="mm"
                  onChange={(v) => patchDraft({ offsetY: v })}
                />
              </Row>
              <div className="grid grid-cols-2 gap-1">
                <button
                  onClick={() => patchDraft({ mirrorX: !draft.mirrorX })}
                  className={`px-1.5 py-1 rounded-md text-[9.5px] font-bold border transition cursor-pointer ${
                    draft.mirrorX
                      ? 'bg-orange-500/20 border-orange-500/50 text-orange-300'
                      : 'bg-[#151b26] border-[#2b3547] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {ar ? 'مرآة أفقية' : 'Mirror X'}
                </button>
                <button
                  onClick={() => patchDraft({ mirrorOnBack: !draft.mirrorOnBack })}
                  className={`px-1.5 py-1 rounded-md text-[9.5px] font-bold border transition cursor-pointer ${
                    draft.mirrorOnBack
                      ? 'bg-orange-500/20 border-orange-500/50 text-orange-300'
                      : 'bg-[#151b26] border-[#2b3547] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {ar ? 'مرآة الأوجه الخلفية' : 'Mirror back faces'}
                </button>
              </div>
              <Row label={ar ? 'هامش الأمان' : 'Joint keep-out'}>
                <NumberField
                  value={draft.keepOutMm ?? 4}
                  min={4}
                  max={12}
                  step={1}
                  unit="mm"
                  onChange={(v) => patchDraft({ keepOutMm: v })}
                />
              </Row>
              <button
                onClick={() => {
                  upsertDecor({ ...draft, slot: activeSlot });
                  setTab('decor');
                }}
                className="mt-1 w-full flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md bg-orange-500/20 border border-orange-500/50 text-orange-200 text-[10px] font-black hover:bg-orange-500/30 transition cursor-pointer"
              >
                <Check size={12} />
                {ar
                  ? decor.some((entry) => entry.slot === activeSlot)
                    ? 'تحديث الزخرفة'
                    : 'تطبيق الزخرفة'
                  : decor.some((entry) => entry.slot === activeSlot)
                    ? 'Update decoration'
                    : 'Apply decoration'}
              </button>
            </Section>

            <Section title={ar ? `الزخارف المفعّلة (${appliedCount})` : `Applied decorations (${appliedCount})`}>
              {appliedCount === 0 ? (
                <span className="text-[9.5px] text-slate-500">
                  {ar
                    ? 'سيتم إضافة زخارف رمضانية افتراضية تلقائياً على كل وجه — أضف زخرفتك لاستبدالها.'
                    : 'Tasteful Ramadan defaults are added automatically — apply your own to override them.'}
                </span>
              ) : (
                <div className="flex flex-col gap-1">
                  {decor.map((entry) => {
                    const meta = RAMADAN_DECOR_SLOTS.find((slot) => slot.id === entry.slot);
                    return (
                      <div
                        key={entry.slot}
                        className="flex items-center justify-between gap-2 px-2 py-1 rounded-md bg-[#0f141d] border border-[#232c3b]"
                      >
                        <button
                          onClick={() => setActiveSlot(entry.slot)}
                          className="text-[9.5px] text-slate-300 hover:text-orange-300 text-right truncate cursor-pointer"
                        >
                          {meta ? (ar ? meta.name.ar : meta.name.en) : entry.slot}
                          <span className="ml-1 text-[8.5px] text-slate-500">
                            · {entry.mode === 'cut' ? (ar ? 'قطع' : 'cut') : entry.mode === 'engrave' ? (ar ? 'نقش' : 'engrave') : ar ? 'أكريليك' : 'acrylic'}
                          </span>
                        </button>
                        <button
                          onClick={() => removeDecor(entry.slot)}
                          className="text-slate-500 hover:text-rose-400 cursor-pointer"
                          aria-label="remove"
                        >
                          <X size={11} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </Section>
          </>
        )}

        {/* ── MOTION & DRAWERS ─────────────────────────────────────────────── */}
        {tab === 'motion' && (
          <>
            <Section title={ar ? 'الأدراج' : 'Drawers'} icon={<Boxes size={12} />}>
              <Segmented
                options={DRAWER_MODES}
                value={value.drawerMode ?? 'double'}
                onChange={(drawerMode) => onChange({ drawerMode })}
                lang={lang}
                cols={3}
              />
              <Row label={ar ? 'الخلوص الجانبي لكل جهة' : 'Side clearance (per side)'}>
                <NumberField
                  value={value.drawerSideClearance ?? 1.0}
                  min={0.5}
                  max={2.5}
                  step={0.1}
                  unit="mm"
                  onChange={(v) => onChange({ drawerSideClearance: v })}
                />
              </Row>
              <div className="grid grid-cols-2 gap-1 text-[9px] font-mono text-slate-400">
                <span className="px-2 py-1 rounded bg-[#0f141d] border border-[#232c3b]">
                  {ar ? 'علوي' : 'Top'} 1.5 mm
                </span>
                <span className="px-2 py-1 rounded bg-[#0f141d] border border-[#232c3b]">
                  {ar ? 'خلفي' : 'Rear'} 1.5 mm
                </span>
              </div>
            </Section>

            <Section title={ar ? 'قاعدة الدوران' : 'Turntable'} icon={<Gauge size={12} />}>
              <Row label={ar ? 'سرعة الدوران' : 'Spin speed'}>
                <NumberField
                  value={value.spinRpm ?? 6}
                  min={1}
                  max={20}
                  step={1}
                  unit="RPM"
                  onChange={(v) => onChange({ spinRpm: v })}
                />
              </Row>
              <div className="flex items-center gap-1.5 px-2 py-1.5 rounded-md bg-[#0f141d] border border-[#232c3b]">
                <RotateCw size={12} className="text-emerald-400" />
                <span className="text-[9.5px] text-slate-300">
                  {ar
                    ? 'الفانوس والقرص يدوران حول المحور الرأسي تلقائياً في العارض 3D.'
                    : 'The lantern + platter spin continuously about the vertical axis in the 3D viewer.'}
                </span>
              </div>
            </Section>

            <Section title={ar ? 'ملخص القطع' : 'Parts summary'}>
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
              <div className="grid grid-cols-2 gap-1 text-[9px] text-slate-400">
                <span className="px-2 py-1 rounded bg-[#0f141d] border border-[#232c3b]">
                  {ar ? 'منصة + قرص دوران' : 'Pedestal + turntable'}
                </span>
                <span className="px-2 py-1 rounded bg-[#0f141d] border border-[#232c3b]">
                  {ar ? 'مفصلات حيّة' : 'Living-hinge wraps'}
                </span>
                <span className="px-2 py-1 rounded bg-[#0f141d] border border-[#232c3b]">
                  {ar ? 'فانوس ٣ طوابق' : '3-tier lantern'}
                </span>
                <span className="px-2 py-1 rounded bg-[#0f141d] border border-[#232c3b]">
                  {ar ? 'قاعدة + أدراج' : 'Base + drawers'}
                </span>
              </div>
            </Section>
          </>
        )}
      </div>
    </div>
  );
}
