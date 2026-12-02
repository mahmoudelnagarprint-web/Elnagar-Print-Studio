/**
 * DeskOrganizer properties panel — Arabic-first controls for the modular
 * desk / file / drawer / pen organizer generator.
 *
 * The panel only reports the generator's own dimensions upwards; the global
 * material thickness lives in the Manufacturing section and is passed through
 * the normal generator params. A live metric strip shows the solved part count,
 * the true top depth and every drawer clearance so the mechanical fit reads
 * correctly before opening the 3D view.
 *
 * Nothing here recomputes geometry: every number comes from the authoritative
 * `solveDeskOrganizer` solver so the panel, the 2D bed, the DXF and the 3D view
 * can never disagree.
 */

import React, { useMemo } from 'react';
import {
  solveDeskOrganizer,
  type DeskOrganizerBottomDrawerSpan,
  type DeskOrganizerDrawerHandleStyle,
  type DeskOrganizerFileBaySide,
  type DeskOrganizerOptions,
  type DeskOrganizerPenMode,
  type DeskOrganizerSidePattern,
  type DeskOrganizerSideProfile,
} from '../../engine-2d/generators/desk-organizer';
import { NumberField } from './NumberField';

export type DeskOrganizerUiState = Omit<DeskOrganizerOptions, 'thickness'>;

export const DESK_ORGANIZER_DEFAULTS: DeskOrganizerUiState = {
  width: 340,
  depth: 245,
  height: 280,
  sideProfile: 'sloped_stepped',
  topDepthRatio: 0.48,
  frontLipHeight: 55,
  includeFeet: false,
  fileBayCount: 2,
  fileBaySide: 'right',
  fileBayWidth: 75,
  shelfCount: 3,
  shelfCols: 1,
  shelfAsDrawer: [false, false, false],
  bottomDrawerCount: 1,
  bottomDrawerHeight: 62,
  bottomDrawerSpan: 'shelves_only',
  drawerHandleStyle: 'finger_notch',
  penStorageMode: 'top_rear',
  penCompartments: 2,
  penGridCols: 3,
  penGridRows: 2,
  sidePattern: 'islamic_geo',
  drawerPreview: 0,
  tabWidth: 10,
};

interface DeskOrganizerPanelProps {
  lang: 'ar' | 'en';
  value: DeskOrganizerUiState;
  onChange: (patch: Partial<DeskOrganizerUiState>) => void;
  thickness: number;
}

const ORANGE_TXT = 'text-orange-400';

function Slider({
  label,
  unit,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  unit: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
}) {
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
      <span className={`w-8 h-4 rounded-full relative transition ${on ? 'bg-emerald-500' : 'bg-[#39445a]'}`}>
        <span
          className={`absolute top-0.5 w-3 h-3 rounded-full bg-white transition-all ${
            on ? 'start-[18px]' : 'start-0.5'
          }`}
        />
      </span>
    </button>
  );
}

