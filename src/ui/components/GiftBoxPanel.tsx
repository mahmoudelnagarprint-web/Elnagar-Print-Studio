/**
 * GiftBoxPanel — Arabic RTL control surface for the Luxury Gift & Happiness Box.
 *
 * Every numeric control uses the shared `NumberField` (commit on Enter/blur,
 * clamped envelopes). The panel only patches a `GiftBoxUiState`; App.tsx owns
 * the state and feeds the real generator.
 */

import React from 'react';
import { Gift, Heart, Sparkles, Layers3 } from 'lucide-react';
import { NumberField } from './NumberField';
import {
  GIFT_BOX_DEFAULTS,
  GIFT_BOX_PRESETS,
  type GiftBoxDrawerMotif,
  type GiftBoxDoorMode,
  type GiftBoxLayoutMode,
  type GiftBoxLidPlaqueShape,
  type GiftBoxOptions,
  type GiftBoxPreset,
} from '../../engine-2d/generators/gift-box';

export type GiftBoxUiState = Omit<GiftBoxOptions, 'thickness'>;

interface GiftBoxPanelProps {
  lang: 'ar' | 'en';
  value: GiftBoxUiState;
  onChange: (patch: Partial<GiftBoxUiState>) => void;
  thickness: number;
  woodCount: number;
  acrylicCount: number;
  /** Master presentation opening 0..1 (`معاينة فتح البوكس بالكامل`). */
  showcase: number;
  onShowcaseChange: (value: number) => void;
}

const DOOR_MODES: { id: GiftBoxDoorMode; ar: string; en: string }[] = [
  { id: 'double', ar: 'بابين فرنسيين', en: 'Twin French doors' },
  { id: 'single_right', ar: 'باب واحد يمين', en: 'Single door (right)' },
  { id: 'single_left', ar: 'باب واحد يسار', en: 'Single door (left)' },
  { id: 'none', ar: 'بدون باب', en: 'No doors' },
];

const LAYOUT_MODES: { id: GiftBoxLayoutMode; ar: string; en: string }[] = [
  { id: 'open_stage', ar: 'مساحة عرض مفتوحة', en: 'Open display stage' },
  { id: 'side_drawer_tower', ar: 'برج أدراج جانبي', en: 'Side drawer tower' },
];

const MOTIFS: { id: GiftBoxDrawerMotif; ar: string; en: string }[] = [
  { id: 'double_heart', ar: 'قلوب مزدوجة', en: 'Double heart' },
  { id: 'single_heart', ar: 'قلب واحد', en: 'Single heart' },
  { id: 'finger_notch', ar: 'فتحة إصبع', en: 'Finger notch' },
  { id: 'plain', ar: 'سادة', en: 'Plain' },
];