/** Segmented choice chips. */
function Chips<T extends string | number>({
  options,
  value,
  onSelect,
  cols = 2,
}: {
  options: { v: T; label: string }[];
  value: T;
  onSelect: (v: T) => void;
  cols?: number;
}) {
  return (
    <div className={`grid gap-1.5`} style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
      {options.map((o) => {
        const active = o.v === value;
        return (
          <button
            key={String(o.v)}
            onClick={() => onSelect(o.v)}
            className={`px-2 py-1.5 rounded-lg text-[11px] font-bold transition cursor-pointer border truncate ${
              active
                ? 'bg-orange-500/15 border-orange-500/50 text-orange-300'
                : 'bg-[#1e2633] border-[#2b3547] text-slate-400 hover:text-slate-200'
            }`}
            title={o.label}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function Section({
  title,
  icon,
  children,
}: {
  title: string;
  icon: string;
  children: React.ReactNode;
}) {
  return (
    <div className="bg-[#161b24] rounded-xl border border-[#232c3b] overflow-hidden">
      <div className="px-3 py-2 flex items-center gap-2 border-b border-[#232c3b] bg-[#131821]">
        <span className="text-[13px]">{icon}</span>
        <span className="text-[11px] font-bold text-slate-200">{title}</span>
      </div>
      <div className="p-3 flex flex-col gap-2.5">{children}</div>
    </div>
  );
}

/** Live front-elevation sketch of the solved organizer. */
function OrganizerPreview({ model }: { model: ReturnType<typeof solveDeskOrganizer> | null }) {
  const path = useMemo(() => {
    if (!model) return '';
    const L = model.layout;
    const H = L.H;
    const W = L.W;
    // Side silhouette in world X/Y, normalised into a 84 × 74 box.
    const s = Math.min(78 / Math.max(1, L.D), 70 / Math.max(1, H));
    const ox = 42 - (L.D * s) / 2;
    const oy = 76;
    const X = (z: number) => (ox + z * s).toFixed(2);
    const Y = (y: number) => (oy - y * s).toFixed(2);
    const pts: string[] = [`M ${X(0)} ${Y(0)}`];
    const n = 18;
    for (let i = 0; i <= n; i++) {
      const z = (i / n) * H;
      pts.push(`L ${X(L.profile.depthAtZ(z))} ${Y(z)}`);
    }
    pts.push(`L ${X(0)} ${Y(H)}`, 'Z');
    void W;
    return pts.join(' ');
  }, [model]);

  return (
    <div className="bg-[#0d1117] rounded-lg border border-[#232c3b] p-1 flex items-center gap-2">
      <svg viewBox="0 0 84 80" className="w-[58%] h-[74px]" aria-hidden="true">
        <path d={path} fill="rgba(251,146,60,0.14)" stroke="#fb923c" strokeWidth="1.2" strokeLinejoin="round" />
        {model && (
          <>
            {model.layout.shelfLevels.map((lv) => (
              <line
                key={`s${lv.index}`}
                x1={(42 - (model.layout.D * Math.min(78 / Math.max(1, model.layout.D), 70 / Math.max(1, model.layout.H))) / 2) + 2}
                x2={42 + (model.layout.D * Math.min(78 / Math.max(1, model.layout.D), 70 / Math.max(1, model.layout.H))) / 2 - 2}
                y1={76 - lv.plateY1 * Math.min(78 / Math.max(1, model.layout.D), 70 / Math.max(1, model.layout.H))}
                y2={76 - lv.plateY1 * Math.min(78 / Math.max(1, model.layout.D), 70 / Math.max(1, model.layout.H))}
                stroke={lv.asDrawer ? '#fbbf24' : '#475569'}
                strokeWidth="1.1"
              />
            ))}
          </>
        )}
      </svg>
      <div className="flex-1 text-[9px] font-mono text-slate-400 leading-tight flex flex-col gap-0.5">
        {model ? (
          <>
            <span>parts <b className={ORANGE_TXT}>{model.metrics.partCount}</b></span>
            <span>drawers <b className={ORANGE_TXT}>{model.metrics.drawerCount}</b></span>
            <span>top D <b className={ORANGE_TXT}>{model.metrics.topDepthMm.toFixed(1)}</b></span>
            <span>bay W <b className={ORANGE_TXT}>{(model.layout.shelfZone.x1 - model.layout.shelfZone.x0).toFixed(0)}</b></span>
            <span className="text-emerald-400">kerf 0 · clr 0</span>
          </>
        ) : (
          <span className="text-rose-400">—</span>
        )}
      </div>
    </div>
  );
}

export function DeskOrganizerPanel({ lang, value, onChange, thickness }: DeskOrganizerPanelProps) {
  const ar = lang === 'ar';

  // ONE authoritative solve drives the sketch and the metric strip.
  const solution = useMemo(() => {
    try {
      return solveDeskOrganizer({ ...value, thickness });
    } catch {
      return null;
    }
  }, [value, thickness]);
  const metrics = solution ? solution.metrics : null;

  const shelfAsDrawer = useMemo(() => {
    const arr = value.shelfAsDrawer ?? [];
    return Array.from({ length: value.shelfCount ?? 3 }, (_, i) => Boolean(arr[i]));
  }, [value.shelfAsDrawer, value.shelfCount]);

  const setShelfCount = (n: number) => {
    const prev = shelfAsDrawer;
    const next = Array.from({ length: n }, (_, i) => Boolean(prev[i]));
    onChange({ shelfCount: n, shelfAsDrawer: next });
  };

  const toggleShelf = (i: number) => {
    const next = shelfAsDrawer.slice();
    next[i] = !next[i];
    onChange({ shelfAsDrawer: next });
  };

  const profiles: { v: DeskOrganizerSideProfile; label: string }[] = [
    { v: 'sloped_stepped', label: ar ? 'مائل متدرج' : 'Stepped slope' },
    { v: 'sloped_straight', label: ar ? 'مائل مستقيم' : 'Straight slope' },
    { v: 'curved_arch', label: ar ? 'مقوّس (أرش)' : 'Curved arch' },
  ];
  const patterns: { v: DeskOrganizerSidePattern; label: string }[] = [
    { v: 'islamic_geo', label: ar ? 'هندسي / مشربية' : 'Islamic geo' },
    { v: 'chevron', label: ar ? 'خطوط مائلة' : 'Chevron' },
    { v: 'plain', label: ar ? 'سادة' : 'Plain' },
  ];
  const baySides: { v: DeskOrganizerFileBaySide; label: string }[] = [
    { v: 'right', label: ar ? 'يمين المنظم' : 'Right side' },
    { v: 'left', label: ar ? 'يسار المنظم' : 'Left side' },
  ];
  const spans: { v: DeskOrganizerBottomDrawerSpan; label: string }[] = [
    { v: 'shelves_only', label: ar ? 'تحت الأرفف فقط' : 'Under shelves' },
    { v: 'full_width', label: ar ? 'بطول المنظم' : 'Full width' },
  ];
  const handles: { v: DeskOrganizerDrawerHandleStyle; label: string }[] = [
    { v: 'finger_notch', label: ar ? 'فتحة إصبع' : 'Finger notch' },
    { v: 'cross_knob', label: ar ? 'مقبض صليب' : 'Cross knob' },
    { v: 'bar_pull', label: ar ? 'مقبض U' : 'Bar pull' },
  ];
  const penModes: { v: DeskOrganizerPenMode; label: string }[] = [
    { v: 'top_rear', label: ar ? 'أقلام خلفية علوية' : 'Top rear' },
    { v: 'front_cup', label: ar ? 'كوب أمامي' : 'Front cup' },
    { v: 'slanted_grid', label: ar ? 'شبكة مائلة' : 'Slanted grid' },
    { v: 'none', label: ar ? 'بدون' : 'None' },
  ];

  return (
    <div className="flex flex-col gap-3">
      <Section title={ar ? 'الهيكل والأبعاد' : 'Chassis & dimensions'} icon="📐">
        <OrganizerPreview model={solution} />
        <Slider
          label={ar ? 'العرض الكلي (مم)' : 'Overall width (mm)'}
          unit="mm" min={200} max={520} step={5}
          value={value.width} onChange={(v) => onChange({ width: v })}
        />
        <Slider
          label={ar ? 'العمق الكلي (مم)' : 'Overall depth (mm)'}
          unit="mm" min={170} max={350} step={5}
          value={value.depth} onChange={(v) => onChange({ depth: v })}
        />
        <Slider
          label={ar ? 'الارتفاع الكلي (مم)' : 'Overall height (mm)'}
          unit="mm" min={180} max={380} step={5}
          value={value.height} onChange={(v) => onChange({ height: v })}
        />
        <Slider
          label={ar ? 'ارتفاع الحافة الأمامية للملفات (مم)' : 'File lip height (mm)'}
          unit="mm" min={35} max={95} step={1}
          value={value.frontLipHeight ?? 55} onChange={(v) => onChange({ frontLipHeight: v })}
        />
        <Slider
          label={ar ? 'نسبة العمق عند القمة' : 'Top depth ratio'}
          unit="×" min={0.42} max={0.55} step={0.01}
          value={value.topDepthRatio ?? 0.48} onChange={(v) => onChange({ topDepthRatio: v })}
        />
        <div className="text-[10px] text-slate-500 font-medium mb-0.5">
          {ar ? 'شكل ميل الجوانب' : 'Side profile'}
        </div>
        <Chips options={profiles} value={(value.sideProfile ?? 'sloped_stepped') as DeskOrganizerSideProfile} onSelect={(v) => onChange({ sideProfile: v })} cols={2} />
        <Toggle
          label={ar ? 'أرجل سفلية مرتفعة (12 مم)' : 'Raised feet (12 mm)'}
          on={Boolean(value.includeFeet)}
          onChange={() => onChange({ includeFeet: !value.includeFeet })}
        />
      </Section>

      <Section title={ar ? 'أماكن تخزين الملفات' : 'Vertical file storage'} icon="🗂️">
        <Slider
          label={ar ? 'عدد خانات الملفات الرأسية' : 'File bay count'}
          unit="" min={0} max={4} step={1}
          value={value.fileBayCount ?? 2} onChange={(v) => onChange({ fileBayCount: v })}
        />
        <div className="text-[10px] text-slate-500 font-medium mb-0.5">
          {ar ? 'موقع خانات الملفات' : 'File bay side'}
        </div>
        <Chips options={baySides} value={(value.fileBaySide ?? 'right') as DeskOrganizerFileBaySide} onSelect={(v) => onChange({ fileBaySide: v })} cols={2} />
        <Slider
          label={ar ? 'عرض خانة الملف الواحدة (مم)' : 'File bay width (mm)'}
          unit="mm" min={55} max={110} step={1}
          value={value.fileBayWidth ?? 75} onChange={(v) => onChange({ fileBayWidth: v })}
        />
        <div className="text-[10px] text-slate-500 leading-snug">
          {ar
            ? 'يُضبط العرض تلقائياً كي تحتفظ منطقة الأرفف بـ 110 مم على الأقل.'
            : 'Auto-clamped so the shelf zone keeps at least 110 mm clear.'}
        </div>
      </Section>

      <Section title={ar ? 'الأرفف العرضية وتحويلها لأدراج' : 'Shelves & drawer conversion'} icon="📚">
        <Slider
          label={ar ? 'عدد الأرفف العرضية' : 'Shelf count'}
          unit="" min={1} max={5} step={1}
          value={value.shelfCount ?? 3} onChange={(v) => setShelfCount(v)}
        />
        <div className="text-[10px] text-slate-500 font-medium mb-0.5">
          {ar ? 'عدد أعمدة الأرفف' : 'Shelf columns'}
        </div>
        <Chips
          options={[
            { v: 1, label: ar ? 'عريض كامل' : 'Full width' },
            { v: 2, label: ar ? 'مقسّم نصفين' : 'Split in two' },
          ]}
          value={(value.shelfCols ?? 1) as 1 | 2}
          onSelect={(v) => onChange({ shelfCols: v as 1 | 2 })}
          cols={2}
        />
        <div className="text-[10px] text-slate-500 font-medium mb-0.5">
          {ar ? 'تحويل الأرفف لأدراج' : 'Convert shelf → drawer'}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {shelfAsDrawer.map((on, i) => (
            <button
              key={i}
              onClick={() => toggleShelf(i)}
              className={`px-2 py-1 rounded-lg text-[10px] font-bold transition cursor-pointer border ${
                on
                  ? 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                  : 'bg-[#1e2633] border-[#2b3547] text-slate-400 hover:text-slate-200'
              }`}
            >
              {i === 0
                ? ar ? 'رف 1 (سفلي)' : 'Shelf 1 (bottom)'
                : ar ? `رف ${i + 1}` : `Shelf ${i + 1}`}
              <span className="ms-1 opacity-70">{on ? (ar ? 'درج' : 'drawer') : (ar ? 'مفتوح' : 'open')}</span>
            </button>
          ))}
        </div>
      </Section>

      <Section title={ar ? 'الأدراج السفلية' : 'Bottom drawers'} icon="🗄️">
        <Slider
          label={ar ? 'عدد الأدراج السفلية' : 'Bottom drawer count'}
          unit="" min={0} max={3} step={1}
          value={value.bottomDrawerCount ?? 1} onChange={(v) => onChange({ bottomDrawerCount: v })}
        />
        <Slider
          label={ar ? 'ارتفاع الدرج السفلي (مم)' : 'Bottom drawer height (mm)'}
          unit="mm" min={42} max={95} step={1}
          value={value.bottomDrawerHeight ?? 62} onChange={(v) => onChange({ bottomDrawerHeight: v })}
        />
        <div className="text-[10px] text-slate-500 font-medium mb-0.5">
          {ar ? 'امتداد الأدراج السفلية' : 'Bottom drawer span'}
        </div>
        <Chips options={spans} value={(value.bottomDrawerSpan ?? 'shelves_only') as DeskOrganizerBottomDrawerSpan} onSelect={(v) => onChange({ bottomDrawerSpan: v })} cols={2} />
        <div className="text-[10px] text-slate-500 font-medium mb-0.5">
          {ar ? 'شكل مقبض الدرج' : 'Drawer handle style'}
        </div>
        <Chips options={handles} value={(value.drawerHandleStyle ?? 'finger_notch') as DeskOrganizerDrawerHandleStyle} onSelect={(v) => onChange({ drawerHandleStyle: v })} cols={3} />
      </Section>

      <Section title={ar ? 'أماكن تخزين الأقلام' : 'Pen storage'} icon="✏️">
        <Chips options={penModes} value={(value.penStorageMode ?? 'top_rear') as DeskOrganizerPenMode} onSelect={(v) => onChange({ penStorageMode: v })} cols={2} />
        {(value.penStorageMode === 'top_rear' || value.penStorageMode === 'front_cup') && (
          <Slider
            label={ar ? 'عدد خانات الأقلام' : 'Pen compartments'}
            unit="" min={2} max={4} step={1}
            value={value.penCompartments ?? 2} onChange={(v) => onChange({ penCompartments: v })}
          />
        )}
        {value.penStorageMode === 'slanted_grid' && (
          <>
            <Slider
              label={ar ? 'أعمدة شبكة الأقلام المائلة' : 'Pen grid columns'}
              unit="" min={2} max={4} step={1}
              value={value.penGridCols ?? 3} onChange={(v) => onChange({ penGridCols: v })}
            />
            <Slider
              label={ar ? 'صفوف شبكة الأقلام المائلة' : 'Pen grid rows'}
              unit="" min={2} max={3} step={1}
              value={value.penGridRows ?? 2} onChange={(v) => onChange({ penGridRows: v })}
            />
            <div className="text-[10px] text-slate-500 leading-snug">
              {ar
                ? 'أرفف مائلة 18° للخلف كي لا تتدحرج الأقلام.'
                : 'Slats tilted 18° to the back so pens never roll out.'}
            </div>
          </>
        )}
      </Section>

      <Section title={ar ? 'الزخرفة والمعاينة' : 'Decoration & preview'} icon="🎛️">
        <div className="text-[10px] text-slate-500 font-medium mb-0.5">
          {ar ? 'زخرفة الجوانب' : 'Side pattern'}
        </div>
        <Chips options={patterns} value={(value.sidePattern ?? 'islamic_geo') as DeskOrganizerSidePattern} onSelect={(v) => onChange({ sidePattern: v })} cols={3} />
        <Slider
          label={ar ? 'معاينة فتح الأدراج' : 'Drawer pull-out preview'}
          unit="%" min={0} max={100} step={1}
          value={Math.round((value.drawerPreview ?? 0) * 100)}
          onChange={(v) => onChange({ drawerPreview: v / 100 })}
        />
        <div className="text-[10px] text-slate-500 leading-snug">
          {ar
            ? 'المعاينة تؤثر على العرض ثلاثي الأبعاد فقط، ولا تغيّر أي قطعة مقصوصة.'
            : 'Preview affects the 3D view only — no cut part changes.'}
        </div>
        {metrics && (
          <div className="mt-1 grid grid-cols-2 gap-1 text-[10px] font-mono">
            <span className="text-slate-400">
              {ar ? 'عدد القطع' : 'Parts'}: <b className={ORANGE_TXT}>{metrics.partCount}</b>
            </span>
            <span className="text-slate-400">
              {ar ? 'عدد الأدراج' : 'Drawers'}: <b className={ORANGE_TXT}>{metrics.drawerCount}</b>
            </span>
            <span className="text-slate-400">
              {ar ? 'خانات ملفات' : 'File bays'}: <b className={ORANGE_TXT}>{metrics.fileBayCount}</b>
            </span>
            <span className="text-slate-400">
              {ar ? 'قطع أقلام' : 'Pen parts'}: <b className={ORANGE_TXT}>{metrics.penPartCount}</b>
            </span>
            <span className="text-emerald-400 col-span-2">
              kerf {metrics.kerfMm} · fixed clr {metrics.fixedClearanceMm} · slide {metrics.slidingClearances.side}/
              {metrics.slidingClearances.top}/{metrics.slidingClearances.back}
            </span>
          </div>
        )}
      </Section>
    </div>
  );
}