const PLAQUE_SHAPES: { id: GiftBoxLidPlaqueShape; ar: string; en: string }[] = [
  { id: 'heart', ar: 'قلب', en: 'Heart' },
  { id: 'scalloped_circle', ar: 'دائرة مزخرفة', en: 'Scalloped circle' },
  { id: 'rounded_rect', ar: 'مستطيل', en: 'Rounded rectangle' },
  { id: 'none', ar: 'بدون', en: 'None' },
];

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
}: {
  options: { id: T; ar: string; en: string }[];
  value: T;
  onChange: (value: T) => void;
  lang: 'ar' | 'en';
}) {
  return (
    <div className="grid grid-cols-2 gap-1">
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

export function GiftBoxPanel({
  lang,
  value,
  onChange,
  thickness,
  woodCount,
  acrylicCount,
  showcase,
  onShowcaseChange,
}: GiftBoxPanelProps) {
  const ar = lang === 'ar';
  const applyPreset = (preset: GiftBoxPreset) => {
    const def = GIFT_BOX_PRESETS[preset];
    onChange({
      preset,
      width: def.width,
      depth: def.depth,
      height: def.height,
      lowerDrawerHeight: def.lowerDrawerHeight,
      doorMode: def.doorMode,
      layoutMode: def.layoutMode,
    });
  };

  return (
    <div className="bg-[#161b24] rounded-xl border border-[#232c3b] overflow-hidden">
      <div className="px-3 py-2 bg-[#121821] border-b border-[#232c3b] flex items-center justify-between">
        <span className="text-[11px] font-black text-orange-300 flex items-center gap-1.5">
          <Gift size={14} /> {ar ? 'بوكس السعادة والهدايا' : 'Gift & Happiness Box'}
        </span>
        <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
          {thickness.toFixed(1)} mm
        </span>
      </div>

      <div className="p-3 flex flex-col gap-2.5">
        {/* Preset switcher */}
        <div className="grid grid-cols-1 gap-1">
          <button
            onClick={() => applyPreset('double_door_photo')}
            className={`px-2 py-1.5 rounded-md text-[10px] font-bold border text-right transition cursor-pointer ${
              value.preset === 'double_door_photo'
                ? 'bg-orange-500/20 border-orange-500/50 text-orange-300'
                : 'bg-[#151b26] border-[#2b3547] text-slate-400 hover:text-slate-200'
            }`}
          >
            {ar ? 'بوكس البابين والصور (كلاسيك)' : 'Double Doors & Photos (classic)'}
          </button>
          <button
            onClick={() => applyPreset('side_drawers_single_door')}
            className={`px-2 py-1.5 rounded-md text-[10px] font-bold border text-right transition cursor-pointer ${
              value.preset === 'side_drawers_single_door'
                ? 'bg-orange-500/20 border-orange-500/50 text-orange-300'
                : 'bg-[#151b26] border-[#2b3547] text-slate-400 hover:text-slate-200'
            }`}
          >
            {ar ? 'بوكس الأدراج الجانبية والباب الواحد' : 'Side Drawers & Single Door'}
          </button>
        </div>

        {/* Dimensions */}
        <Section title={ar ? 'الأبعاد الخارجية' : 'Outer dimensions'} icon={<Layers3 size={12} />}>
          <Row label={ar ? 'العرض' : 'Width'}>
            <NumberField value={value.width ?? GIFT_BOX_DEFAULTS.width} min={140} max={600} step={5} unit="mm" onChange={(v) => onChange({ width: v })} />
          </Row>
          <Row label={ar ? 'العمق' : 'Depth'}>
            <NumberField value={value.depth ?? GIFT_BOX_DEFAULTS.depth} min={120} max={500} step={5} unit="mm" onChange={(v) => onChange({ depth: v })} />
          </Row>
          <Row label={ar ? 'الارتفاع الكلي' : 'Total height'}>
            <NumberField value={value.height ?? GIFT_BOX_DEFAULTS.height} min={140} max={600} step={5} unit="mm" onChange={(v) => onChange({ height: v })} />
          </Row>
          <Row label={ar ? 'ارتفاع الدرج السفلي' : 'Lower drawer height'}>
            <NumberField
              value={value.lowerDrawerHeight ?? GIFT_BOX_DEFAULTS.lowerDrawerHeight}
              min={40}
              max={130}
              step={5}
              unit="mm"
              onChange={(v) => onChange({ lowerDrawerHeight: v })}
            />
          </Row>
        </Section>

        {/* Doors */}
        <Section title={ar ? 'تهيئة الأبواب' : 'Door configuration'} icon={<Heart size={12} />}>
          <Segmented options={DOOR_MODES} value={value.doorMode ?? 'double'} onChange={(doorMode) => onChange({ doorMode })} lang={lang} />
          <button
            onClick={() => onChange({ includePhotoRetainers: !(value.includePhotoRetainers ?? true) })}
            className="w-full flex items-center justify-between px-2 py-1.5 rounded-md bg-[#151b26] border border-[#2b3547] hover:border-[#3b475c] transition cursor-pointer"
          >
            <span className="text-[10px] text-slate-300">{ar ? 'إطارات صور داخل الأبواب' : 'Inner photo frames'}</span>
            <span
              className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                value.includePhotoRetainers !== false
                  ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                  : 'bg-slate-600/20 text-slate-400 border border-slate-600/40'
              }`}
            >
              {value.includePhotoRetainers !== false ? (ar ? 'مفعّل' : 'ON') : ar ? 'متوقف' : 'OFF'}
            </span>
          </button>
        </Section>

        {/* Internal layout */}
        <Section title={ar ? 'التنظيم الداخلي' : 'Internal layout'} icon={<Sparkles size={12} />}>
          <Segmented options={LAYOUT_MODES} value={value.layoutMode ?? 'open_stage'} onChange={(layoutMode) => onChange({ layoutMode })} lang={lang} />
          {(value.layoutMode ?? 'open_stage') === 'side_drawer_tower' && (
            <>
              <Row label={ar ? 'عدد الأدراج الجانبية' : 'Side drawers'}>
                <NumberField
                  value={value.sideDrawerCount ?? 3}
                  min={1}
                  max={4}
                  step={1}
                  onChange={(v) => onChange({ sideDrawerCount: Math.round(v) })}
                />
              </Row>
              <Row label={ar ? 'عرض عمود الأدراج %' : 'Tower width %'}>
                <NumberField
                  value={Math.round((value.sideColumnRatio ?? 0.44) * 100)}
                  min={32}
                  max={55}
                  step={1}
                  unit="%"
                  onChange={(v) => onChange({ sideColumnRatio: v / 100 })}
                />
              </Row>
              <span className="text-[10px] text-slate-400">{ar ? 'زخرفة واجهة الأدراج' : 'Drawer face motif'}</span>
              <Segmented options={MOTIFS} value={value.drawerMotif ?? 'double_heart'} onChange={(drawerMotif) => onChange({ drawerMotif })} lang={lang} />
            </>
          )}
        </Section>

        {/* Gold acrylic / overlays */}
        <Section title={ar ? 'طبقة الذهبي الأكريليك' : 'Gold acrylic overlay'} icon={<Sparkles size={12} />}>
          <span className="text-[10px] text-slate-400">{ar ? 'لوحة الغطاء الداخلي' : 'Inner lid plaque'}</span>
          <Segmented
            options={PLAQUE_SHAPES}
            value={value.lidPlaqueShape ?? 'heart'}
            onChange={(lidPlaqueShape) => onChange({ lidPlaqueShape })}
            lang={lang}
          />
          <Row label={ar ? 'عبارة الغطاء' : 'Lid quote'}>
            <input
              type="text"
              value={value.lidQuote ?? GIFT_BOX_DEFAULTS.lidQuote}
              onChange={(e) => onChange({ lidQuote: e.target.value.slice(0, 24) })}
              className="w-36 px-1.5 py-0.5 rounded-md bg-[#0d1117] border border-[#2b3547] text-[10px] font-mono text-orange-300 text-center outline-none focus:border-orange-500/60"
            />
          </Row>
          <Row label={ar ? 'عبارة الدرج السفلي' : 'Drawer quote'}>
            <input
              type="text"
              value={value.drawerQuote ?? GIFT_BOX_DEFAULTS.drawerQuote}
              onChange={(e) => onChange({ drawerQuote: e.target.value.slice(0, 24) })}
              className="w-36 px-1.5 py-0.5 rounded-md bg-[#0d1117] border border-[#2b3547] text-[10px] font-mono text-orange-300 text-center outline-none focus:border-orange-500/60"
            />
          </Row>
          <button
            onClick={() => onChange({ includeMoonStand: !(value.includeMoonStand ?? true) })}
            className="w-full flex items-center justify-between px-2 py-1.5 rounded-md bg-[#151b26] border border-[#2b3547] hover:border-[#3b475c] transition cursor-pointer"
          >
            <span className="text-[10px] text-slate-300">{ar ? 'قاعدة أباجورة القمر' : 'Moon lamp stand'}</span>
            <span
              className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                value.includeMoonStand !== false
                  ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                  : 'bg-slate-600/20 text-slate-400 border border-slate-600/40'
              }`}
            >
              {value.includeMoonStand !== false ? (ar ? 'مفعّل' : 'ON') : ar ? 'متوقف' : 'OFF'}
            </span>
          </button>
        </Section>

        {/* Drawer running clearance */}
        <Section title={ar ? 'خلوص الأدراج المتحرك' : 'Drawer slide clearance'}>
          <Row label={ar ? 'جانبي لكل جهة' : 'Side (per side)'}>
            <NumberField
              value={value.drawerSideClearance ?? 1.0}
              min={0.5}
              max={2.5}
              step={0.1}
              unit="mm"
              onChange={(v) => onChange({ drawerSideClearance: v })}
            />
          </Row>
          <Row label={ar ? 'علوي (ثابت)' : 'Top (fixed)'}>
            <span className="font-mono text-[10.5px] text-slate-300">1.5 mm</span>
          </Row>
        </Section>

        {/* Master presentation slider */}
        <Section title={ar ? 'معاينة فتح البوكس بالكامل' : 'Full presentation opening'}>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={Math.round(showcase * 100)}
            onChange={(e) => onShowcaseChange(Number(e.target.value) / 100)}
            className="w-full accent-orange-500"
          />
          <div className="flex justify-between text-[9px] font-mono text-slate-500">
            <span>0%</span>
            <span className="text-orange-300">{Math.round(showcase * 100)}%</span>
            <span>100%</span>
          </div>
        </Section>

        {/* Live breakdown */}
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
      </div>
    </div>
  );
}
