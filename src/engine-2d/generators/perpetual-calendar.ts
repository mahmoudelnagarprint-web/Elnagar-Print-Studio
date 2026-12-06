/**
 * PerpetualCalendar — native parametric «مولد التقويم الخشبي الدائم» generator.
 *
 * A complete commercial calendar family (7 presets) built strictly on the
 * studio's verified engines:
 *
 *   • SmartJoineryEngine (`../joinery-engine`) — every FIXED wood-to-wood
 *     interface (desk base mortises, wedge side walls, cross-stand slot, rail
 *     plaque feet) is a real tab ↔ mortise pair with kerf = 0 and
 *     clearance = 0, registered in 3D world space through
 *     `buildWorldMatingPair` so the CLI verifier proves ≤ 0.001 mm mating and
 *     zero orphan records.
 *   • Precision mechanical clearances — EVERY movable indicator (slip-on
 *     acrylic rings, captive serpentine/linear sliders, window cursors) uses
 *     its own isolated radial / per-side clearance, far away from the fixed
 *     joinery contract:
 *         ring inner diameter   = token diameter + 2 · ringClearance
 *         slider neck diameter  = track width     − 2 · trackClearance
 *         slider rear flange    = track width     + 4.5 mm (cannot fall out)
 *   • text-vectorizer + multi-svg-decor — Arabic / English / Hijri labels are
 *     engraved on `LAYER_ENGRAVE`; the raised header / logo overlays are cut on
 *     `LAYER_CUT_ACRYLIC`; custom SVG artwork is auto-fitted with a keep-out.
 *   • SvgExportEngine — MDF (main board, bases, spacers, backers), acrylic
 *     (rings, cursors, raised header, charms, logo) and engrave (labels, dates,
 *     glue guides) are emitted on three clean colour-coded layers at 1:1 mm.
 *
 * Label engine
 * ------------
 * `buildCalendarLabels()` is the single verified source of truth for every
 * printed string: exactly 12 unique months, 7 unique weekdays and 1..31
 * (1..30 for Hijri, or 1..31 with the toggle) unique day numerals, with the
 * week starting on Saturday / Sunday / Monday and Arabic-Indic / Western
 * numeral styles. The CLI gate asserts 0 duplicates and 0 empty labels.
 *
 * Interactive 3D preview
 * ----------------------
 * `perpetualCalendarPreviewMoves()` returns PREVIEW-ONLY per-part translations
 * (keyed by part id) that slide the movable rings / captive sliders from their
 * canonical pose (month 1, day 1, weekday 0) to the requested date. The viewer
 * applies them on top of the seated assembly pose, so the `parts` array (and
 * therefore the grounding offset) never changes while the date is animated.
 */

import type { Contour2D, JointRecord, Part2D, Point2D } from '../types';
import {
  arcPoints,
  boundsOf,
  canonicalOuter,
  circlePoints,
  cleanPolygon,
  makePart,
  roundedRectPoints,
  unionRects,
} from '../variant-kit';
import {
  attachJointRecords,
  buildWorldMatingPair,
  canonicalHoleWinding,
  clamp,
  resolveJoineryConfig,
  rotateLocalToWorld,
  type JoineryConfig,
  type TabMortisePair,
} from '../joinery-engine';
import { contourBounds, normaliseContours } from '../multi-svg-decor';
import { computeAssemblyBounds } from '../../engine-3d/grounding';
import { vectorizeText } from '../text-vectorizer';
import { buildGlyphContours } from './collage-frame';

/* ────────────────────────────────────────────────────────────────────────── */
/*  Public preset contract                                                    */
/* ────────────────────────────────────────────────────────────────────────── */

export type PerpetualCalendarPresetId =
  | 'arch_rainbow_rings'
  | 'desk_serpentine_slider'
  | 'wall_serpentine_pills'
  | 'honeycomb_wedge'
  | 'modern_cord_slider'
  | 'arch_cross_stand'
  | 'executive_rail_slider';

export type CalendarLocale = 'en' | 'ar' | 'hijri';
export type CalendarWeekStart = 'sat' | 'sun' | 'mon';
export type CalendarNumeralStyle = 'arabic_indic' | 'western';
/** Legacy alias kept for older saved projects. */
export type CalendarNumeralStyleInput = CalendarNumeralStyle | 'arabic';
export type CalendarSliderShape =
  | 'duck'
  | 'panda'
  | 'heart'
  | 'star'
  | 'circle'
  | 'custom_svg';
export type CalendarHeaderShape = 'bee' | 'leaf' | 'heart' | 'custom_svg';
export type CalendarCharmShape = 'smiley' | 'heart' | 'star' | 'custom_svg';
export type CalendarMountStyle = 'desk' | 'wall';
/** Wall / desk mounting intent (auto follows the preset family). */
export type CalendarMountMode = 'auto' | 'wall' | 'desk' | 'desk_and_wall';
/** Laser-cut wall-hanging hardware style. */
export type CalendarWallHangerStyle =
  | 'keyhole_twin'
  | 'keyhole_center'
  | 'round_holes_twin'
  | 'top_tab_hole'
  | 'none';

export interface PerpetualCalendarDecorEntry {
  /** Addressable surface id — see `PERPETUAL_DECOR_SLOTS`. */
  slot: string;
  source: 'preset' | 'custom_svg';
  presetId?: string;
  /** Parsed SVG / traced raster contours (source units, upright). */
  contours?: Point2D[][];
  mode: 'cut' | 'engrave' | 'overlay_acrylic';
  scale?: number;
  rotationDeg?: number;
  offsetX?: number;
  offsetY?: number;
  mirrorX?: boolean;
  mirrorY?: boolean;
  fileName?: string;
}

export interface PerpetualCalendarOptions {
  /** One of the 7 commercial presets (default `arch_rainbow_rings`). */
  preset?: PerpetualCalendarPresetId;
  /** Material thickness (mm). Studio default 2.6, fully parametric 2.0–6.0. */
  thickness?: number;
  /** Main board width (mm). */
  width?: number;
  /** Main board height (mm). */
  height?: number;
  /** Desk base depth (mm) — ignored by the wall preset. */
  baseDepth?: number;
  /** Desk footprint depth for the wedge / cross-stand / rail presets (mm). */
  standDepth?: number;
  /** Lean-back angle for the tilted presets (degrees). */
  tiltAngleDeg?: number;
  /** Desk or wall mounting (preset 3 defaults to wall; feet are optional). */
  mountStyle?: CalendarMountStyle;
  /** Wall / desk / dual mounting intent (default `auto` follows the preset). */
  mountMode?: CalendarMountMode;
  /** Wall-hanging hardware (default `keyhole_twin` whenever wall-enabled). */
  wallHangerStyle?: CalendarWallHangerStyle;
  /** Removable desk feet for the wall preset. */
  includeDeskFeet?: boolean;

  /** Label language: English, Arabic (Gregorian) or Arabic (Hijri). */
  calendarLocale?: CalendarLocale;
  /** First day of the displayed week (default: sat — Saturday-first). */
  weekStartsOn?: CalendarWeekStart;
  /** Day numerals style (default: arabic_indic for ar/hijri, western for en). */
  numeralStyle?: CalendarNumeralStyleInput;
  /** Hijri day count — 30 (default) or 31. */
  hijriDayCount?: number;
  /** Faint recessed glue-alignment guides on the front board (default true). */
  includeGlueGuides?: boolean;

  /** Radial slip clearance of a ring over its token (mm, default 0.5). */
  ringClearanceMm?: number;
  /** Per-side sliding clearance of a captive slider neck in its track (mm). */
  trackClearanceMm?: number;
  /** Acrylic ring rim width (mm, default 3.5). */
  ringRimWidthMm?: number;
  /** Captive track width (mm, default 12). */
  trackWidthMm?: number;

  /** Raised header / editable quote (English or Arabic). */
  title?: string;
  quote?: string;
  headerShape?: CalendarHeaderShape;
  /** Hanging charm silhouette (modern cord slider). */
  charmShape?: CalendarCharmShape;
  /** Sliding marker silhouette. */
  sliderShape?: CalendarSliderShape;
  /** Parsed custom slider silhouette contours. */
  customSliderSvg?: Point2D[][];
  /** Parsed custom header / silhouette-tab contours. */
  customHeaderSvg?: Point2D[][];
  /** Parsed company logo contours (executive branding zone). */
  logoContours?: Point2D[][];
  logoName?: string;
  logoTagline?: string;
  /** Business-card / pen slot cut-out in the branding zone. */
  includeCardSlot?: boolean;
  /** 1–3 coloured highlight rings for birthdays / holidays. */
  specialEventDiscs?: number;
  /** Multi-SVG decoration studio entries. */
  decor?: PerpetualCalendarDecorEntry[];
  /** SmartJoineryEngine live configuration (authoritative when supplied). */
  joinery?: Partial<JoineryConfig> | null;
}

export interface PerpetualCalendarPreview {
  /** 1..12 */
  month: number;
  /** 1..31 (clamped to the active label set) */
  day: number;
  /** 0..6 display-order weekday index */
  weekday: number;
}

export const PERPETUAL_CALENDAR_PRESETS: Record<
  PerpetualCalendarPresetId,
  {
    id: PerpetualCalendarPresetId;
    name: { ar: string; en: string };
    mount: CalendarMountStyle;
    blurb: { ar: string; en: string };
    defaults: Partial<PerpetualCalendarOptions>;
  }
> = {
  arch_rainbow_rings: {
    id: 'arch_rainbow_rings',
    name: { ar: 'تقويم قوسي بحلقات دائرية', en: 'Arch rainbow rings' },
    mount: 'desk',
    blurb: {
      ar: 'قوس نصف دائري، ١٢ قرص شهور على المحيط، شبكة أيام ٧×٥ وحلقات أكريليك منزلقة',
      en: 'Semicircular arch, 12 month discs on the perimeter, 7×5 day grid and slip-on acrylic rings',
    },
    defaults: { width: 210, height: 275, baseDepth: 90, mountStyle: 'desk' },
  },
  desk_serpentine_slider: {
    id: 'desk_serpentine_slider',
    name: { ar: 'تقويم المسارات المتعرجة — مكتبي', en: 'Desk serpentine slider' },
    mount: 'desk',
    blurb: {
      ar: 'ساندويتش ثلاثي الطبقات بمسارات متعرجة ومؤشرات منزلقة أسيرة لا تسقط',
      en: 'Three-layer captive-track sandwich with serpents and trapped sliding markers',
    },
    defaults: { width: 220, height: 270, baseDepth: 90, mountStyle: 'desk' },
  },
  wall_serpentine_pills: {
    id: 'wall_serpentine_pills',
    name: { ar: 'تقويم حائط بالمسارات المتعرجة والكبسولات', en: 'Wall serpentine pills' },
    mount: 'wall',
    blurb: {
      ar: 'تقويم جداري بسبع كبسولات أيام وحلقة كبسولة منزلقة ومسارات متعرجة',
      en: 'Wall calendar with 7 weekday pills, a movable pill ring and serpentine tracks',
    },
    defaults: { width: 340, height: 275, baseDepth: 0, mountStyle: 'wall' },
  },
  honeycomb_wedge: {
    id: 'honeycomb_wedge',
    name: { ar: 'تقويم خلية النحل السداسي المائل', en: 'Honeycomb wedge' },
    mount: 'desk',
    blurb: {
      ar: 'حامل وتد مثلث مائل، ٣١ خلية سداسية، إطارات أيام مفرّغة ومسار شهور بمؤشر نافذة',
      en: 'Angled wedge stand, 31 hex tiles, hollow weekday frames and a month window cursor',
    },
    defaults: { width: 270, height: 195, baseDepth: 120, tiltAngleDeg: 18, mountStyle: 'desk' },
  },
  modern_cord_slider: {
    id: 'modern_cord_slider',
    name: { ar: 'تقويم مكتبي مربع بمؤشر خيط وشريط شهور', en: 'Modern cord slider' },
    mount: 'desk',
    blurb: {
      ar: 'لوح مربع، خيط تعليق وقرص قلادة، ومسار شهور أفقي بمؤشر نافذة',
      en: 'Rounded square board, hanging cord charm and a horizontal month window slider',
    },
    defaults: { width: 225, height: 225, baseDepth: 85, mountStyle: 'desk' },
  },
  arch_cross_stand: {
    id: 'arch_cross_stand',
    name: { ar: 'تقويم قوسي كلاسيكي بحامل متقاطع', en: 'Arch cross stand' },
    mount: 'desk',
    blurb: {
      ar: 'حامل متقاطع ذاتي القفل بدون صمغ، قرص شهور ٨+٤ وأيام ٨×٤ وحلقات مؤشر',
      en: 'Self-locking cross stand without glue, 8+4 month discs, 8×4 days and indicator rings',
    },
    defaults: { width: 195, height: 260, baseDepth: 100, tiltAngleDeg: 12, mountStyle: 'desk' },
  },
  executive_rail_slider: {
    id: 'executive_rail_slider',
    name: { ar: 'تقويم مكتبي تنفيذي بشرائح منزلقة + لوجو', en: 'Executive rail slider' },
    mount: 'desk',
    blurb: {
      ar: 'لوحة تنفيذية مائلة بأربعة شرائح منزلقة ومنطقة لوجو وشق كارت عمل',
      en: 'Angled executive plaque with 4 sliding rails, a logo zone and a business-card slot',
    },
    defaults: { width: 290, height: 125, baseDepth: 90, tiltAngleDeg: 14, mountStyle: 'desk' },
  },
};

export const PERPETUAL_CALENDAR_PRESET_LIST = Object.values(PERPETUAL_CALENDAR_PRESETS);

export const PERPETUAL_DECOR_SLOTS: readonly {
  id: string;
  group: 'board' | 'base' | 'header' | 'branding';
  name: { ar: string; en: string };
}[] = [
  { id: 'board_center', group: 'board', name: { ar: 'منتصف اللوح', en: 'Board centre' } },
  { id: 'board_corner', group: 'board', name: { ar: 'زاوية اللوح', en: 'Board corner' } },
  { id: 'header', group: 'header', name: { ar: 'العنوان البارز', en: 'Raised header' } },
  { id: 'base_front', group: 'base', name: { ar: 'واجهة القاعدة', en: 'Base front' } },
  { id: 'branding', group: 'branding', name: { ar: 'منطقة اللوجو', en: 'Branding zone' } },
] as const;

/* ────────────────────────────────────────────────────────────────────────── */
/*  Defaults                                                                  */
/* ────────────────────────────────────────────────────────────────────────── */

export const PERPETUAL_CALENDAR_DEFAULTS: Omit<
  PerpetualCalendarOptions,
  'thickness' | 'joinery'
> = {
  preset: 'arch_rainbow_rings',
  width: 210,
  height: 275,
  baseDepth: 90,
  standDepth: 100,
  tiltAngleDeg: 12,
  mountStyle: 'desk',
  mountMode: 'auto',
  wallHangerStyle: 'keyhole_twin',
  includeDeskFeet: false,
  calendarLocale: 'en',
  weekStartsOn: 'sat',
  numeralStyle: undefined,
  hijriDayCount: 30,
  includeGlueGuides: true,
  ringClearanceMm: 0.5,
  trackClearanceMm: 0.6,
  ringRimWidthMm: 3.5,
  trackWidthMm: 12,
  title: '',
  quote: '',
  headerShape: 'heart',
  charmShape: 'smiley',
  sliderShape: 'star',
  logoName: '',
  logoTagline: '',
  includeCardSlot: false,
  specialEventDiscs: 0,
  decor: [],
};

/* ────────────────────────────────────────────────────────────────────────── */
/*  Verified calendar label engine                                            */
/* ────────────────────────────────────────────────────────────────────────── */

export interface CalendarLabelSet {
  locale: CalendarLocale;
  weekStartsOn: CalendarWeekStart;
  numeralStyle: CalendarNumeralStyle;
  hijri: boolean;
  /** 7 short weekday labels in DISPLAY order (weekStartsOn first). */
  weekdaysShort: string[];
  /** 7 full weekday labels in DISPLAY order. */
  weekdaysFull: string[];
  /** 7 single-letter / single-glyph initials in DISPLAY order. */
  weekdayInitials: string[];
  /** 12 short month labels, JAN..DEC or Arabic / Hijri. */
  monthsShort: string[];
  /** 12 full month labels. */
  monthsFull: string[];
  /** 1..N day labels in the active numeral style (N = 31 or 30). */
  days: string[];
  /** Number of day tokens actually cut (31 / 30). */
  dayCount: number;
}

const EN_WEEKDAYS_SHORT = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const;
const EN_WEEKDAYS_FULL = [
  'SUNDAY',
  'MONDAY',
  'TUESDAY',
  'WEDNESDAY',
  'THURSDAY',
  'FRIDAY',
  'SATURDAY',
] as const;
const EN_WEEKDAY_INITIALS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'] as const;
const EN_MONTHS_SHORT = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
] as const;
const EN_MONTHS_FULL = [
  'JANUARY',
  'FEBRUARY',
  'MARCH',
  'APRIL',
  'MAY',
  'JUNE',
  'JULY',
  'AUGUST',
  'SEPTEMBER',
  'OCTOBER',
  'NOVEMBER',
  'DECEMBER',
] as const;

/** Arabic weekday names indexed by JavaScript day (0 = Sunday). */
const AR_WEEKDAYS_BY_JS = [
  'الأحد',
  'الإثنين',
  'الثلاثاء',
  'الأربعاء',
  'الخميس',
  'الجمعة',
  'السبت',
] as const;

const AR_MONTHS = [
  'يناير',
  'فبراير',
  'مارس',
  'أبريل',
  'مايو',
  'يونيو',
  'يوليو',
  'أغسطس',
  'سبتمبر',
  'أكتوبر',
  'نوفمبر',
  'ديسمبر',
] as const;

const HIJRI_MONTHS = [
  'محرم',
  'صفر',
  'ربيع ١',
  'ربيع ٢',
  'جمادى ١',
  'جمادى ٢',
  'رجب',
  'شعبان',
  'رمضان',
  'شوال',
  'ذو القعدة',
  'ذو الحجة',
] as const;

const ARABIC_DIGITS = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'] as const;

/** Convert a positive integer to Arabic-Indic digits (١٢٣). */
export function toArabicDigits(value: number): string {
  const n = Math.max(0, Math.trunc(Number.isFinite(value) ? value : 0));
  return String(n)
    .split('')
    .map((ch) => ARABIC_DIGITS[Number(ch)] ?? ch)
    .join('');
}

/**
 * Day-number formatter shared by every preset (discs, hex tiles, serpentine
 * tracks, cord board, cross arch and executive rails). `0`…`9` map to
 * `['٠','١','٢','٣','٤','٥','٦','٧','٨','٩']`, so 1…31 renders as ١…٣١.
 */
export function formatCalendarDay(
  day: number,
  numeralStyle: CalendarNumeralStyleInput = 'arabic_indic'
): string {
  const value = Math.max(0, Math.trunc(Number.isFinite(day) ? day : 0));
  const arabic = numeralStyle !== 'western';
  return arabic ? toArabicDigits(value) : String(value);
}

/** Normalise `'arabic'` (legacy) to the canonical `'arabic_indic'`. */
export function normalizeNumeralStyle(
  style: CalendarNumeralStyleInput | undefined
): CalendarNumeralStyle {
  return style === 'western' ? 'western' : 'arabic_indic';
}

/** Display-order JS day indices for a given first day of week. */
export function weekDisplayOrder(weekStartsOn: CalendarWeekStart): number[] {
  const start = weekStartsOn === 'sun' ? 0 : weekStartsOn === 'sat' ? 6 : 1;
  return Array.from({ length: 7 }, (_, i) => (start + i) % 7);
}

/** Display weekday index (0..6) for a Date, given the first day of week. */
export function weekdayDisplayIndex(date: Date, weekStartsOn: CalendarWeekStart): number {
  const order = weekDisplayOrder(weekStartsOn);
  const jsDay = date.getDay();
  return Math.max(0, order.indexOf(jsDay));
}

export interface CalendarLabelOptions {
  calendarLocale?: CalendarLocale;
  weekStartsOn?: CalendarWeekStart;
  numeralStyle?: CalendarNumeralStyleInput;
  hijriDayCount?: number;
}

/**
 * THE verified label engine. Returns exactly 12 unique months, 7 unique
 * weekdays and 1..N unique day labels — no duplicates, no empty string.
 */
export function buildCalendarLabels(options: CalendarLabelOptions = {}): CalendarLabelSet {
  const locale: CalendarLocale = options.calendarLocale ?? 'en';
  const weekStartsOn: CalendarWeekStart = options.weekStartsOn ?? 'sat';
  const numeralStyle: CalendarNumeralStyle = options.numeralStyle
    ? normalizeNumeralStyle(options.numeralStyle)
    : locale === 'en'
      ? 'western'
      : 'arabic_indic';
  const hijri = locale === 'hijri';
  const dayCount = hijri
    ? clamp(Math.trunc(options.hijriDayCount ?? 30), 29, 31)
    : 31;

  const order = weekDisplayOrder(weekStartsOn);

  let weekdaysShort: string[];
  let weekdaysFull: string[];
  let weekdayInitials: string[];
  let monthsShort: string[];
  let monthsFull: string[];

  if (locale === 'en') {
    weekdaysShort = order.map((jsDay) => EN_WEEKDAYS_SHORT[jsDay]);
    weekdaysFull = order.map((jsDay) => EN_WEEKDAYS_FULL[jsDay]);
    // Initials follow the SAME rotation, so disc k always matches the glyph.
    weekdayInitials = order.map((jsDay) => EN_WEEKDAY_INITIALS[jsDay]);
    monthsShort = [...EN_MONTHS_SHORT];
    monthsFull = [...EN_MONTHS_FULL];
  } else {
    weekdaysShort = order.map((jsDay) => AR_WEEKDAYS_BY_JS[jsDay]);
    weekdaysFull = order.map((jsDay) => AR_WEEKDAYS_BY_JS[jsDay]);
    weekdayInitials = AR_WEEKDAYS_BY_JS.map((name) => name.replace(/^ال/, '').slice(0, 1));
    weekdayInitials = order.map((jsDay) => weekdayInitials[jsDay]);
    monthsShort = hijri ? [...HIJRI_MONTHS] : [...AR_MONTHS];
    monthsFull = hijri ? [...HIJRI_MONTHS] : [...AR_MONTHS];
  }

  const days = Array.from({ length: dayCount }, (_, i) => formatCalendarDay(i + 1, numeralStyle));

  return {
    locale,
    weekStartsOn,
    numeralStyle,
    hijri,
    weekdaysShort,
    weekdaysFull,
    weekdayInitials,
    monthsShort,
    monthsFull,
    days,
    dayCount,
  };
}

/** The three extreme dates the CLI gate always exercises. */
export const CALENDAR_EDGE_DATES: readonly PerpetualCalendarPreview[] = [
  { month: 1, day: 1, weekday: 0 },
  { month: 7, day: 15, weekday: 3 },
  { month: 12, day: 31, weekday: 6 },
] as const;

/** Today's display date (month / day / display weekday) for the panel button. */
export function calendarToday(
  weekStartsOn: CalendarWeekStart = 'sat',
  now: Date = new Date()
): PerpetualCalendarPreview {
  return {
    month: now.getMonth() + 1,
    day: now.getDate(),
    weekday: weekdayDisplayIndex(now, weekStartsOn),
  };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Geometry primitives                                                       */
/* ────────────────────────────────────────────────────────────────────────── */

const DEG = Math.PI / 180;
const TAU = Math.PI * 2;

function signedArea(pts: readonly Point2D[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

function toCcw(pts: Point2D[]): Point2D[] {
  return signedArea(pts) < 0 ? [...pts].reverse() : [...pts];
}

function circlePts(cx: number, cy: number, r: number, segments = 48): Point2D[] {
  return circlePoints(cx, cy, Math.max(0.01, r), segments);
}

/** Pointy-top regular hexagon (flat vertical sides) — honeycomb tiles. */
function hexPts(cx: number, cy: number, r: number): Point2D[] {
  const pts: Point2D[] = [];
  for (let i = 0; i < 6; i++) {
    const a = (60 * i - 90) * DEG;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

function pillPts(cx: number, cy: number, w: number, h: number): Point2D[] {
  return roundedRectPoints(cx - w / 2, cy - h / 2, w, h, Math.min(h / 2, w / 2), 12);
}

function hole(id: string, points: Point2D[]): Contour2D {
  return {
    id,
    points: canonicalHoleWinding(points),
    isHole: true,
    closed: true,
    layer: 'cut',
  };
}

function engraveContour(id: string, points: Point2D[]): Contour2D {
  return {
    id,
    points: toCcw(points),
    isHole: false,
    closed: true,
    layer: 'engrave',
  };
}

/** Text outlines (canvas vectoriser in the browser, block glyphs in Node). */
const TEXT_CACHE = new Map<string, { outers: Point2D[][]; holes: Point2D[][] }>();

function textOutlines(
  text: string,
  sizeMm: number
): { outers: Point2D[][]; holes: Point2D[][] } {
  const clean = (text ?? '').trim();
  if (clean.length === 0) return { outers: [], holes: [] };
  const size = Math.max(4, sizeMm);
  const key = `${clean}|${size.toFixed(2)}`;
  const cached = TEXT_CACHE.get(key);
  if (cached) return cached;

  const isArabic = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(clean);
  const traced = vectorizeText({
    text: clean,
    fontId: isArabic ? 'arabic_naskh' : 'bold_classic',
    sizeMm: size,
  });
  let contours: { points: Point2D[]; isHole: boolean }[];
  if (traced && traced.contours.length > 0) {
    contours = traced.contours;
  } else {
    contours = buildGlyphContours(clean, size, 0, false).map((c) => ({
      points: c.points,
      isHole: Boolean(c.isHole),
    }));
  }
  const outers = contours.filter((c) => !c.isHole && c.points.length >= 3).map((c) => c.points);
  const holes = contours.filter((c) => c.isHole && c.points.length >= 3).map((c) => c.points);
  const result = { outers, holes };
  if (TEXT_CACHE.size < 256) TEXT_CACHE.set(key, result);
  return result;
}

/** Scale + centre a set of text outlines so they fit inside maxW × maxH at (cx, cy). */
function fitTextOutlines(
  contours: { outers: Point2D[][]; holes: Point2D[][] },
  cx: number,
  cy: number,
  maxW: number,
  maxH: number
): { outers: Point2D[][]; holes: Point2D[][] } {
  const all = [...contours.outers, ...contours.holes].flat();
  if (all.length === 0) return { outers: [], holes: [] };
  const b = boundsOf(all);
  const w = Math.max(b.width, 1e-6);
  const h = Math.max(b.height, 1e-6);
  const scale = Math.min(maxW / w, maxH / h);
  const mx = (b.minX + b.maxX) / 2;
  const my = (b.minY + b.maxY) / 2;
  const map = (pts: Point2D[]): Point2D[] =>
    pts.map(([x, y]) => [cx + (x - mx) * scale, cy + (y - my) * scale] as Point2D);
  return {
    outers: contours.outers.map(map),
    holes: contours.holes.map(map),
  };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Layout descriptors (shared by the builder, the auditor and the 3D preview) */
/* ────────────────────────────────────────────────────────────────────────── */

export type CalendarRingSlot = 'month' | 'day' | 'weekday' | 'pill' | 'hex';
export type CalendarSliderSlot = 'month' | 'day' | 'weekday';

export interface CalendarTokenSpec {
  id: string;
  kind: 'day' | 'month' | 'weekday';
  index: number;
  /** Board-local (or panel-local) centre in mm. */
  cx: number;
  cy: number;
  /** Disc / hex / pill token size in mm. */
  size: number;
  /** Engraved label. */
  label: string;
}

export interface CalendarRingSpec {
  id: string;
  slot: CalendarRingSlot;
  /** Token diameter this ring slips over (mm). */
  tokenD: number;
  innerD: number;
  outerD: number;
  rim: number;
  radialClearance: number;
  tokenIds: string[];
  /** Assembly-space centre of every token this ring can frame. */
  tokenWorld: [number, number, number][];
}

export interface CalendarSliderSpec {
  id: string;
  slot: CalendarSliderSlot;
  trackW: number;
  neckD: number;
  rearFlangeD: number;
  perSideClearance: number;
  /** Every physical part that moves together (flange + neck + front). */
  partIds: string[];
  tokenIds: string[];
  /** Assembly-space centre of every token this slider can frame. */
  tokenWorld: [number, number, number][];
  /** Row index of every token (for the serpentine direction audit). */
  tokenRows: number[];
  /** Optional offset subtracted from the preview index (split day rows). */
  indexOffset?: number;
}

export interface CalendarMoverSpec {
  id: string;
  slot: CalendarRingSlot | CalendarSliderSlot;
  /** Physical parts that translate together (plug / cursor pieces). */
  partIds: string[];
  tokenWorld: [number, number, number][];
}

export interface CalendarTrackSpec {
  id: string;
  width: number;
  rowCount: number;
  rowY: number[];
  rowSpacing: number;
  /** Solid material left between two neighbouring track rows (mm). */
  bridgeMm: number;
  x0: number;
  x1: number;
}

export interface CalendarGuideSpec {
  cx: number;
  cy: number;
  r: number;
  shape: 'circle' | 'hex' | 'pill';
}

export interface PerpetualCalendarLayout {
  preset: PerpetualCalendarPresetId;
  thickness: number;
  width: number;
  height: number;
  baseDepth: number;
  tiltAngleDeg: number;
  labels: CalendarLabelSet;
  tokens: CalendarTokenSpec[];
  rings: CalendarRingSpec[];
  sliders: CalendarSliderSpec[];
  /** Extra movable tokens (hex weekday plug …) that are not rings or sliders. */
  movers: CalendarMoverSpec[];
  /** Loose plug-in tokens with their socket clearance. */
  plugs: { id: string; plugD: number; socketD: number; radialClearance: number }[];
  tracks: CalendarTrackSpec[];
  guides: CalendarGuideSpec[];
  /** Board assembly transform used by every token world position. */
  boardTransform: { position: [number, number, number]; rotation: [number, number, number] };
  /** Exact Z/Y recentring shift baked into the assembly transforms. */
  originShift: [number, number, number];
  /** Canonical (month 1 / day 1 / weekday 0) pose index used by the preview. */
  canonicalIndex: { month: number; day: number; weekday: number };
}

export interface PerpetualCalendarAudit {
  preset: PerpetualCalendarPresetId;
  labels: CalendarLabelSet;
  dayCount: number;
  monthCount: number;
  weekdayCount: number;
  rings: {
    id: string;
    slot: CalendarRingSlot;
    tokenD: number;
    innerD: number;
    outerD: number;
    rim: number;
    radialClearance: number;
    passesClearance: boolean;
  }[];
  sliders: {
    id: string;
    slot: CalendarSliderSlot;
    trackW: number;
    neckD: number;
    rearFlangeD: number;
    perSideClearance: number;
    neckPasses: boolean;
    flangePasses: boolean;
  }[];
  /** Loose plug-in tokens (hex weekday plug): socket vs plug clearance. */
  plugs: {
    id: string;
    plugD: number;
    socketD: number;
    radialClearance: number;
    passesClearance: boolean;
  }[];
  tracks: CalendarTrackSpec[];
  guides: number;
  tokenCount: number;
}

/** Structurally compatible with the viewer's preview-only move contract. */
export interface CalendarPartMove {
  translate?: [number, number, number];
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Presets — layout + geometry                                              */
/* ────────────────────────────────────────────────────────────────────────── */

interface PresetContext {
  options: PerpetualCalendarOptions;
  t: number;
  W: number;
  H: number;
  baseD: number;
  tilt: number;
  labels: CalendarLabelSet;
  config: JoineryConfig;
  ringClearance: number;
  trackClearance: number;
  ringRim: number;
  trackW: number;
  /** Build parts when true; layout-only when false. */
  geometry: boolean;
  /** Shared LAYER_CUT_MDF / LAYER_CUT_ACRYLIC / LAYER_ENGRAVE helper. */
  session: Session;
}

interface PresetResult {
  layout: PerpetualCalendarLayout;
  parts: Part2D[];
}

interface PlacementRecord {
  part: Part2D;
  anchor: Point2D;
  world: [number, number, number];
  rotation: [number, number, number];
  normal?: [number, number, number];
}

interface Session {
  t: number;
  config: JoineryConfig;
  parts: Part2D[];
  byId: Map<string, Part2D>;
  placements: PlacementRecord[];
  add(part: Part2D): Part2D;
  place(
    part: Part2D,
    anchor: Point2D,
    world: [number, number, number],
    rotation: [number, number, number],
    normal?: [number, number, number]
  ): void;
  /** Re-apply every placement from the FINAL contour bounds (after tab unions). */
  finalize(): void;
  /**
   * Bake the exact floor/centre alignment into the transforms: shifts every
   * part so the RAW assembly is |minY| = |centerX| = |centerZ| = 0. Returns the
   * applied shift (mm) so joint world points can follow it.
   */
  recenter(): [number, number, number];
  engrave(part: Part2D, id: string, points: Point2D[]): void;
  text(part: Part2D, id: string, text: string, cx: number, cy: number, maxW: number, maxH: number, sizeMm: number): void;
  hole(part: Part2D, id: string, points: Point2D[]): void;
  addTabPoly(part: Part2D, poly: Point2D[]): void;
  recompute(part: Part2D): void;
  jointRecords: JointRecord[];
}

function createSession(t: number, config: JoineryConfig): Session {
  const parts: Part2D[] = [];
  const byId = new Map<string, Part2D>();
  const placements: PlacementRecord[] = [];
  const jointRecords: JointRecord[] = [];

  const session: Session = {
    t,
    config,
    parts,
    byId,
    placements,
    jointRecords,
    add(part: Part2D) {
      parts.push(part);
      byId.set(part.id, part);
      return part;
    },
    place(part, anchor, world, rotation, normal) {
      placements.push({ part, anchor, world, rotation, normal });
      placePart(part, anchor, world, rotation, normal);
    },
    finalize() {
      for (const record of placements) {
        placePart(record.part, record.anchor, record.world, record.rotation, record.normal);
      }
    },
    recenter() {
      if (parts.length === 0) return [0, 0, 0];
      // Re-seat once first: tab unions / hanger ears may have changed part
      // bounds after `place()` captured the old bounds centre, and the stale
      // transform would make the ground plane wander by that delta.
      session.finalize();
      const bounds = computeAssemblyBounds(parts, t);
      const shift: [number, number, number] = [
        -bounds.centerX,
        -bounds.minY,
        -bounds.centerZ,
      ];
      if (
        Math.abs(shift[0]) > 1e-12 ||
        Math.abs(shift[1]) > 1e-12 ||
        Math.abs(shift[2]) > 1e-12
      ) {
        for (const record of placements) {
          record.world = [
            record.world[0] + shift[0],
            record.world[1] + shift[1],
            record.world[2] + shift[2],
          ];
        }
      }
      session.finalize();
      return shift;
    },
    engrave(part, id, points) {
      if (points.length < 3) return;
      part.contours.push(engraveContour(id, points));
    },
    text(part, id, text, cx, cy, maxW, maxH, sizeMm) {
      const outlines = textOutlines(text, sizeMm);
      if (outlines.outers.length === 0 && outlines.holes.length === 0) return;
      const fitted = fitTextOutlines(outlines, cx, cy, maxW, maxH);
      fitted.outers.forEach((pts, i) => {
        part.contours.push(engraveContour(`${id}-o${i}`, cleanPolygon(pts)));
      });
      fitted.holes.forEach((pts, i) => {
        part.contours.push(engraveContour(`${id}-h${i}`, cleanPolygon(pts)));
      });
    },
    hole(part, id, points) {
      part.contours.push(hole(id, points));
      session.recompute(part);
    },
    addTabPoly(part, poly) {
      const idx = part.contours.findIndex((c) => !c.isHole && (c.layer ?? 'cut') === 'cut');
      if (idx < 0) return;
      const merged = unionRects([part.contours[idx].points, poly]);
      part.contours[idx] = { ...part.contours[idx], points: canonicalOuter(merged) };
      session.recompute(part);
    },
    recompute(part) {
      part.bounds = boundsOf(part.contours.flatMap((c) => c.points));
    },
  };
  return session;
}

/** Place a part so its local `anchor` lands exactly on the world point. */
function placePart(
  part: Part2D,
  anchor: Point2D,
  world: [number, number, number],
  rotation: [number, number, number],
  normal?: [number, number, number]
): void {
  const b = part.bounds;
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const rel = rotateLocalToWorld([anchor[0] - cx, anchor[1] - cy, 0], rotation);
  part.assemblyTransform = {
    position: [world[0] - rel[0], world[1] - rel[1], world[2] - rel[2]],
    rotation,
    ...(normal ? { normal } : {}),
  };
}

function boardPart(
  id: string,
  name: string,
  nameAr: string,
  t: number,
  outer: Point2D[],
  holesIn: Contour2D[]
): Part2D {
  return makePart(id, name, nameAr, t, [outer], holesIn, {
    position: [0, 0, 0],
    rotation: [0, 0, 0],
  });
}

/** q = tab centres along a span, from the LIVE JoineryConfig. */
function tabCentres(span: number, config: JoineryConfig, margin: number): number[] {
  const usable = Math.max(0, span - 2 * margin);
  if (usable < config.minTabWidth) return [];
  const count = Math.max(1, Math.floor((usable + config.gapRatio * config.tabWidth) / (config.tabWidth * (1 + config.gapRatio))));
  const width = config.tabWidth;
  const gap = usable > count * width ? (usable - count * width) / Math.max(1, count) : 0;
  const centres: number[] = [];
  const pitch = width + gap;
  for (let i = 0; i < count; i++) centres.push(margin + width / 2 + i * pitch);
  return centres;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Mounting / wall-hanging hardware                                          */
/* ────────────────────────────────────────────────────────────────────────── */

/** Strict structural keep-out around every wall-hanging cut (mm). */
export const CALENDAR_HANGER_EDGE_MARGIN_MM = 8.0;
/** Required clearance from tracks / spacer channels / glued token discs. */
export const CALENDAR_HANGER_CLEARANCE_MM = 5.0;
export const KEYHOLE_ENTRY_D_MM = 8.5;
export const KEYHOLE_SLOT_W_MM = 4.5;
export const KEYHOLE_SLOT_H_MM = 7.0;
export const KEYHOLE_TOTAL_H_MM = 14.0;
export const WALL_ROUND_HOLE_D_MM = 5.0;
export const WALL_TAB_HOLE_D_MM = 5.5;

export interface CalendarMounting {
  preset: PerpetualCalendarPresetId;
  mountMode: Exclude<CalendarMountMode, 'auto'>;
  wallEnabled: boolean;
  deskEnabled: boolean;
  /** Effective hardware style after keep-out fallbacks. */
  wallHangerStyle: CalendarWallHangerStyle;
  /** Rear board / plaque that carries the hanging hardware. */
  rearPartId: string;
  /** Laminated layers pierced by `round_holes_twin` (rear layer last). */
  coaxialPartIds: string[];
}

const FLAT_DUAL_MOUNT_PRESETS: readonly PerpetualCalendarPresetId[] = [
  'arch_rainbow_rings',
  'desk_serpentine_slider',
  'modern_cord_slider',
];

const THREE_LAYER_PRESETS: readonly PerpetualCalendarPresetId[] = [
  'desk_serpentine_slider',
  'wall_serpentine_pills',
];

const REAR_PART_BY_PRESET: Record<PerpetualCalendarPresetId, string> = {
  arch_rainbow_rings: 'pc-board',
  desk_serpentine_slider: 'pc-back',
  wall_serpentine_pills: 'pc-back',
  honeycomb_wedge: 'pc-board',
  modern_cord_slider: 'pc-board',
  arch_cross_stand: 'pc-board',
  executive_rail_slider: 'pc-plaque',
};

/**
 * Resolve the physical mounting contract.
 *
 * `auto` follows the product family: the wall serpentine board is wall-only
 * (with optional removable feet); the three flat-backed upright boards are
 * `desk_and_wall`; the angled wedge / cross-stand / executive presets are
 * `desk` unless the user explicitly asks for wall hardware.
 */
export function resolveCalendarMounting(
  options: PerpetualCalendarOptions = {}
): CalendarMounting {
  const preset = options.preset ?? 'arch_rainbow_rings';
  const requested = options.mountMode ?? 'auto';
  const mountMode: Exclude<CalendarMountMode, 'auto'> =
    requested !== 'auto'
      ? requested
      : preset === 'wall_serpentine_pills'
        ? 'wall'
        : FLAT_DUAL_MOUNT_PRESETS.includes(preset)
          ? 'desk_and_wall'
          : 'desk';
  const wallEnabled = mountMode === 'wall' || mountMode === 'desk_and_wall';
  const requestedHanger = options.wallHangerStyle ?? 'keyhole_twin';
  let wallHangerStyle: CalendarWallHangerStyle = wallEnabled ? requestedHanger : 'none';
  if (wallEnabled) {
    // A through-hole hanger needs 8 mm of land above it plus 5 mm of clear
    // height below. Only the two flat serpentine backers have that at the top
    // (the arch apex is curved, the wedge / cross / cord / rail boards carry
    // the weekday row or rail within ~15 mm of the edge). Every other preset
    // falls back to the integrated top ear, which sits outside the board and
    // keeps the front face clean.
    const topHoleSafe = preset === 'desk_serpentine_slider' || preset === 'wall_serpentine_pills';
    if (!topHoleSafe && wallHangerStyle !== 'none' && wallHangerStyle !== 'top_tab_hole') {
      wallHangerStyle = 'top_tab_hole';
    }
  }
  const rearPartId = REAR_PART_BY_PRESET[preset] ?? 'pc-board';
  const coaxialPartIds =
    wallHangerStyle === 'round_holes_twin' && THREE_LAYER_PRESETS.includes(preset)
      ? ['pc-front', 'pc-spacer', 'pc-back']
      : [rearPartId];
  return {
    preset,
    mountMode,
    wallEnabled,
    deskEnabled: mountMode === 'desk' || mountMode === 'desk_and_wall',
    wallHangerStyle,
    rearPartId,
    coaxialPartIds,
  };
}

/** A 14 mm keyhole: Ø8.5 entry circle → 4.5 × 7 shaft (1.5 mm overlap). */
function keyholePts(cx: number, cy: number): Point2D[] {
  const bottom = cy - KEYHOLE_TOTAL_H_MM / 2;
  const entry = circlePts(cx, bottom + KEYHOLE_ENTRY_D_MM / 2, KEYHOLE_ENTRY_D_MM / 2, 28);
  const shaftBottom = bottom + (KEYHOLE_TOTAL_H_MM - KEYHOLE_SLOT_H_MM);
  const shaft = roundedRectPoints(
    cx - KEYHOLE_SLOT_W_MM / 2,
    shaftBottom,
    KEYHOLE_SLOT_W_MM,
    KEYHOLE_SLOT_H_MM,
    KEYHOLE_SLOT_W_MM / 2,
    10
  );
  return unionRects([entry, shaft]);
}

interface HangerTarget {
  /** Rear layer (board / backer / plaque). */
  part: Part2D;
  /** Front→rear layers for coaxial round holes (optional). */
  coaxial?: Part2D[];
  x0: number;
  x1: number;
  topY: number;
  /** Optional safe vertical centre for the twin Ø5 hanging holes. */
  roundHoleY?: number;
}

/** Cut the resolved wall-hanging hardware into the rear board. */
function applyWallHangers(session: Session, options: PerpetualCalendarOptions, target: HangerTarget): void {
  const mounting = resolveCalendarMounting(options);
  if (!mounting.wallEnabled || mounting.wallHangerStyle === 'none') return;
  const { part, x0, x1, topY } = target;
  const width = Math.max(1, x1 - x0);
  const inset = Math.max(14, Math.min(28, width * 0.09));
  const corners = [x0 + inset, x1 - inset];

  if (mounting.wallHangerStyle === 'keyhole_twin' || mounting.wallHangerStyle === 'keyhole_center') {
    const centres =
      mounting.wallHangerStyle === 'keyhole_twin' ? corners : [(x0 + x1) / 2];
    const cy = topY - CALENDAR_HANGER_EDGE_MARGIN_MM - KEYHOLE_TOTAL_H_MM / 2;
    const spacer = target.coaxial?.find((layer) => layer.id === 'pc-spacer');
    centres.forEach((cx, index) => {
      const suffix = centres.length === 1 ? 'center' : index === 0 ? 'l' : 'r';
      session.hole(
        part,
        centres.length === 1 ? 'pc-hanger-keyhole-center' : `pc-hanger-keyhole-${suffix}`,
        keyholePts(cx, cy)
      );
      // The screw head passes through the rear keyhole into the hollow between
      // the laminate; a hidden spacer relief (never the visible faceplate) lets
      // the head travel the full keyhole height without bottoming out.
      if (spacer) {
        session.hole(
          spacer,
          `pc-spacer-hanger-relief-${suffix}`,
          roundedRectPoints(
            cx - KEYHOLE_ENTRY_D_MM / 2,
            cy - KEYHOLE_TOTAL_H_MM / 2,
            KEYHOLE_ENTRY_D_MM,
            KEYHOLE_TOTAL_H_MM,
            KEYHOLE_ENTRY_D_MM / 2,
            16
          )
        );
      }
    });
    return;
  }

  if (mounting.wallHangerStyle === 'round_holes_twin') {
    const cy = target.roundHoleY ?? topY - CALENDAR_HANGER_EDGE_MARGIN_MM - WALL_ROUND_HOLE_D_MM / 2;
    const layers = target.coaxial && target.coaxial.length > 0 ? target.coaxial : [part];
    layers.forEach((layer) => {
      corners.forEach((cx, index) => {
        session.hole(
          layer,
          `${layer.id === part.id ? 'pc' : layer.id}-hanger-round-${index === 0 ? 'l' : 'r'}`,
          circlePts(cx, cy, WALL_ROUND_HOLE_D_MM / 2, 24)
        );
      });
    });
    return;
  }

  // Integrated rounded hanging ear above the top edge + Ø5.5 through hole.
  const cx = (x0 + x1) / 2;
  const earW = WALL_TAB_HOLE_D_MM + 2 * CALENDAR_HANGER_EDGE_MARGIN_MM + 3;
  const earRise = WALL_TAB_HOLE_D_MM + 2 * CALENDAR_HANGER_EDGE_MARGIN_MM + 8.5;
  session.addTabPoly(part, roundedRectPoints(cx - earW / 2, topY - 2, earW, earRise + 2, 6, 14));
  session.hole(
    part,
    'pc-hanger-tab',
    circlePts(cx, topY + earRise - CALENDAR_HANGER_EDGE_MARGIN_MM - WALL_TAB_HOLE_D_MM / 2, WALL_TAB_HOLE_D_MM / 2, 24)
  );
}

/* Label auto-fit: keep the vector bbox ≥ 1.9 mm inside every token bbox. */
const TOKEN_LABEL_PAD_MM = 1.9;

function tokenLabelBox(size: number): { w: number; h: number } {
  const safe = Math.max(6, size);
  return {
    w: Math.max(6, Math.min(safe * 0.78, safe - 2 * TOKEN_LABEL_PAD_MM)),
    h: Math.max(6, Math.min(safe * 0.62, safe - 2 * TOKEN_LABEL_PAD_MM)),
  };
}

/* ══════════════════════════════════════════════════════════════════════════ */
/*  PRESET 1 — arch_rainbow_rings  «تقويم قوسي بحلقات دائرية»                  */
/* ══════════════════════════════════════════════════════════════════════════ */

function buildArchRainbowRings(ctx: PresetContext): PresetResult {
  const { options, t, W, H, baseD, labels } = ctx;
  const s = ctx.session;
  const archR = W / 2;
  const bodyH = H - archR;

  const discMonth = clamp(Math.min(21, Math.max(18, W * 0.09)), 15, 23);
  const discDay = clamp(Math.min(21, Math.max(18, W * 0.083)), 14, 22);
  const discWeekday = discDay;

  const monthArcR = archR - discMonth / 2 - 7;
  const monthCentres: Point2D[] = [];
  for (let i = 0; i < 12; i++) {
    const a = (180 - (i * 180) / 11) * DEG;
    monthCentres.push([W / 2 + monthArcR * Math.cos(a), bodyH + monthArcR * Math.sin(a)]);
  }

  const colPitch = discDay + 9;
  const rowPitch = discDay + 7;
  const dayCentres: Point2D[] = [];
  const dayRows: number[] = [];
  for (let r = 0; r < 5; r++) {
    const count = r === 4 ? 3 : 7;
    for (let c = 0; c < count; c++) {
      const x = W / 2 + (c - (count - 1) / 2) * colPitch;
      const y = bodyH - 34 - (4 - r) * rowPitch + (r === 4 ? -rowPitch * 0.35 : 0);
      dayCentres.push([x, y]);
      dayRows.push(r);
    }
  }
  const weekdayCentres: Point2D[] = [];
  for (let c = 0; c < 7; c++) {
    weekdayCentres.push([W / 2 + (c - 3) * colPitch, 17]);
  }

  const boardRotation: [number, number, number] = [0, 0, 0];
  // `world` below is where the local anchor lands, not the bounds centre.
  const boardWorld: [number, number, number] = [0, 2 * t, 0];
  const tokenZ = t / 2 + t / 2;
  const ringZ = t / 2 + t + 1.0;

  const toWorld = (local: Point2D, z: number): [number, number, number] => [
    local[0] - W / 2,
    local[1] + 2 * t,
    z,
  ];

  const ringTokenWorld = (centres: Point2D[]): [number, number, number][] =>
    centres.map((c) => toWorld(c, ringZ));

  const layout: PerpetualCalendarLayout = {
    preset: 'arch_rainbow_rings',
    thickness: t,
    width: W,
    height: H,
    baseDepth: baseD,
    tiltAngleDeg: 0,
    labels,
    tokens: [
      ...monthCentres.map((c, i) => ({
        id: `pc-month-${i + 1}`,
        kind: 'month' as const,
        index: i,
        cx: c[0],
        cy: c[1],
        size: discMonth,
        label: labels.monthsShort[i],
      })),
      ...dayCentres.map((c, i) => ({
        id: `pc-day-${i + 1}`,
        kind: 'day' as const,
        index: i,
        cx: c[0],
        cy: c[1],
        size: discDay,
        label: labels.days[i],
      })),
      ...weekdayCentres.map((c, i) => ({
        id: `pc-weekday-${i}`,
        kind: 'weekday' as const,
        index: i,
        cx: c[0],
        cy: c[1],
        size: discWeekday,
        label: labels.weekdaysShort[i],
      })),
    ],
    rings: [
      {
        id: 'pc-ring-month',
        slot: 'month',
        tokenD: discMonth,
        innerD: discMonth + 2 * ctx.ringClearance,
        outerD: discMonth + 2 * ctx.ringClearance + 2 * ctx.ringRim,
        rim: ctx.ringRim,
        radialClearance: ctx.ringClearance,
        tokenIds: monthCentres.map((_, i) => `pc-month-${i + 1}`),
        tokenWorld: ringTokenWorld(monthCentres),
      },
      {
        id: 'pc-ring-day',
        slot: 'day',
        tokenD: discDay,
        innerD: discDay + 2 * ctx.ringClearance,
        outerD: discDay + 2 * ctx.ringClearance + 2 * ctx.ringRim,
        rim: ctx.ringRim,
        radialClearance: ctx.ringClearance,
        tokenIds: dayCentres.map((_, i) => `pc-day-${i + 1}`),
        tokenWorld: ringTokenWorld(dayCentres),
      },
      {
        id: 'pc-ring-weekday',
        slot: 'weekday',
        tokenD: discWeekday,
        innerD: discWeekday + 2 * ctx.ringClearance,
        outerD: discWeekday + 2 * ctx.ringClearance + 2 * ctx.ringRim,
        rim: ctx.ringRim,
        radialClearance: ctx.ringClearance,
        tokenIds: weekdayCentres.map((_, i) => `pc-weekday-${i}`),
        tokenWorld: ringTokenWorld(weekdayCentres),
      },
    ],
    sliders: [],
    movers: [],
    plugs: [],
    tracks: [],
    guides: options.includeGlueGuides === false
      ? []
      : [
          ...monthCentres.map((c) => ({ cx: c[0], cy: c[1], r: discMonth / 2 + 2.2, shape: 'circle' as const })),
          ...dayCentres.map((c) => ({ cx: c[0], cy: c[1], r: discDay / 2 + 2.2, shape: 'circle' as const })),
          ...weekdayCentres.map((c) => ({ cx: c[0], cy: c[1], r: discWeekday / 2 + 2.2, shape: 'circle' as const })),
        ],
    boardTransform: { position: [0, t + H / 2, 0], rotation: boardRotation },
    originShift: [0, 0, 0],
    canonicalIndex: { month: 0, day: 0, weekday: 0 },
  };

  if (!ctx.geometry) return { layout, parts: [] };

  /* ── Main board (arch outline + bottom tabs + glue guides) ─────────────── */
  const outline: Point2D[] = [
    [0, 0],
    [W, 0],
    [W, bodyH],
    ...arcPoints(W / 2, bodyH, archR, 0, 180, 48).slice(1),
  ];
  const board = boardPart('pc-board', 'Arch calendar board', 'لوح التقويم القوسي', t, cleanPolygon(outline), []);
  s.add(board);
  s.place(board, [W / 2, 0], boardWorld, boardRotation, [0, 0, 1]);

  const tabCentresX = tabCentres(W, s.config, Math.min(20, W * 0.1));
  const tabW = s.config.tabWidth;
  for (const cx of tabCentresX) {
    s.addTabPoly(board, [
      [cx - tabW / 2, -2 * t],
      [cx + tabW / 2, -2 * t],
      [cx + tabW / 2, 1],
      [cx - tabW / 2, 1],
    ]);
  }

  /* ── Wall-hanging hardware (desk_and_wall for the flat arch) ───────────── */
  applyWallHangers(s, options, { part: board, x0: 0, x1: W, topY: H });

  /* ── Glue-alignment guides (engrave, front face) ───────────────────────── */
  for (const guide of layout.guides) {
    s.engrave(board, `pc-guide-${guide.cx.toFixed(2)}-${guide.cy.toFixed(2)}`, circlePts(guide.cx, guide.cy, guide.r, 36));
  }

  /* ── Quote + raised heart (acrylic overlay) ───────────────────────────── */
  const quoteText = (options.quote ?? '').trim() || (labels.locale === 'en' ? 'HOME IS where THE HEART is' : 'البيت حيث القلب');
  const quoteCx = W / 2;
  const quoteCy = bodyH + 43;
  s.text(board, 'pc-quote', quoteText, quoteCx, quoteCy, Math.min(W * 0.56, 132), 12, 11);

  /* ── Raised tokens (MDF) with engraved labels ──────────────────────────── */
  const tokenParts: { spec: CalendarTokenSpec; part: Part2D }[] = [];
  for (const spec of layout.tokens) {
    const part = makePart(
      spec.id,
      `Calendar token ${spec.label}`,
      `قرص ${spec.label}`,
      t,
      [circlePts(0, 0, spec.size / 2, 40)],
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    const textSize = spec.kind === 'day' ? spec.size * 0.52 : spec.size * 0.34;
    const labelBox = tokenLabelBox(spec.size);
    s.text(part, `${spec.id}-label`, spec.label, 0, 0, labelBox.w, labelBox.h, textSize);
    s.place(part, [0, 0], toWorld([spec.cx, spec.cy], tokenZ), [0, 0, 0], [0, 0, 1]);
    s.add(part);
    tokenParts.push({ spec, part });
  }

  /* ── Movable acrylic rings (canonical: first token) ───────────────────── */
  for (const ring of layout.rings) {
    const innerR = ring.innerD / 2;
    const outerR = ring.outerD / 2;
    const part = makePart(
      ring.id,
      `Movable ${ring.slot} ring`,
      `حلقة ${ring.slot} المنزلقة`,
      Math.max(1.5, Math.min(2.4, t * 0.8)),
      [circlePts(0, 0, outerR, 48)],
      [hole(`${ring.id}-inner`, circlePts(0, 0, innerR, 48))],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    part.material = 'acrylic';
    const anchorToken = ring.tokenWorld[0];
    s.place(part, [0, 0], anchorToken, [0, 0, 0], [0, 0, 1]);
    s.add(part);
  }

  /* ── Raised acrylic quote emblem (heart / leaf / bee / custom SVG) ────── */
  const emblemShape = options.headerShape ?? 'heart';
  const emblemArt = emblemShape === 'custom_svg'
    ? normaliseContours(options.customHeaderSvg ?? [], { uprightY: true, centre: true })
    : [emblemShape === 'leaf' ? leafPts(0, 0, 15) : emblemShape === 'bee' ? beePts(0, 0, 14) : heartPts(0, 0, 17)];
  if (emblemArt.length > 0) {
    const emblem = makePart(
      'pc-heart',
      'Raised quote emblem',
      'شعار العبارة البارز',
      2.2,
      safeUnion(emblemArt),
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    emblem.material = 'acrylic';
    s.place(emblem, [0, 0], toWorld([W / 2, quoteCy - 27], t / 2 + 1.1), [0, 0, 0], [0, 0, 1]);
    s.add(emblem);
  }

  /* ── Two-layer laminated slotted desk base (MDF) ───────────────────────── */
  const slotsByLayer = tabCentresX.map((cx) => ({ cx, localX: cx - W / 2 }));
  const buildBasePlate = (id: string, name: string, nameAr: string, yCenter: number, layerIndex: number) => {
    const plate = makePart(
      id,
      name,
      nameAr,
      t,
      [roundedRectPoints(-W / 2, -baseD / 2, W, baseD, 6, 10)],
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    for (const slot of slotsByLayer) {
      s.hole(plate, `${id}-slot-${layerIndex}-${slot.cx.toFixed(2)}`, [
        [slot.localX - tabW / 2, -t / 2],
        [slot.localX + tabW / 2, -t / 2],
        [slot.localX + tabW / 2, t / 2],
        [slot.localX - tabW / 2, t / 2],
      ]);
    }
    s.place(plate, [0, 0], [0, yCenter, 0], [-Math.PI / 2, 0, 0], [0, 1, 0]);
    s.add(plate);
    return plate;
  };
  const baseBottom = buildBasePlate('pc-base-bottom', 'Desk base — bottom layer', 'قاعدة المكتب — الطبقة السفلية', t / 2, 0);
  const baseTop = buildBasePlate('pc-base-top', 'Desk base — top layer', 'قاعدة المكتب — الطبقة العلوية', t * 1.5, 1);

  /* ── SmartJoineryEngine world-space tab ↔ mortise records ──────────────── */
  const shift = s.recenter();
  layout.originShift = shift;
  for (const cx of tabCentresX) {
    const worldX = cx - W / 2;
    for (const [layerIndex, female, layerY] of [
      [0, baseBottom, t * 0.5],
      [1, baseTop, t * 1.5],
    ] as [number, Part2D, number][]) {
      const worldPoint: [number, number, number] = [
        worldX + shift[0],
        layerY + shift[1],
        shift[2],
      ];
      try {
        const pair: TabMortisePair = buildWorldMatingPair({
          id: `pc-j-board-base-${layerIndex}-${worldX.toFixed(2)}`,
          type: 'finger',
          malePart: board,
          femalePart: female,
          config: s.config,
          worldMatingPoint: worldPoint,
          nominalWidth: tabW,
          maleDepth: 2 * t,
          femaleDepth: t,
          maleAxis: 'x',
          femaleAxis: 'x',
        });
        s.jointRecords.push(pair.record);
      } catch {
        /* unreachable for a valid board/base pair */
      }
    }
  }

  attachJointRecords(s.parts, s.jointRecords);
  return { layout, parts: s.parts };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Shared movable-marker silhouettes                                         */
/* ────────────────────────────────────────────────────────────────────────── */

function ellipsePts(cx: number, cy: number, rx: number, ry: number, segments = 36): Point2D[] {
  const pts: Point2D[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (TAU * i) / segments;
    pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return pts;
}

function heartPts(cx: number, cy: number, size: number): Point2D[] {
  const pts: Point2D[] = [];
  const k = size / 34;
  for (let i = 0; i < 72; i++) {
    const t = (TAU * i) / 72;
    const x = 16 * Math.sin(t) ** 3;
    const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
    pts.push([cx + x * k, cy + y * k]);
  }
  return pts;
}

function starPts(cx: number, cy: number, rOuter: number, points = 5, innerRatio = 0.46, rotDeg = 90): Point2D[] {
  const pts: Point2D[] = [];
  for (let i = 0; i < points * 2; i++) {
    const a = ((rotDeg + (i * 180) / points) * DEG) % TAU;
    const r = i % 2 === 0 ? rOuter : rOuter * innerRatio;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

function tagPts(x: number, y: number, w: number, h: number): Point2D[] {
  return [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ];
}

/** Union that never throws: a disjoint artwork keeps its separate loops. */
function safeUnion(polys: Point2D[][]): Point2D[][] {
  const usable = polys.filter((poly) => poly.length >= 3);
  if (usable.length === 0) return [];
  if (usable.length === 1) return [cleanPolygon(usable[0])];
  try {
    return [unionRects(usable)];
  } catch {
    return usable.map((poly) => cleanPolygon(poly));
  }
}

/** Closed silhouette loops for a sliding marker `charm` (centred on 0,0). */
function charmPolygons(shape: CalendarSliderShape, size: number, custom?: Point2D[][]): Point2D[][] {
  const r = size / 2;
  switch (shape) {
    case 'duck': {
      const body = ellipsePts(0, -size * 0.1, size * 0.44, size * 0.3, 40);
      const head = circlePts(size * 0.22, size * 0.24, size * 0.18, 32);
      const beak = tagPts(size * 0.3, size * 0.2, size * 0.18, size * 0.09);
      const tail = ellipsePts(-size * 0.38, -size * 0.05, size * 0.14, size * 0.1, 24);
      return safeUnion([body, head, beak, tail]);
    }
    case 'panda': {
      const head = circlePts(0, -size * 0.02, size * 0.34, 32);
      const earL = circlePts(-size * 0.26, size * 0.26, size * 0.13, 20);
      const earR = circlePts(size * 0.26, size * 0.26, size * 0.13, 20);
      return safeUnion([head, earL, earR]);
    }
    case 'heart':
      return [heartPts(0, 0, size)];
    case 'star':
      return [starPts(0, 0, r)];
    case 'custom_svg': {
      const contours = normaliseContours(custom ?? [], { uprightY: true, centre: true });
      if (contours.length === 0) return [starPts(0, 0, r)];
      const b = contourBounds(contours);
      const scale = Math.min((size * 1.1) / Math.max(b.width, 1e-3), (size * 1.1) / Math.max(b.height, 1e-3));
      return contours.map((c) => cleanPolygon(c.map(([x, y]) => [x * scale, y * scale] as Point2D)));
    }
    case 'circle':
    default:
      return [circlePts(0, 0, r, 40)];
  }
}

/* ══════════════════════════════════════════════════════════════════════════ */
/*  PRESET 2 — desk_serpentine_slider  «تقويم المسارات المتعرجة — مكتبي»        */
/* ══════════════════════════════════════════════════════════════════════════ */

interface SerpentineRowSpec {
  y: number;
  count: number;
  ltr: boolean;
}

interface SerpentinePlan {
  rows: SerpentineRowSpec[];
  tokens: { x: number; y: number; row: number; index: number }[];
  turns: { x: number; yTop: number; yBottom: number }[];
  rowSpacing: number;
}

function planSerpentine(rows: { y: number; count: number }[], x0: number, x1: number): SerpentinePlan {
  const plan: SerpentinePlan = { rows: [], tokens: [], turns: [], rowSpacing: 0 };
  rows.forEach((row, r) => {
    const ltr = r % 2 === 0;
    plan.rows.push({ y: row.y, count: row.count, ltr });
    for (let i = 0; i < row.count; i++) {
      const t = row.count === 1 ? 0.5 : i / (row.count - 1);
      const x = ltr ? x0 + (x1 - x0) * t : x1 - (x1 - x0) * t;
      plan.tokens.push({ x, y: row.y, row: r, index: plan.tokens.length });
    }
  });
  for (let r = 0; r + 1 < rows.length; r++) {
    const dy = Math.abs(rows[r].y - rows[r + 1].y);
    plan.rowSpacing = Math.max(plan.rowSpacing, dy);
    // The U-turn sits on the edge where row r ENDS.
    const x = plan.rows[r].ltr ? x1 : x0;
    plan.turns.push({ x, yTop: Math.max(rows[r].y, rows[r + 1].y), yBottom: Math.min(rows[r].y, rows[r + 1].y) });
  }
  return plan;
}

function capsulePts(xa: number, xb: number, y: number, w: number): Point2D[] {
  const left = Math.min(xa, xb);
  const right = Math.max(xa, xb);
  return roundedRectPoints(left - w / 2, y - w / 2, right - left + w, w, w / 2, 12);
}

function turnPts(turn: { x: number; yTop: number; yBottom: number }, w: number): Point2D[] {
  return roundedRectPoints(
    turn.x - w / 2,
    turn.yBottom - w / 2,
    w,
    turn.yTop - turn.yBottom + w,
    w / 2,
    12
  );
}

function serpentineSlotPolygon(plan: SerpentinePlan, x0: number, x1: number, w: number): Point2D[] {
  const pieces: Point2D[][] = plan.rows.map((row) => capsulePts(x0, x1, row.y, w));
  for (const turn of plan.turns) pieces.push(turnPts(turn, w));
  return unionRects(pieces);
}

function buildDeskSerpentineSlider(ctx: PresetContext): PresetResult {
  const { options, t, W, H, baseD, labels } = ctx;
  const s = ctx.session;
  const trackW = ctx.trackW;
  const x0 = W * 0.082;
  const x1 = W * 0.918;

  /* ── Track rows (local board coordinates, y up) ───────────────────────── */
  const weekdayY = H * 0.91;
  const monthRows = [
    { y: H * 0.765, count: 6 },
    { y: H * 0.765 - (trackW + 12), count: 6 },
  ];
  const dayRows = Array.from({ length: 5 }, (_, r) => ({
    y: H * 0.55 - r * (trackW + 12),
    count: r === 4 ? 7 : 6,
  }));

  const weekdayPlan: SerpentinePlan = {
    rows: [{ y: weekdayY, count: 7, ltr: true }],
    tokens: Array.from({ length: 7 }, (_, i) => ({
      x: x0 + ((x1 - x0) * i) / 6,
      y: weekdayY,
      row: 0,
      index: i,
    })),
    turns: [],
    rowSpacing: 0,
  };
  const monthPlan = planSerpentine(monthRows, x0, x1);
  const dayPlan = planSerpentine(dayRows, x0, x1);

  const rowSpacing = Math.max(monthPlan.rowSpacing, dayPlan.rowSpacing);
  const bridgeMm = rowSpacing - trackW;

  const boardRotation: [number, number, number] = [0, 0, 0];
  const boardWorld: [number, number, number] = [0, t + H / 2, 0];
  const toWorld = (x: number, y: number, z: number): [number, number, number] => [x - W / 2, y + 2 * t, z];

  const sliderTokenWorld = (tokens: { x: number; y: number }[]): [number, number, number][] =>
    tokens.map((token) => toWorld(token.x, token.y, 0));

  const flangeD = trackW + 4.5;
  const neckD = trackW - 2 * ctx.trackClearance;
  const charmSize = trackW + 10;

  const layout: PerpetualCalendarLayout = {
    preset: 'desk_serpentine_slider',
    thickness: t,
    width: W,
    height: H,
    baseDepth: baseD,
    tiltAngleDeg: 0,
    labels,
    tokens: [
      ...weekdayPlan.tokens.map((token, i) => ({
        id: `pc-weekday-${i}`,
        kind: 'weekday' as const,
        index: i,
        cx: token.x,
        cy: token.y,
        size: trackW,
        label: labels.weekdaysShort[i],
      })),
      ...monthPlan.tokens.map((token, i) => ({
        id: `pc-month-${i + 1}`,
        kind: 'month' as const,
        index: i,
        cx: token.x,
        cy: token.y,
        size: trackW,
        label: labels.monthsShort[i],
      })),
      ...dayPlan.tokens.map((token, i) => ({
        id: `pc-day-${i + 1}`,
        kind: 'day' as const,
        index: i,
        cx: token.x,
        cy: token.y,
        size: trackW,
        label: labels.days[i],
      })),
    ],
    rings: [],
    sliders: [
      {
        id: 'pc-slider-weekday',
        slot: 'weekday',
        trackW,
        neckD,
        rearFlangeD: flangeD,
        perSideClearance: ctx.trackClearance,
        partIds: ['pc-slider-weekday-flange', 'pc-slider-weekday-neck', 'pc-slider-weekday-front'],
        tokenIds: weekdayPlan.tokens.map((_, i) => `pc-weekday-${i}`),
        tokenWorld: sliderTokenWorld(weekdayPlan.tokens),
        tokenRows: weekdayPlan.tokens.map((token) => token.row),
      },
      {
        id: 'pc-slider-month',
        slot: 'month',
        trackW,
        neckD,
        rearFlangeD: flangeD,
        perSideClearance: ctx.trackClearance,
        partIds: ['pc-slider-month-flange', 'pc-slider-month-neck', 'pc-slider-month-front'],
        tokenIds: monthPlan.tokens.map((_, i) => `pc-month-${i + 1}`),
        tokenWorld: sliderTokenWorld(monthPlan.tokens),
        tokenRows: monthPlan.tokens.map((token) => token.row),
      },
      {
        id: 'pc-slider-day',
        slot: 'day',
        trackW,
        neckD,
        rearFlangeD: flangeD,
        perSideClearance: ctx.trackClearance,
        partIds: ['pc-slider-day-flange', 'pc-slider-day-neck', 'pc-slider-day-front'],
        tokenIds: dayPlan.tokens.map((_, i) => `pc-day-${i + 1}`),
        tokenWorld: sliderTokenWorld(dayPlan.tokens),
        tokenRows: dayPlan.tokens.map((token) => token.row),
      },
    ],
    movers: [],
    plugs: [],
    tracks: [
      { id: 'pc-track-weekday', width: trackW, rowCount: 1, rowY: [weekdayY], rowSpacing: 0, bridgeMm: 0, x0, x1 },
      {
        id: 'pc-track-month',
        width: trackW,
        rowCount: 2,
        rowY: monthRows.map((r) => r.y),
        rowSpacing: monthPlan.rowSpacing,
        bridgeMm: monthPlan.rowSpacing - trackW,
        x0,
        x1,
      },
      {
        id: 'pc-track-day',
        width: trackW,
        rowCount: 5,
        rowY: dayRows.map((r) => r.y),
        rowSpacing: dayPlan.rowSpacing,
        bridgeMm: dayPlan.rowSpacing - trackW,
        x0,
        x1,
      },
    ],
    guides: options.includeGlueGuides === false
      ? []
      : [...weekdayPlan.tokens, ...monthPlan.tokens, ...dayPlan.tokens].map((token) => ({
          cx: token.x,
          cy: token.y,
          r: trackW / 2,
          shape: 'circle' as const,
        })),
    boardTransform: { position: [0, t + H / 2, -1.5 * t], rotation: boardRotation },
    originShift: [0, 0, 0],
    canonicalIndex: { month: 0, day: 0, weekday: 0 },
  };

  if (!ctx.geometry) return { layout, parts: [] };

  /* ── Sandwich: back / spacer / front (all 220 × 270) ──────────────────── */
  const plateOutline = roundedRectPoints(0, 0, W, H, Math.min(10, W * 0.045), 12);

  const backPlate = boardPart('pc-back', 'Calendar back plate', 'لوح التقويم الخلفي', t, plateOutline, []);
  backPlate.meta = { source: 'perpetual-calendar', surfaceTone: 'walnut' };
  s.add(backPlate);

  const spacerPlate = boardPart('pc-spacer', 'Track channel spacer', 'طبقة قنوات المسار', t, plateOutline, []);
  s.add(spacerPlate);

  const frontPlate = boardPart('pc-front', 'Track faceplate', 'واجهة المسارات', t, plateOutline, []);
  s.add(frontPlate);

  /* ── Wall-hanging hardware (rear backer; coaxial through the laminate) ─── */
  applyWallHangers(s, options, {
    part: backPlate,
    coaxial: [frontPlate, spacerPlate, backPlate],
    x0: 0,
    x1: W,
    topY: H,
    // Twin Ø5 holes sit in the solid bridge between the weekday and month
    // channels, giving >= 5 mm clearance to both channels and the charms.
    roundHoleY: (weekdayY + monthRows[0].y) / 2,
  });

  /* ── Front tracks (cut) + spacer channels (wider) ─────────────────────── */
  const slotW = trackW;
  const channelW = trackW + 6;
  const trackPolys: [string, Point2D[], number][] = [
    ['weekday', serpentineSlotPolygon(weekdayPlan, x0, x1, slotW), trackW],
    ['month', serpentineSlotPolygon(monthPlan, x0, x1, slotW), trackW],
    ['day', serpentineSlotPolygon(dayPlan, x0, x1, slotW), trackW],
  ];
  for (const [id2, poly] of trackPolys) {
    s.hole(frontPlate, `pc-front-track-${id2}`, poly);
  }
  const channelPolys: [string, Point2D[]][] = [
    ['weekday', serpentineSlotPolygon(weekdayPlan, x0, x1, channelW)],
    ['month', serpentineSlotPolygon(monthPlan, x0, x1, channelW)],
    ['day', serpentineSlotPolygon(dayPlan, x0, x1, channelW)],
  ];
  for (const [id2, poly] of channelPolys) {
    s.hole(spacerPlate, `pc-spacer-channel-${id2}`, poly);
  }

  /* ── Engraved labels + glue guides on the faceplate ───────────────────── */
  for (const plan of [weekdayPlan, monthPlan, dayPlan]) {
    for (const token of plan.tokens) {
      const isWeekday = plan === weekdayPlan;
      const index = plan.tokens.indexOf(token);
      const label = isWeekday
        ? labels.weekdaysShort[index]
        : plan === monthPlan
          ? labels.monthsShort[index]
          : labels.days[index];
      s.text(frontPlate, `pc-front-label-${plan === weekdayPlan ? 'w' : plan === monthPlan ? 'm' : 'd'}-${index}`, label, token.x, token.y - trackW / 2 - 6.4, trackW + 8, 6.2, 6.4);
    }
  }
  for (const guide of layout.guides) {
    s.engrave(frontPlate, `pc-guide-${guide.cx.toFixed(2)}-${guide.cy.toFixed(2)}`, circlePts(guide.cx, guide.cy, guide.r + 2.0, 30));
  }

  /* ── Base tabs on the back plate ──────────────────────────────────────── */
  const tabCentresX = tabCentres(W, s.config, Math.min(24, W * 0.11));
  const tabW = s.config.tabWidth;
  for (const cx of tabCentresX) {
    s.addTabPoly(backPlate, tagPts(cx - tabW / 2, -2 * t, tabW, 2 * t + 1));
  }

  s.place(backPlate, [W / 2, 0], [0, 2 * t, -1.5 * t], [0, 0, 0], [0, 0, -1]);
  s.place(spacerPlate, [W / 2, 0], [0, 2 * t, -0.5 * t], [0, 0, 0], [0, 0, -1]);
  s.place(frontPlate, [W / 2, 0], [0, 2 * t, 0.5 * t], [0, 0, 0], [0, 0, 1]);

  /* ── Captive 3-piece markers (canonical = first token of each track) ───── */
  const charmT = 2.4;
  const buildSlider = (slider: (typeof layout.sliders)[number], ownPlan: SerpentinePlan) => {
    const anchor = ownPlan.tokens[0];
    const flange = makePart(
      `${slider.id}-flange`,
      'Slider rear flange (captive)',
      'قرص تثبيت خلفي للمنزلق',
      t,
      [circlePts(0, 0, flangeD / 2, 36)],
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    const neck = makePart(
      `${slider.id}-neck`,
      'Slider neck pin',
      'دبوس رقبة المنزلق',
      t,
      [circlePts(0, 0, neckD / 2, 32)],
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    const charm = makePart(
      `${slider.id}-front`,
      'Slider front charm',
      'واجهة المنزلق الزخرفية',
      charmT,
      charmPolygons(options.sliderShape ?? 'star', charmSize, options.customSliderSvg),
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    charm.material = 'acrylic';
    s.place(flange, [0, 0], toWorld(anchor.x, anchor.y, -0.5 * t), [0, 0, 0], [0, 0, -1]);
    s.place(neck, [0, 0], toWorld(anchor.x, anchor.y, 0.5 * t), [0, 0, 0], [0, 0, 1]);
    s.place(charm, [0, 0], toWorld(anchor.x, anchor.y, t + charmT / 2), [0, 0, 0], [0, 0, 1]);
    s.add(flange);
    s.add(neck);
    s.add(charm);
  };
  buildSlider(layout.sliders[0], weekdayPlan);
  buildSlider(layout.sliders[1], monthPlan);
  buildSlider(layout.sliders[2], dayPlan);

  /* ── Two-layer desk base with mortises for the back plate ─────────────── */
  const buildBasePlate = (id: string, name: string, nameAr: string, yCenter: number, layerIndex: number) => {
    const plate = makePart(
      id,
      name,
      nameAr,
      t,
      [roundedRectPoints(-W / 2, -baseD / 2, W, baseD, 6, 10)],
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    for (const cx of tabCentresX) {
      const lx = cx - W / 2;
      const ly = 1.5 * t;
      s.hole(plate, `${id}-slot-${layerIndex}-${cx.toFixed(2)}`, [
        [lx - tabW / 2, ly - t / 2],
        [lx + tabW / 2, ly - t / 2],
        [lx + tabW / 2, ly + t / 2],
        [lx - tabW / 2, ly + t / 2],
      ]);
    }
    s.place(plate, [0, 0], [0, yCenter, 0], [-Math.PI / 2, 0, 0], [-1, 0, 0]);
    s.add(plate);
    return plate;
  };
  const baseBottom = buildBasePlate('pc-base-bottom', 'Desk base — bottom layer', 'قاعدة المكتب — الطبقة السفلية', t / 2, 0);
  const baseTop = buildBasePlate('pc-base-top', 'Desk base — top layer', 'قاعدة المكتب — الطبقة العلوية', t * 1.5, 1);

  /* ── SmartJoineryEngine records: back plate ↔ both base layers ────────── */
  const shift = s.recenter();
  layout.originShift = shift;
  for (const cx of tabCentresX) {
    const worldX = cx - W / 2;
    for (const [layerIndex, female, layerY] of [
      [0, baseBottom, t * 0.5],
      [1, baseTop, t * 1.5],
    ] as [number, Part2D, number][]) {
      try {
        const pair = buildWorldMatingPair({
          id: `pc-j-back-base-${layerIndex}-${worldX.toFixed(2)}`,
          type: 'finger',
          malePart: backPlate,
          femalePart: female,
          config: s.config,
          worldMatingPoint: [
            worldX + shift[0],
            layerY + shift[1],
            -1.5 * t + shift[2],
          ],
          nominalWidth: tabW,
          maleDepth: 2 * t,
          femaleDepth: t,
          maleAxis: 'x',
          femaleAxis: 'x',
        });
        s.jointRecords.push(pair.record);
      } catch {
        /* unreachable */
      }
    }
  }

  attachJointRecords(s.parts, s.jointRecords);
  return { layout, parts: s.parts };
}

/* ══════════════════════════════════════════════════════════════════════════ */
/*  PRESET 3 — wall_serpentine_pills  «تقويم حائط بالمسارات المتعرجة والكبسولات» */
/* ══════════════════════════════════════════════════════════════════════════ */

function buildWallSerpentinePills(ctx: PresetContext): PresetResult {
  const { options, t, W, H, labels } = ctx;
  const s = ctx.session;
  const trackW = ctx.trackW;
  const mounting = resolveCalendarMounting(options);
  const feetOn =
    options.includeDeskFeet === true ||
    mounting.deskEnabled ||
    options.mountStyle === 'desk';
  const baseY = feetOn ? t : 0;

  /* ── Left weekday pill column ─────────────────────────────────────────── */
  const pillW = clamp(W * 0.17, 44, 76);
  const pillH = 18;
  const pillX = 16 + pillW / 2;
  const pillPitch = 31;
  const pillCentres: Point2D[] = [];
  for (let i = 0; i < 7; i++) {
    pillCentres.push([pillX, H - 34 - i * pillPitch]);
  }

  /* ── Right zone serpentine tracks ─────────────────────────────────────── */
  const x0 = pillX + pillW / 2 + 26;
  const x1 = W - 20;
  const monthRows = [
    { y: H - 34, count: 6 },
    { y: H - 34 - (trackW + 12), count: 6 },
  ];
  const dayRows = Array.from({ length: 5 }, (_, r) => ({
    y: H * 0.6 - r * (trackW + 12),
    count: r === 4 ? 7 : 6,
  }));

  const monthPlan = planSerpentine(monthRows, x0, x1);
  const dayPlan = planSerpentine(dayRows, x0, x1);

  const boardRotation: [number, number, number] = [0, 0, 0];
  const boardWorld: [number, number, number] = [0, baseY + H / 2, 0];
  const toWorld = (x: number, y: number, z: number): [number, number, number] => [x - W / 2, y + baseY, z];

  const flangeD = trackW + 4.5;
  const neckD = trackW - 2 * ctx.trackClearance;
  const charmSize = trackW + 10;

  const pillInnerW = pillW + 2 * ctx.ringClearance;
  const pillInnerH = pillH + 2 * ctx.ringClearance;

  const layout: PerpetualCalendarLayout = {
    preset: 'wall_serpentine_pills',
    thickness: t,
    width: W,
    height: H,
    baseDepth: ctx.baseD,
    tiltAngleDeg: 0,
    labels,
    tokens: [
      ...pillCentres.map((c, i) => ({
        id: `pc-weekday-${i}`,
        kind: 'weekday' as const,
        index: i,
        cx: c[0],
        cy: c[1],
        size: pillH,
        label: labels.weekdaysFull[i],
      })),
      ...monthPlan.tokens.map((token, i) => ({
        id: `pc-month-${i + 1}`,
        kind: 'month' as const,
        index: i,
        cx: token.x,
        cy: token.y,
        size: trackW,
        label: labels.monthsShort[i],
      })),
      ...dayPlan.tokens.map((token, i) => ({
        id: `pc-day-${i + 1}`,
        kind: 'day' as const,
        index: i,
        cx: token.x,
        cy: token.y,
        size: trackW,
        label: labels.days[i],
      })),
    ],
    rings: [
      {
        id: 'pc-ring-pill',
        slot: 'pill',
        tokenD: pillH,
        innerD: pillInnerH,
        outerD: pillInnerH + 2 * ctx.ringRim,
        rim: ctx.ringRim,
        radialClearance: ctx.ringClearance,
        tokenIds: pillCentres.map((_, i) => `pc-weekday-${i}`),
        tokenWorld: pillCentres.map((c) => toWorld(c[0], c[1], 0)),
      },
    ],
    sliders: [
      {
        id: 'pc-slider-month',
        slot: 'month',
        trackW,
        neckD,
        rearFlangeD: flangeD,
        perSideClearance: ctx.trackClearance,
        partIds: ['pc-slider-month-flange', 'pc-slider-month-neck', 'pc-slider-month-front'],
        tokenIds: monthPlan.tokens.map((_, i) => `pc-month-${i + 1}`),
        tokenWorld: monthPlan.tokens.map((token) => toWorld(token.x, token.y, 0)),
        tokenRows: monthPlan.tokens.map((token) => token.row),
      },
      {
        id: 'pc-slider-day',
        slot: 'day',
        trackW,
        neckD,
        rearFlangeD: flangeD,
        perSideClearance: ctx.trackClearance,
        partIds: ['pc-slider-day-flange', 'pc-slider-day-neck', 'pc-slider-day-front'],
        tokenIds: dayPlan.tokens.map((_, i) => `pc-day-${i + 1}`),
        tokenWorld: dayPlan.tokens.map((token) => toWorld(token.x, token.y, 0)),
        tokenRows: dayPlan.tokens.map((token) => token.row),
      },
    ],
    movers: [],
    plugs: [],
    tracks: [
      {
        id: 'pc-track-month',
        width: trackW,
        rowCount: 2,
        rowY: monthRows.map((r) => r.y),
        rowSpacing: monthPlan.rowSpacing,
        bridgeMm: monthPlan.rowSpacing - trackW,
        x0,
        x1,
      },
      {
        id: 'pc-track-day',
        width: trackW,
        rowCount: 5,
        rowY: dayRows.map((r) => r.y),
        rowSpacing: dayPlan.rowSpacing,
        bridgeMm: dayPlan.rowSpacing - trackW,
        x0,
        x1,
      },
    ],
    guides: options.includeGlueGuides === false
      ? []
      : pillCentres.map((c) => ({ cx: c[0], cy: c[1], r: pillH / 2, shape: 'pill' as const })),
    boardTransform: { position: [0, baseY + H / 2, -1.5 * t], rotation: boardRotation },
    originShift: [0, 0, 0],
    canonicalIndex: { month: 0, day: 0, weekday: 0 },
  };

  if (!ctx.geometry) return { layout, parts: [] };

  /* ── Three-layer sandwich (back / spacer / front) ─────────────────────── */
  const plateOutline = roundedRectPoints(0, 0, W, H, 10, 12);
  const backPlate = boardPart('pc-back', 'Wall calendar backer', 'لوح التقويم الخلفي', t, plateOutline, []);
  backPlate.meta = { source: 'perpetual-calendar', surfaceTone: 'walnut' };
  s.add(backPlate);
  const spacerPlate = boardPart('pc-spacer', 'Track channel spacer', 'طبقة قنوات المسار', t, plateOutline, []);
  s.add(spacerPlate);
  const frontPlate = boardPart('pc-front', 'Track faceplate', 'واجهة المسارات', t, plateOutline, []);
  s.add(frontPlate);

  /* ── Wall-hanging hardware (rear backer; coaxial through the laminate) ─── */
  applyWallHangers(s, options, {
    part: backPlate,
    coaxial: [frontPlate, spacerPlate, backPlate],
    x0: 0,
    x1: W,
    topY: H,
  });

  /* ── Tracks: cut faceplate slots + wider spacer channels ──────────────── */
  const channelW = trackW + 6;
  s.hole(frontPlate, 'pc-front-track-month', serpentineSlotPolygon(monthPlan, x0, x1, trackW));
  s.hole(frontPlate, 'pc-front-track-day', serpentineSlotPolygon(dayPlan, x0, x1, trackW));
  s.hole(spacerPlate, 'pc-spacer-channel-month', serpentineSlotPolygon(monthPlan, x0, x1, channelW));
  s.hole(spacerPlate, 'pc-spacer-channel-day', serpentineSlotPolygon(dayPlan, x0, x1, channelW));

  /* ── Engraved month / day labels + pill glue guides ───────────────────── */
  for (const plan of [monthPlan, dayPlan]) {
    const isMonth = plan === monthPlan;
    plan.tokens.forEach((token, index) => {
      const label = isMonth ? labels.monthsShort[index] : labels.days[index];
      s.text(frontPlate, `pc-front-label-${isMonth ? 'm' : 'd'}-${index}`, label, token.x, token.y - trackW / 2 - 6.4, trackW + 8, 6.2, 6.4);
    });
  }
  for (const guide of layout.guides) {
    s.engrave(frontPlate, `pc-guide-${guide.cx.toFixed(2)}-${guide.cy.toFixed(2)}`, pillPts(guide.cx, guide.cy, pillW + 4.4, pillH + 4.4));
  }

  /* ── Raised weekday pills (MDF) with engraved full names ──────────────── */
  const pillZ = t / 2 + t / 2;
  pillCentres.forEach((c, i) => {
    const pill = makePart(
      `pc-weekday-${i}`,
      `Weekday pill ${labels.weekdaysFull[i]}`,
      `كبسولة ${labels.weekdaysFull[i]}`,
      t,
      [pillPts(0, 0, pillW, pillH)],
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    s.text(pill, `pc-weekday-${i}-label`, labels.weekdaysFull[i], 0, 0, pillW - 6, pillH - 7, 8);
    s.place(pill, [0, 0], toWorld(c[0], c[1], pillZ), [0, 0, 0], [0, 0, 1]);
    s.add(pill);
  });

  /* ── Movable acrylic pill ring (canonical: first pill) ────────────────── */
  const pillRing = makePart(
    'pc-ring-pill',
    'Movable weekday pill ring',
    'حلقة الكبسولة المنزلقة',
    Math.max(1.5, Math.min(2.4, t * 0.8)),
    [pillPts(0, 0, pillInnerW + 2 * ctx.ringRim, pillInnerH + 2 * ctx.ringRim)],
    [hole('pc-ring-pill-inner', pillPts(0, 0, pillInnerW, pillInnerH))],
    { position: [0, 0, 0], rotation: [0, 0, 0] }
  );
  pillRing.material = 'acrylic';
  s.place(pillRing, [0, 0], toWorld(pillCentres[0][0], pillCentres[0][1], t / 2 + t + 1.0), [0, 0, 0], [0, 0, 1]);
  s.add(pillRing);

  /* ── Two captive sliding markers (canonical = first token) ────────────── */
  const charmT = 2.4;
  const buildSlider = (slider: (typeof layout.sliders)[number], plan: SerpentinePlan) => {
    const anchor = plan.tokens[0];
    const flange = makePart(
      `${slider.id}-flange`,
      'Slider rear flange (captive)',
      'قرص تثبيت خلفي للمنزلق',
      t,
      [circlePts(0, 0, flangeD / 2, 36)],
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    const neck = makePart(
      `${slider.id}-neck`,
      'Slider neck pin',
      'دبوس رقبة المنزلق',
      t,
      [circlePts(0, 0, neckD / 2, 32)],
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    const charm = makePart(
      `${slider.id}-front`,
      'Slider front charm',
      'واجهة المنزلق الزخرفية',
      charmT,
      charmPolygons(options.sliderShape ?? 'star', charmSize, options.customSliderSvg),
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    charm.material = 'acrylic';
    s.place(flange, [0, 0], toWorld(anchor.x, anchor.y, -0.5 * t), [0, 0, 0], [0, 0, -1]);
    s.place(neck, [0, 0], toWorld(anchor.x, anchor.y, 0.5 * t), [0, 0, 0], [0, 0, 1]);
    s.place(charm, [0, 0], toWorld(anchor.x, anchor.y, t + charmT / 2), [0, 0, 0], [0, 0, 1]);
    s.add(flange);
    s.add(neck);
    s.add(charm);
  };
  buildSlider(layout.sliders[0], monthPlan);
  buildSlider(layout.sliders[1], dayPlan);

  s.place(backPlate, [W / 2, 0], [0, baseY, -1.5 * t], [0, 0, 0], [0, 0, -1]);
  s.place(spacerPlate, [W / 2, 0], [0, baseY, -0.5 * t], [0, 0, 0], [0, 0, -1]);
  s.place(frontPlate, [W / 2, 0], [0, baseY, 0.5 * t], [0, 0, 0], [0, 0, 1]);

  /* ── Optional removable desk feet (two skids with board mortises) ─────── */
  const footWorldX = feetOn ? [-W * 0.3, W * 0.3] : [];
  if (feetOn) {
    const tabW = s.config.tabWidth;
    for (const wx of footWorldX) {
      // Board tab (local x = world x + W / 2) through the skid plate.
      s.addTabPoly(backPlate, tagPts(wx + W / 2 - tabW / 2, -t, tabW, t + 1));
    }
    for (const [index, wx] of footWorldX.entries()) {
      // Skid: 32 mm wide (world X) × 84 mm long (world Z), lying on the floor.
      const foot = makePart(
        `pc-foot-${index + 1}`,
        `Removable desk foot ${index + 1}`,
        `قدم مكتب قابلة للفك ${index + 1}`,
        t,
        [roundedRectPoints(-16, -42, 32, 84, 8, 10)],
        [hole(`pc-foot-${index + 1}-mortise`, [
          [-tabW / 2, -t / 2],
          [tabW / 2, -t / 2],
          [tabW / 2, t / 2],
          [-tabW / 2, t / 2],
        ])],
        { position: [0, 0, 0], rotation: [0, 0, 0] }
      );
      foot.meta = { source: 'perpetual-calendar', surfaceTone: 'walnut' };
      s.place(foot, [0, 0], [wx, t / 2, -1.5 * t], [-Math.PI / 2, 0, 0], [-1, 0, 0]);
      s.add(foot);
    }
  }

  const shift = s.recenter();
  layout.originShift = shift;

  if (feetOn) {
    const tabW = s.config.tabWidth;
    for (const [index, wx] of footWorldX.entries()) {
      try {
        const pair = buildWorldMatingPair({
          id: `pc-j-back-foot-${index + 1}`,
          type: 'finger',
          malePart: backPlate,
          femalePart: s.byId.get(`pc-foot-${index + 1}`) as Part2D,
          config: s.config,
          worldMatingPoint: [wx + shift[0], t / 2 + shift[1], -1.5 * t + shift[2]],
          nominalWidth: tabW,
          maleDepth: t,
          femaleDepth: t,
          maleAxis: 'x',
          femaleAxis: 'x',
        });
        s.jointRecords.push(pair.record);
      } catch {
        /* unreachable */
      }
    }
  }

  attachJointRecords(s.parts, s.jointRecords);
  return { layout, parts: s.parts };
}

/* ══════════════════════════════════════════════════════════════════════════ */
/*  PRESET 4 — honeycomb_wedge  «تقويم خلية النحل السداسي المائل»              */
/* ══════════════════════════════════════════════════════════════════════════ */

function buildHoneycombWedge(ctx: PresetContext): PresetResult {
  const { options, t, W, H, labels } = ctx;
  const s = ctx.session;
  const theta = clamp(ctx.tilt || 18, 8, 32) * DEG;
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);
  const baseD = clamp(ctx.baseD || H * 0.62, 70, 200);
  const trackW = ctx.trackW;

  /* ── Tilted board transform (bottom edge on the base top) ─────────────── */
  const tau = t / cosT; // exact t / cos(θ) tab length so the tab is flush at y = 0
  const cy = (H - tau) / 2;
  const yAnchor = t + (t / 2) * sinT;
  const zBoard = baseD * 0.16;
  // The board's MID-plane intersects world height y at this Z (a 2D joint record
  // can only describe points on the mid-plane, because part-local Z is dropped).
  const boardMidZ = (y: number) => zBoard - (y - yAnchor) * Math.tan(theta);
  const zSlotBoard = boardMidZ(t / 2);
  const boardRotation: [number, number, number] = [-theta, 0, 0];
  const boardPos: [number, number, number] = [
    0,
    yAnchor + cy * cosT,
    zBoard - cy * sinT,
  ];
  const boardWorldPoint = (lx: number, ly: number, lift = 0): [number, number, number] => {
    const p = rotateLocalToWorld([lx - W / 2, ly - cy, 0], boardRotation);
    return [
      p[0] + boardPos[0] + lift * Math.sin(theta) * 0,
      p[1] + boardPos[1] + lift * sinT,
      p[2] + boardPos[2] + lift * cosT,
    ];
  };

  /* ── Hex date grid (7 × 5, last row 3) ───────────────────────────────── */
  const tileR = clamp(Math.min(W * 0.036, 9.6), 7, 11);
  const colPitch = tileR * 2.3;
  const rowPitch = tileR * 2.0;
  const gridX = W * 0.372;
  const gridTop = H - 28;
  const dayCentres: { x: number; y: number; row: number; index: number }[] = [];
  for (let r = 0; r < 5; r++) {
    const count = r === 4 ? 3 : 7;
    for (let c = 0; c < count; c++) {
      dayCentres.push({
        x: gridX + (c - (count - 1) / 2) * colPitch,
        y: gridTop - r * rowPitch,
        row: r,
        index: dayCentres.length,
      });
    }
  }

  /* ── Right weekday frame column + bottom month rail ───────────────────── */
  const frameR = clamp(tileR * 1.1, 8.5, 11.5);
  const frameInnerR = frameR * 0.62;
  const frameX = W - 26;
  const frameYs = Array.from({ length: 7 }, (_, i) => gridTop - i * (rowPitch * 0.95));
  const monthSlotY = H * 0.12;
  const monthLabelY = H * 0.055;
  const monthX0 = W * 0.066;
  const monthX1 = W * 0.934;
  const monthCentres = Array.from({ length: 12 }, (_, i) => ({
    x: monthX0 + ((monthX1 - monthX0) * i) / 11,
    y: monthLabelY,
  }));

  const ringR = tileR + ctx.ringClearance;
  const plugR = frameInnerR - ctx.ringClearance;

  const layout: PerpetualCalendarLayout = {
    preset: 'honeycomb_wedge',
    thickness: t,
    width: W,
    height: H,
    baseDepth: baseD,
    tiltAngleDeg: ctx.tilt,
    labels,
    tokens: [
      ...dayCentres.map((c, i) => ({
        id: `pc-day-${i + 1}`,
        kind: 'day' as const,
        index: i,
        cx: c.x,
        cy: c.y,
        size: tileR * 2,
        label: labels.days[i],
      })),
      ...monthCentres.map((c, i) => ({
        id: `pc-month-${i + 1}`,
        kind: 'month' as const,
        index: i,
        cx: c.x,
        cy: c.y,
        size: 6,
        label: labels.monthsShort[i],
      })),
      ...frameYs.map((y, i) => ({
        id: `pc-weekday-${i}`,
        kind: 'weekday' as const,
        index: i,
        cx: frameX,
        cy: y,
        size: frameR * 2,
        label: labels.weekdaysShort[i],
      })),
    ],
    rings: [
      {
        id: 'pc-ring-hex',
        slot: 'day',
        tokenD: tileR * 2,
        innerD: ringR * 2,
        outerD: (ringR + ctx.ringRim) * 2,
        rim: ctx.ringRim,
        radialClearance: ctx.ringClearance,
        tokenIds: dayCentres.map((_, i) => `pc-day-${i + 1}`),
        tokenWorld: dayCentres.map((c) => boardWorldPoint(c.x, c.y)),
      },
    ],
    sliders: [
      {
        id: 'pc-cursor-month',
        slot: 'month',
        trackW,
        neckD: trackW - 2 * ctx.trackClearance,
        rearFlangeD: Math.max(trackW + 4, 16),
        perSideClearance: ctx.trackClearance,
        partIds: ['pc-cursor-month-front', 'pc-cursor-month-neck', 'pc-cursor-month-flange'],
        tokenIds: monthCentres.map((_, i) => `pc-month-${i + 1}`),
        tokenWorld: monthCentres.map((c) => boardWorldPoint(c.x, c.y)),
        tokenRows: monthCentres.map(() => 0),
      },
    ],
    movers: [
      {
        id: 'pc-plug-hex',
        slot: 'weekday',
        partIds: ['pc-plug-hex'],
        tokenWorld: frameYs.map((y) => boardWorldPoint(frameX, y)),
      },
    ],
    plugs: [
      {
        id: 'pc-plug-hex',
        plugD: plugR * 2,
        socketD: frameInnerR * 2,
        radialClearance: ctx.ringClearance,
      },
    ],
    tracks: [
      {
        id: 'pc-track-month',
        width: trackW,
        rowCount: 1,
        rowY: [monthSlotY],
        rowSpacing: 0,
        bridgeMm: 0,
        x0: monthX0 - trackW / 2,
        x1: monthX1 + trackW / 2,
      },
    ],
    guides: options.includeGlueGuides === false
      ? []
      : [
          ...dayCentres.map((c) => ({ cx: c.x, cy: c.y, r: tileR, shape: 'hex' as const })),
          ...frameYs.map((y) => ({ cx: frameX, cy: y, r: frameR, shape: 'hex' as const })),
        ],
    boardTransform: { position: boardPos, rotation: boardRotation },
    originShift: [0, 0, 0],
    canonicalIndex: { month: 0, day: 0, weekday: 0 },
  };

  if (!ctx.geometry) return { layout, parts: [] };

  /* ── Tilted board: rounded rect + bottom tabs + 2.5 mm cord hole ──────── */
  const board = boardPart(
    'pc-board',
    'Honeycomb wedge board',
    'لوح خلية النحل',
    t,
    roundedRectPoints(0, 0, W, H, Math.min(14, W * 0.05), 12),
    []
  );
  s.add(board);
  s.place(board, [W / 2, 0], [0, yAnchor, zBoard], boardRotation, [0, sinT, cosT]);

  const tabCentresX = tabCentres(W, s.config, Math.max(40, W * 0.18));
  const tabW = s.config.tabWidth;
  for (const cx of tabCentresX) {
    s.addTabPoly(board, tagPts(cx - tabW / 2, -tau, tabW, tau + 1));
  }
  s.hole(board, 'pc-cord-hole', circlePts(W - 14, H - 14, 1.25, 24));

  /* ── Wall-hanging hardware (desk-only by default) ─────────────────────── */
  applyWallHangers(s, options, { part: board, x0: 0, x1: W, topY: H });

  /* ── Glue guides ──────────────────────────────────────────────────────── */
  for (const guide of layout.guides) {
    s.engrave(
      board,
      `pc-guide-${guide.cx.toFixed(2)}-${guide.cy.toFixed(2)}`,
      hexPts(guide.cx, guide.cy, guide.r + 2.2)
    );
  }

  /* ── Engraved weekday labels (beside the frames) + month labels ───────── */
  frameYs.forEach((y, i) => {
    s.text(board, `pc-weekday-label-${i}`, labels.weekdaysShort[i], frameX - frameR - 22, y, 36, frameR * 1.2, 6.6);
  });
  monthCentres.forEach((c, i) => {
    s.text(board, `pc-month-label-${i}`, labels.monthsShort[i], c.x, c.y, 18, 9, 5.6);
  });

  /* ── Month rail slot (one clean linear slot) ──────────────────────────── */
  s.hole(
    board,
    'pc-track-month',
    capsulePts(monthX0 - trackW * 0.4, monthX1 + trackW * 0.4, monthSlotY, trackW)
  );

  /* ── Raised hex date tiles (MDF) with engraved numerals ───────────────── */
  dayCentres.forEach((c, i) => {
    const tile = makePart(
      `pc-day-${i + 1}`,
      `Hex date tile ${labels.days[i]}`,
      `خلية التاريخ ${labels.days[i]}`,
      t,
      [hexPts(0, 0, tileR)],
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    const labelBox = tokenLabelBox(Math.min(Math.sqrt(3) * tileR, 2 * tileR));
    s.text(tile, `pc-day-${i + 1}-label`, labels.days[i], 0, 0, labelBox.w, labelBox.h, tileR * 1.05);
    s.place(tile, [0, 0], boardWorldPoint(c.x, c.y, t), boardRotation, [0, sinT, cosT]);
    s.add(tile);
  });

  /* ── Raised hollow weekday frames (MDF hex frames) ────────────────────── */
  frameYs.forEach((y, i) => {
    const frame = makePart(
      `pc-weekday-${i}`,
      `Hollow hex weekday frame ${labels.weekdaysShort[i]}`,
      `إطار سداسي مفرّغ ${labels.weekdaysShort[i]}`,
      t,
      [hexPts(0, 0, frameR)],
      [hole(`pc-weekday-${i}-socket`, hexPts(0, 0, frameInnerR))],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    s.place(frame, [0, 0], boardWorldPoint(frameX, y, t), boardRotation, [0, sinT, cosT]);
    s.add(frame);
  });

  /* ── Movable contrast hex ring around the active day tile ─────────────── */
  const hexRing = makePart(
    'pc-ring-hex',
    'Movable hex date ring',
    'حلقة التاريخ السداسية المنزلقة',
    Math.max(1.5, Math.min(2.4, t * 0.8)),
    [hexPts(0, 0, ringR + ctx.ringRim)],
    [hole('pc-ring-hex-inner', hexPts(0, 0, ringR))],
    { position: [0, 0, 0], rotation: [0, 0, 0] }
  );
  hexRing.material = 'acrylic';
  s.place(
    hexRing,
    [0, 0],
    boardWorldPoint(dayCentres[0].x, dayCentres[0].y, t + Math.max(1.5, Math.min(2.4, t * 0.8)) / 2 + 0.05),
    boardRotation,
    [0, sinT, cosT]
  );
  s.add(hexRing);

  /* ── Movable hex inner plug in the active weekday frame ───────────────── */
  const plug = makePart(
    'pc-plug-hex',
    'Movable hex weekday plug',
    'سدادة اليوم السداسية المنزلقة',
    t,
    [hexPts(0, 0, plugR)],
    [],
    { position: [0, 0, 0], rotation: [0, 0, 0] }
  );
  plug.material = 'acrylic';
  s.place(plug, [0, 0], boardWorldPoint(frameX, frameYs[0], t), boardRotation, [0, sinT, cosT]);
  s.add(plug);

  /* ── Captive month window cursor (front frame + neck + rear flange) ───── */
  const charmT = 2.4;
  const neckD = trackW - 2 * ctx.trackClearance;
  const flangeW = trackW + 9;
  const frontFrame = makePart(
    'pc-cursor-month-front',
    'Month window cursor (front frame)',
    'مؤشر نافذة الشهر',
    charmT,
    [roundedRectPoints(-15, -10, 30, 20, 3, 8)],
    [hole('pc-cursor-month-window', roundedRectPoints(-10, -5.5, 20, 11, 2, 8))],
    { position: [0, 0, 0], rotation: [0, 0, 0] }
  );
  frontFrame.material = 'acrylic';
  const cursorNeck = makePart(
    'pc-cursor-month-neck',
    'Month cursor neck',
    'رقبة مؤشر الشهر',
    t,
    [tagPts(-neckD / 2, -neckD / 2, neckD, neckD)],
    [],
    { position: [0, 0, 0], rotation: [0, 0, 0] }
  );
  const cursorFlange = makePart(
    'pc-cursor-month-flange',
    'Month cursor rear flange',
    'قرص تثبيت مؤشر الشهر',
    t,
    [roundedRectPoints(-flangeW / 2, -8, flangeW, 16, 4, 8)],
    [],
    { position: [0, 0, 0], rotation: [0, 0, 0] }
  );
  s.place(frontFrame, [0, 0], boardWorldPoint(monthCentres[0].x, monthLabelY, t / 2 + charmT / 2), boardRotation, [0, sinT, cosT]);
  s.place(cursorNeck, [0, 0], boardWorldPoint(monthCentres[0].x, monthSlotY, 0), boardRotation, [0, sinT, cosT]);
  s.place(cursorFlange, [0, 0], boardWorldPoint(monthCentres[0].x, monthSlotY, -t), boardRotation, [0, sinT, cosT]);
  s.add(frontFrame);
  s.add(cursorNeck);
  s.add(cursorFlange);

  /* ── Raised acrylic header emblem ─────────────────────────────────────── */
  const headerShape = options.headerShape ?? 'heart';
  const headerArt = headerShape === 'custom_svg'
    ? normaliseContours(options.customHeaderSvg ?? [], { uprightY: true, centre: true })
    : [(headerShape === 'leaf' ? leafPts(0, 0, 15) : headerShape === 'bee' ? beePts(0, 0, 15) : heartPts(0, 0, 16))];
  if (headerArt.length > 0) {
    const headerPart = makePart(
      'pc-header',
      'Raised header emblem',
      'الشعار البارز',
      charmT,
      safeUnion(headerArt),
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    headerPart.material = 'acrylic';
    s.place(headerPart, [0, 0], boardWorldPoint(gridX, H - 12, t / 2 + charmT / 2), boardRotation, [0, sinT, cosT]);
    s.add(headerPart);
  }

  /* ── Base plate (single layer) + tilted-board & side-plate mortises ───── */
  const base = makePart(
    'pc-base',
    'Wedge base plate',
    'قاعدة الوتد',
    t,
    [roundedRectPoints(-W / 2, -baseD / 2, W, baseD, 8, 10)],
    [],
    { position: [0, 0, 0], rotation: [0, 0, 0] }
  );
  s.add(base);
  s.place(base, [0, 0], [0, t / 2, 0], [-Math.PI / 2, 0, 0], [-1, 0, 0]);

  const boardHoleLen = t / cosT + 0.1;
  for (const cx of tabCentresX) {
    s.hole(base, `pc-base-board-slot-${cx.toFixed(2)}`, [
      [cx - W / 2 - tabW / 2, -zSlotBoard - boardHoleLen / 2],
      [cx - W / 2 + tabW / 2, -zSlotBoard - boardHoleLen / 2],
      [cx - W / 2 + tabW / 2, -zSlotBoard + boardHoleLen / 2],
      [cx - W / 2 - tabW / 2, -zSlotBoard + boardHoleLen / 2],
    ]);
  }

  /* ── Triangular wedge side plates passing behind the tilted board ─────── */
  const plateX = [-1, 1].map((side) => side * (W / 2 - 26));
  const plateTopY = H * 0.55;
  const plateBackZ = -baseD / 2 + 6;
  const contactZ = (y: number) => zBoard - (y - yAnchor) * Math.tan(theta);
  const plateTabZ = [zBoard - 10, plateBackZ + 18];

  plateX.forEach((xc, idx) => {
    const outline: Point2D[] = [
      [contactZ(t), t],
      [contactZ(plateTopY), plateTopY],
      [plateBackZ, t],
    ];
    // thickness ledge along the contact edge so the board really rests on it
    const poly = cleanPolygon(outline);
    const plate = makePart(
      `pc-side-${idx === 0 ? 'l' : 'r'}`,
      `Wedge side plate (${idx === 0 ? 'left' : 'right'})`,
      `جدار الوتد الجانبي (${idx === 0 ? 'أيسر' : 'أيمن'})`,
      t,
      [poly],
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    plate.meta = { source: 'perpetual-calendar', surfaceTone: 'walnut' };
    for (const zTab of plateTabZ) {
      s.addTabPoly(plate, [
        [zTab - tabW / 2, 0],
        [zTab + tabW / 2, 0],
        [zTab + tabW / 2, t + 1],
        [zTab - tabW / 2, t + 1],
      ]);
      s.hole(base, `pc-base-side-${idx}-slot-${zTab.toFixed(1)}`, [
        [xc - t / 2, -zTab - tabW / 2],
        [xc + t / 2, -zTab - tabW / 2],
        [xc + t / 2, -zTab + tabW / 2],
        [xc - t / 2, -zTab + tabW / 2],
      ]);
    }
    s.place(plate, [0, 0], [xc, 0, 0], [0, -Math.PI / 2, 0], [idx === 0 ? -1 : 1, 0, 0]);
    s.add(plate);
  });

  /* ── SmartJoineryEngine records ───────────────────────────────────────── */
  s.finalize();
  const shift = s.recenter();
  layout.originShift = shift;
  const addShift = (p: [number, number, number]): [number, number, number] => [
    p[0] + shift[0],
    p[1] + shift[1],
    p[2] + shift[2],
  ];

  // 1) tilted board tabs ↔ base (t / cos(θ) slot compensation)
  for (const cx of tabCentresX) {
    try {
      const pair = buildWorldMatingPair({
        id: `pc-j-board-base-${cx.toFixed(2)}`,
        type: 'angled',
        malePart: board,
        femalePart: base,
        config: s.config,
        worldMatingPoint: addShift([cx - W / 2, t / 2, zSlotBoard]),
        nominalWidth: tabW,
        maleDepth: tau,
        femaleDepth: boardHoleLen,
        maleAxis: 'x',
        femaleAxis: 'x',
      });
      s.jointRecords.push(pair.record);
    } catch {
      /* unreachable */
    }
  }

  // 2) wedge side plates ↔ base (vertical tabs)
  plateX.forEach((xc, idx) => {
    for (const zTab of plateTabZ) {
      try {
        const pair = buildWorldMatingPair({
          id: `pc-j-side-${idx}-base-${zTab.toFixed(1)}`,
          type: 'finger',
          malePart: s.byId.get(`pc-side-${idx === 0 ? 'l' : 'r'}`) as Part2D,
          femalePart: base,
          config: s.config,
          worldMatingPoint: addShift([xc, t / 2, zTab]),
          nominalWidth: tabW,
          maleDepth: t,
          femaleDepth: t,
          maleAxis: 'x',
          femaleAxis: 'y',
        });
        s.jointRecords.push(pair.record);
      } catch {
        /* unreachable */
      }
    }
    // 3) board back face ↔ side-plate contact edge (angled self-locking seam)
    try {
      const pair = buildWorldMatingPair({
        id: `pc-j-board-side-${idx}`,
        type: 'angled',
        malePart: s.byId.get(`pc-side-${idx === 0 ? 'l' : 'r'}`) as Part2D,
        femalePart: board,
        config: s.config,
        worldMatingPoint: addShift([xc, H * 0.35, contactZ(H * 0.35)]),
        nominalWidth: t,
        maleDepth: t,
        femaleDepth: t,
        maleAxis: 'y',
        femaleAxis: 'y',
      });
      s.jointRecords.push(pair.record);
    } catch {
      /* unreachable */
    }
  });

  attachJointRecords(s.parts, s.jointRecords);
  return { layout, parts: s.parts };
}

/** Simple leaf silhouette (header / decor). */
function leafPts(cx: number, cy: number, size: number): Point2D[] {
  const pts: Point2D[] = [];
  const k = size / 2;
  for (let i = 0; i < 40; i++) {
    const a = (TAU * i) / 40;
    const r = k * (0.55 + 0.45 * Math.cos(a));
    pts.push([cx + r * Math.cos(a), cy + r * 1.4 * Math.sin(a)]);
  }
  return pts;
}

/** Simple bee silhouette (header / decor). */
function beePts(cx: number, cy: number, size: number): Point2D[] {
  const body = ellipsePts(cx, cy, size * 0.42, size * 0.55, 32);
  const wingL = ellipsePts(cx - size * 0.36, cy + size * 0.28, size * 0.26, size * 0.18, 24);
  const wingR = ellipsePts(cx + size * 0.36, cy + size * 0.28, size * 0.26, size * 0.18, 24);
  return unionRects([body, wingL, wingR]);
}

/* ══════════════════════════════════════════════════════════════════════════ */
/*  PRESET 5 — modern_cord_slider  «تقويم مكتبي مربع بمؤشر خيط وشريط شهور»     */
/* ══════════════════════════════════════════════════════════════════════════ */

function buildModernCordSlider(ctx: PresetContext): PresetResult {
  const { options, t, W, H, baseD, labels } = ctx;
  const s = ctx.session;
  const trackW = ctx.trackW;
  const side = Math.min(W, H);
  const discDay = clamp(side * 0.078, 13, 20);

  const topRowY = H - 22;
  const weekdayCentres = Array.from({ length: 7 }, (_, i) => ({
    x: W / 2 + (i - 3) * discDay * 1.62,
    y: topRowY,
  }));

  const colPitch = discDay * 1.62;
  const rowPitch = discDay * 1.62;
  const dayCentres: { x: number; y: number; index: number }[] = [];
  for (let r = 0; r < 5; r++) {
    const count = r === 4 ? 3 : 7;
    for (let c = 0; c < count; c++) {
      dayCentres.push({
        x: W / 2 + (c - (count - 1) / 2) * colPitch,
        y: topRowY - (r + 1) * rowPitch,
        index: dayCentres.length,
      });
    }
  }

  const monthX0 = W * 0.08;
  const monthX1 = W * 0.92;
  const monthLabelY = H * 0.062;
  const monthSlotY = H * 0.115;
  const monthCentres = Array.from({ length: 12 }, (_, i) => ({
    x: monthX0 + ((monthX1 - monthX0) * i) / 11,
    y: monthLabelY,
  }));

  const boardRotation: [number, number, number] = [0, 0, 0];
  const boardWorld: [number, number, number] = [0, 2 * t, 0];
  const toWorld = (x: number, y: number, z: number): [number, number, number] => [x - W / 2, y + 2 * t, z];

  const ringZ = t / 2 + t + 1.0;
  const tokenZ = t / 2 + t / 2;
  const charmSize = Math.max(14, discDay * 0.95);
  const anchor = { x: 14, y: H - 12 };
  const charmCentre = { x: 14, y: topRowY - rowPitch * 2.4 };

  const layout: PerpetualCalendarLayout = {
    preset: 'modern_cord_slider',
    thickness: t,
    width: W,
    height: H,
    baseDepth: baseD,
    tiltAngleDeg: 0,
    labels,
    tokens: [
      ...weekdayCentres.map((c, i) => ({
        id: `pc-weekday-${i}`,
        kind: 'weekday' as const,
        index: i,
        cx: c.x,
        cy: c.y,
        size: discDay,
        label: labels.weekdaysShort[i],
      })),
      ...dayCentres.map((c, i) => ({
        id: `pc-day-${i + 1}`,
        kind: 'day' as const,
        index: i,
        cx: c.x,
        cy: c.y,
        size: discDay,
        label: labels.days[i],
      })),
      ...monthCentres.map((c, i) => ({
        id: `pc-month-${i + 1}`,
        kind: 'month' as const,
        index: i,
        cx: c.x,
        cy: c.y,
        size: 6,
        label: labels.monthsShort[i],
      })),
    ],
    rings: [
      {
        id: 'pc-ring-weekday',
        slot: 'weekday',
        tokenD: discDay,
        innerD: discDay + 2 * ctx.ringClearance,
        outerD: discDay + 2 * ctx.ringClearance + 2 * ctx.ringRim,
        rim: ctx.ringRim,
        radialClearance: ctx.ringClearance,
        tokenIds: weekdayCentres.map((_, i) => `pc-weekday-${i}`),
        tokenWorld: weekdayCentres.map((c) => toWorld(c.x, c.y, ringZ)),
      },
      {
        id: 'pc-ring-day',
        slot: 'day',
        tokenD: discDay,
        innerD: discDay + 2 * ctx.ringClearance,
        outerD: discDay + 2 * ctx.ringClearance + 2 * ctx.ringRim,
        rim: ctx.ringRim,
        radialClearance: ctx.ringClearance,
        tokenIds: dayCentres.map((_, i) => `pc-day-${i + 1}`),
        tokenWorld: dayCentres.map((c) => toWorld(c.x, c.y, ringZ)),
      },
    ],
    sliders: [
      {
        id: 'pc-cursor-month',
        slot: 'month',
        trackW,
        neckD: trackW - 2 * ctx.trackClearance,
        rearFlangeD: Math.max(trackW + 4, 16),
        perSideClearance: ctx.trackClearance,
        partIds: ['pc-cursor-month-front', 'pc-cursor-month-neck', 'pc-cursor-month-flange'],
        tokenIds: monthCentres.map((_, i) => `pc-month-${i + 1}`),
        tokenWorld: monthCentres.map((c) => toWorld(c.x, c.y, 0)),
        tokenRows: monthCentres.map(() => 0),
      },
    ],
    movers: [],
    plugs: [],
    tracks: [
      {
        id: 'pc-track-month',
        width: trackW,
        rowCount: 1,
        rowY: [monthSlotY],
        rowSpacing: 0,
        bridgeMm: 0,
        x0: monthX0 - trackW / 2,
        x1: monthX1 + trackW / 2,
      },
    ],
    guides: options.includeGlueGuides === false
      ? []
      : [
          ...weekdayCentres.map((c) => ({ cx: c.x, cy: c.y, r: discDay / 2 + 2.2, shape: 'circle' as const })),
          ...dayCentres.map((c) => ({ cx: c.x, cy: c.y, r: discDay / 2 + 2.2, shape: 'circle' as const })),
        ],
    boardTransform: { position: [0, t + H / 2, 0], rotation: boardRotation },
    originShift: [0, 0, 0],
    canonicalIndex: { month: 0, day: 0, weekday: 0 },
  };

  if (!ctx.geometry) return { layout, parts: [] };

  /* ── Rounded-square board + bottom tabs + anchor / rail slots ─────────── */
  const board = boardPart(
    'pc-board',
    'Cord calendar board',
    'لوح تقويم الخيط',
    t,
    roundedRectPoints(0, 0, W, H, Math.min(18, W * 0.08), 14),
    []
  );
  s.add(board);
  s.place(board, [W / 2, 0], boardWorld, boardRotation, [0, 0, 1]);

  const tabCentresX = tabCentres(W, s.config, Math.min(24, W * 0.11));
  const tabW = s.config.tabWidth;
  for (const cx of tabCentresX) {
    s.addTabPoly(board, tagPts(cx - tabW / 2, -2 * t, tabW, 2 * t + 1));
  }

  /* ── Wall-hanging hardware (desk_and_wall by default) ─────────────────── */
  applyWallHangers(s, options, { part: board, x0: 0, x1: W, topY: H });

  s.hole(board, 'pc-cord-anchor', circlePts(anchor.x, anchor.y, 1.5, 24));
  s.hole(
    board,
    'pc-track-month',
    capsulePts(monthX0 - trackW * 0.4, monthX1 + trackW * 0.4, monthSlotY, trackW)
  );

  /* ── Engraved month labels, quote, glue guides, hanging cord ──────────── */
  monthCentres.forEach((c, i) => {
    s.text(board, `pc-month-label-${i}`, labels.monthsShort[i], c.x, c.y, 16, 8.4, 5.4);
  });
  const quoteText = (options.quote ?? '').trim() || (labels.locale === 'en' ? 'Smile today :)' : 'ابتسم اليوم :)');
  s.text(board, 'pc-quote', quoteText, W * 0.68, monthLabelY + discDay * 1.55, Math.min(W * 0.34, 86), 13, 9);
  for (const guide of layout.guides) {
    s.engrave(board, `pc-guide-${guide.cx.toFixed(2)}-${guide.cy.toFixed(2)}`, circlePts(guide.cx, guide.cy, guide.r, 32));
  }
  // Cord: a thin engraved 0.8 mm line from the anchor hole down to the charm.
  s.engrave(board, 'pc-cord-line', [
    [anchor.x - 0.4, anchor.y - 1.2],
    [anchor.x + 0.4, anchor.y - 1.2],
    [charmCentre.x + 0.4, charmCentre.y + charmSize * 0.5],
    [charmCentre.x - 0.4, charmCentre.y + charmSize * 0.5],
  ]);

  /* ── Raised discs (MDF) with engraved labels ──────────────────────────── */
  const buildDisc = (id: string, cx: number, cy: number, label: string, kind: 'day' | 'weekday') => {
    const part = makePart(id, `Calendar disc ${label}`, `قرص ${label}`, t, [circlePts(0, 0, discDay / 2, 40)], [], {
      position: [0, 0, 0],
      rotation: [0, 0, 0],
    });
    const labelBox = tokenLabelBox(discDay);
    s.text(part, `${id}-label`, label, 0, 0, labelBox.w, labelBox.h, kind === 'day' ? discDay * 0.5 : discDay * 0.33);
    s.place(part, [0, 0], toWorld(cx, cy, tokenZ), [0, 0, 0], [0, 0, 1]);
    s.add(part);
  };
  weekdayCentres.forEach((c, i) => buildDisc(`pc-weekday-${i}`, c.x, c.y, labels.weekdaysShort[i], 'weekday'));
  dayCentres.forEach((c, i) => buildDisc(`pc-day-${i + 1}`, c.x, c.y, labels.days[i], 'day'));

  /* ── Two movable acrylic indicator rings (canonical: first token) ─────── */
  const ringT = Math.max(1.5, Math.min(2.4, t * 0.8));
  for (const ring of layout.rings) {
    const part = makePart(
      ring.id,
      `Movable ${ring.slot} ring`,
      `حلقة ${ring.slot} المنزلقة`,
      ringT,
      [circlePts(0, 0, ring.outerD / 2, 48)],
      [hole(`${ring.id}-inner`, circlePts(0, 0, ring.innerD / 2, 48))],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    part.material = 'acrylic';
    s.place(part, [0, 0], toWorld(ring.tokenWorld[0][0] - 0 + W / 2, ring.tokenWorld[0][1] - 2 * t, ringZ), [0, 0, 0], [0, 0, 1]);
    s.add(part);
  }

  /* ── Hanging acrylic charm (smiley / heart / star / custom SVG) ───────── */
  const charmShape = options.charmShape ?? 'smiley';
  const shape: CalendarSliderShape =
    charmShape === 'smiley' ? 'circle' : charmShape === 'heart' ? 'heart' : charmShape === 'star' ? 'star' : 'custom_svg';
  const charm = makePart(
    'pc-charm',
    'Hanging charm disc',
    'قرص القلادة المعلق',
    Math.max(1.8, t * 0.8),
    charmPolygons(shape, charmSize, options.customSliderSvg),
    [hole('pc-charm-hole', circlePts(0, charmSize * 0.32, 0.9, 18))],
    { position: [0, 0, 0], rotation: [0, 0, 0] }
  );
  charm.material = 'acrylic';
  s.place(charm, [0, 0], toWorld(charmCentre.x, charmCentre.y, t / 2 + t + 0.6), [0, 0, 0], [0, 0, 1]);
  s.add(charm);

  /* ── Captive month window cursor (front frame + neck + rear flange) ───── */
  const charmT = 2.4;
  const neckD = trackW - 2 * ctx.trackClearance;
  const flangeW = trackW + 9;
  const frontFrame = makePart(
    'pc-cursor-month-front',
    'Month window cursor (front frame)',
    'مؤشر نافذة الشهر',
    charmT,
    [roundedRectPoints(-14, -9, 28, 18, 3, 8)],
    [hole('pc-cursor-month-window', roundedRectPoints(-8.6, -5, 17.2, 10, 2, 8))],
    { position: [0, 0, 0], rotation: [0, 0, 0] }
  );
  frontFrame.material = 'acrylic';
  const cursorNeck = makePart(
    'pc-cursor-month-neck',
    'Month cursor neck',
    'رقبة مؤشر الشهر',
    t,
    [tagPts(-neckD / 2, -neckD / 2, neckD, neckD)],
    [],
    { position: [0, 0, 0], rotation: [0, 0, 0] }
  );
  const cursorFlange = makePart(
    'pc-cursor-month-flange',
    'Month cursor rear flange',
    'قرص تثبيت مؤشر الشهر',
    t,
    [roundedRectPoints(-flangeW / 2, -8, flangeW, 16, 4, 8)],
    [],
    { position: [0, 0, 0], rotation: [0, 0, 0] }
  );
  const cursorX = monthCentres[0].x;
  s.place(frontFrame, [0, 0], toWorld(cursorX, monthLabelY, t / 2 + charmT / 2), [0, 0, 0], [0, 0, 1]);
  s.place(cursorNeck, [0, 0], toWorld(cursorX, monthSlotY, 0), [0, 0, 0], [0, 0, 1]);
  s.place(cursorFlange, [0, 0], toWorld(cursorX, monthSlotY, -t), [0, 0, 0], [0, 0, 1]);
  s.add(frontFrame);
  s.add(cursorNeck);
  s.add(cursorFlange);

  /* ── Two-layer laminated desk base ────────────────────────────────────── */
  const buildBasePlate = (id: string, name: string, nameAr: string, yCenter: number, layerIndex: number) => {
    const plate = makePart(
      id,
      name,
      nameAr,
      t,
      [roundedRectPoints(-W / 2, -baseD / 2, W, baseD, 6, 10)],
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    for (const cx of tabCentresX) {
      const lx = cx - W / 2;
      s.hole(plate, `${id}-slot-${layerIndex}-${cx.toFixed(2)}`, [
        [lx - tabW / 2, -t / 2],
        [lx + tabW / 2, -t / 2],
        [lx + tabW / 2, t / 2],
        [lx - tabW / 2, t / 2],
      ]);
    }
    s.place(plate, [0, 0], [0, yCenter, 0], [-Math.PI / 2, 0, 0], [0, 1, 0]);
    s.add(plate);
    return plate;
  };
  const baseBottom = buildBasePlate('pc-base-bottom', 'Desk base — bottom layer', 'قاعدة المكتب — الطبقة السفلية', t / 2, 0);
  const baseTop = buildBasePlate('pc-base-top', 'Desk base — top layer', 'قاعدة المكتب — الطبقة العلوية', t * 1.5, 1);

  /* ── SmartJoineryEngine records ───────────────────────────────────────── */
  s.finalize();
  const shift = s.recenter();
  layout.originShift = shift;
  for (const cx of tabCentresX) {
    const worldX = cx - W / 2;
    for (const [layerIndex, female, layerY] of [
      [0, baseBottom, t * 0.5],
      [1, baseTop, t * 1.5],
    ] as [number, Part2D, number][]) {
      try {
        const pair = buildWorldMatingPair({
          id: `pc-j-board-base-${layerIndex}-${worldX.toFixed(2)}`,
          type: 'finger',
          malePart: board,
          femalePart: female,
          config: s.config,
          worldMatingPoint: [worldX + shift[0], layerY + shift[1], shift[2]],
          nominalWidth: tabW,
          maleDepth: 2 * t,
          femaleDepth: t,
          maleAxis: 'x',
          femaleAxis: 'x',
        });
        s.jointRecords.push(pair.record);
      } catch {
        /* unreachable */
      }
    }
  }

  attachJointRecords(s.parts, s.jointRecords);
  return { layout, parts: s.parts };
}

/* ══════════════════════════════════════════════════════════════════════════ */
/*  PRESET 6 — arch_cross_stand  «تقويم قوسي كلاسيكي بحامل متقاطع»             */
/* ══════════════════════════════════════════════════════════════════════════ */

function buildArchCrossStand(ctx: PresetContext): PresetResult {
  const { options, t, W, H, labels } = ctx;
  const s = ctx.session;
  const theta = clamp(ctx.tilt || 12, 6, 26) * DEG;
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);
  const archR = W / 2;
  const bodyH = H - archR;
  const discD = clamp(W * 0.085, 13, 19);

  const yAnchor = (t / 2) * sinT;
  const zBoard = 0;
  const boardRotation: [number, number, number] = [-theta, 0, 0];
  const boardPos: [number, number, number] = [0, yAnchor + (H / 2) * cosT, zBoard - (H / 2) * sinT];
  const boardWorldPoint = (lx: number, ly: number, lift = 0): [number, number, number] => {
    const p = rotateLocalToWorld([lx - W / 2, ly - H / 2, 0], boardRotation);
    return [
      p[0] + boardPos[0],
      p[1] + boardPos[1] + lift * sinT,
      p[2] + boardPos[2] + lift * cosT,
    ];
  };

  /* ── Token grid: months 8 + 4, days 8 × 4 (8,8,8,7), weekdays 7 ──────── */
  const colPitch = discD * 1.36;
  const rowPitch = discD * 1.14;
  const monthCentres: Point2D[] = [];
  const monthRow0 = bodyH + rowPitch * 1.7;
  const monthRow1 = monthRow0 - rowPitch;
  for (let i = 0; i < 8; i++) monthCentres.push([W / 2 + (i - 3.5) * colPitch, monthRow0]);
  for (let i = 0; i < 4; i++) monthCentres.push([W / 2 + (i - 1.5) * colPitch, monthRow1]);

  const dayCentres: Point2D[] = [];
  const dayTop = bodyH - rowPitch * 0.55;
  for (let r = 0; r < 4; r++) {
    const count = r === 3 ? 7 : 8;
    for (let c = 0; c < count; c++) {
      dayCentres.push([W / 2 + (c - (count - 1) / 2) * colPitch, dayTop - r * rowPitch]);
    }
  }
  const weekdayCentres: Point2D[] = [];
  const weekdayY = Math.max(discD, dayTop - 4 * rowPitch - discD * 0.25);
  for (let i = 0; i < 7; i++) weekdayCentres.push([W / 2 + (i - 3) * colPitch * 1.18, weekdayY]);

  const ringZ = t / 2 + t + 1.0;
  const standW = Math.min(W * 0.46, 92);
  const standFront = 25;
  const standRear = 75;
  const slotH = t / cosT + 0.1;

  const layout: PerpetualCalendarLayout = {
    preset: 'arch_cross_stand',
    thickness: t,
    width: W,
    height: H,
    baseDepth: 0,
    tiltAngleDeg: ctx.tilt,
    labels,
    tokens: [
      ...monthCentres.map((c, i) => ({
        id: `pc-month-${i + 1}`,
        kind: 'month' as const,
        index: i,
        cx: c[0],
        cy: c[1],
        size: discD,
        label: labels.monthsShort[i],
      })),
      ...dayCentres.map((c, i) => ({
        id: `pc-day-${i + 1}`,
        kind: 'day' as const,
        index: i,
        cx: c[0],
        cy: c[1],
        size: discD,
        label: labels.days[i],
      })),
      ...weekdayCentres.map((c, i) => ({
        id: `pc-weekday-${i}`,
        kind: 'weekday' as const,
        index: i,
        cx: c[0],
        cy: c[1],
        size: discD,
        label: labels.weekdayInitials[i],
      })),
    ],
    rings: [
      {
        id: 'pc-ring-month',
        slot: 'month',
        tokenD: discD,
        innerD: discD + 2 * ctx.ringClearance,
        outerD: discD + 2 * ctx.ringClearance + 2 * ctx.ringRim,
        rim: ctx.ringRim,
        radialClearance: ctx.ringClearance,
        tokenIds: monthCentres.map((_, i) => `pc-month-${i + 1}`),
        tokenWorld: monthCentres.map((c) => boardWorldPoint(c[0], c[1], ringZ)),
      },
      {
        id: 'pc-ring-day',
        slot: 'day',
        tokenD: discD,
        innerD: discD + 2 * ctx.ringClearance,
        outerD: discD + 2 * ctx.ringClearance + 2 * ctx.ringRim,
        rim: ctx.ringRim,
        radialClearance: ctx.ringClearance,
        tokenIds: dayCentres.map((_, i) => `pc-day-${i + 1}`),
        tokenWorld: dayCentres.map((c) => boardWorldPoint(c[0], c[1], ringZ)),
      },
      {
        id: 'pc-ring-weekday',
        slot: 'weekday',
        tokenD: discD,
        innerD: discD + 2 * ctx.ringClearance,
        outerD: discD + 2 * ctx.ringClearance + 2 * ctx.ringRim,
        rim: ctx.ringRim,
        radialClearance: ctx.ringClearance,
        tokenIds: weekdayCentres.map((_, i) => `pc-weekday-${i}`),
        tokenWorld: weekdayCentres.map((c) => boardWorldPoint(c[0], c[1], ringZ)),
      },
    ],
    sliders: [],
    movers: [],
    plugs: [],
    tracks: [],
    guides: options.includeGlueGuides === false
      ? []
      : [
          ...monthCentres.map((c) => ({ cx: c[0], cy: c[1], r: discD / 2 + 2, shape: 'circle' as const })),
          ...dayCentres.map((c) => ({ cx: c[0], cy: c[1], r: discD / 2 + 2, shape: 'circle' as const })),
          ...weekdayCentres.map((c) => ({ cx: c[0], cy: c[1], r: discD / 2 + 2, shape: 'circle' as const })),
        ],
    boardTransform: { position: boardPos, rotation: boardRotation },
    originShift: [0, 0, 0],
    canonicalIndex: { month: 0, day: 0, weekday: 0 },
  };

  if (!ctx.geometry) return { layout, parts: [] };

  /* ── Arched board with the self-locking stand notch at the bottom ─────── */
  const notchL = W / 2 - standW / 2;
  const notchR = W / 2 + standW / 2;
  const outline: Point2D[] = [
    [0, 0],
    [notchL, 0],
    [notchL, slotH],
    [notchR, slotH],
    [notchR, 0],
    [W, 0],
    [W, bodyH],
    ...arcPoints(W / 2, bodyH, archR, 0, 180, 48).slice(1),
  ];
  const board = boardPart('pc-board', 'Classic arch calendar board', 'لوح التقويم القوسي الكلاسيكي', t, cleanPolygon(outline), []);
  s.add(board);
  s.place(board, [W / 2, 0], [0, yAnchor, zBoard], boardRotation, [0, sinT, cosT]);

  /* ── Wall-hanging hardware (desk-only by default) ─────────────────────── */
  applyWallHangers(s, options, { part: board, x0: 0, x1: W, topY: H });

  /* ── Glue guides + raised title overlay ───────────────────────────────── */
  for (const guide of layout.guides) {
    s.engrave(board, `pc-guide-${guide.cx.toFixed(2)}-${guide.cy.toFixed(2)}`, circlePts(guide.cx, guide.cy, guide.r, 32));
  }

  /* ── Raised tokens (MDF) ──────────────────────────────────────────────── */
  const tokenZ = t / 2 + t / 2;
  const buildDisc = (id: string, cx: number, cy: number, label: string, kind: 'day' | 'month' | 'weekday') => {
    const part = makePart(id, `Calendar disc ${label}`, `قرص ${label}`, t, [circlePts(0, 0, discD / 2, 40)], [], {
      position: [0, 0, 0],
      rotation: [0, 0, 0],
    });
    const textSize = kind === 'day' ? discD * 0.5 : kind === 'weekday' ? discD * 0.44 : discD * 0.32;
    const labelBox = tokenLabelBox(discD);
    s.text(part, `${id}-label`, label, 0, 0, labelBox.w, labelBox.h, textSize);
    s.place(part, [0, 0], boardWorldPoint(cx, cy, tokenZ), boardRotation, [0, sinT, cosT]);
    s.add(part);
  };
  monthCentres.forEach((c, i) => buildDisc(`pc-month-${i + 1}`, c[0], c[1], labels.monthsShort[i], 'month'));
  dayCentres.forEach((c, i) => buildDisc(`pc-day-${i + 1}`, c[0], c[1], labels.days[i], 'day'));
  weekdayCentres.forEach((c, i) => buildDisc(`pc-weekday-${i}`, c[0], c[1], labels.weekdayInitials[i], 'weekday'));

  /* ── Three movable acrylic indicator rings (canonical: first token) ───── */
  const ringT = Math.max(1.5, Math.min(2.4, t * 0.8));
  for (const ring of layout.rings) {
    const part = makePart(
      ring.id,
      `Movable ${ring.slot} ring`,
      `حلقة ${ring.slot} المنزلقة`,
      ringT,
      [circlePts(0, 0, ring.outerD / 2, 48)],
      [hole(`${ring.id}-inner`, circlePts(0, 0, ring.innerD / 2, 48))],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    part.material = 'acrylic';
    const tw = ring.tokenWorld[0];
    s.place(part, [0, 0], [tw[0], tw[1], tw[2]], boardRotation, [0, sinT, cosT]);
    s.add(part);
  }

  /* ── Optional special-event highlight rings (birthdays / holidays) ────── */
  const eventCount = clamp(Math.trunc(options.specialEventDiscs ?? 0), 0, 3);
  const eventDayIndices = [0, 15, 30];
  for (let i = 0; i < eventCount; i++) {
    const idx = eventDayIndices[i];
    if (idx === undefined || idx >= dayCentres.length) continue;
    const c = dayCentres[idx];
    const eventRing = makePart(
      `pc-event-${i + 1}`,
      `Special event highlight ring ${i + 1}`,
      `حلقة مناسبة خاصة ${i + 1}`,
      Math.max(1.5, Math.min(2.2, t * 0.7)),
      [circlePts(0, 0, discD / 2 + ctx.ringClearance + 3.4, 44)],
      [hole(`pc-event-${i + 1}-inner`, circlePts(0, 0, discD / 2 + ctx.ringClearance, 44))],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    eventRing.material = 'acrylic';
    s.place(eventRing, [0, 0], boardWorldPoint(c[0], c[1], ringZ + 0.4), boardRotation, [0, sinT, cosT]);
    s.add(eventRing);
  }

  /* ── Raised acrylic script title inside the arch ──────────────────────── */
  const titleText = (options.title ?? '').trim() || (labels.locale === 'en' ? 'Calendar' : 'التقويم');
  const titleOutlines = textOutlines(titleText, 15);
  if (titleOutlines.outers.length > 0) {
    const fitted = fitTextOutlines(titleOutlines, 0, 0, W * 0.56, 16);
    const titlePart = makePart(
      'pc-title',
      'Raised arch title',
      'عنوان القوس البارز',
      2.2,
      fitted.outers.map((pts) => cleanPolygon(pts)),
      fitted.holes.map((pts, i) => hole(`pc-title-hole-${i}`, pts)),
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    titlePart.material = 'acrylic';
    s.place(titlePart, [0, 0], boardWorldPoint(W / 2, bodyH + archR * 0.52, t / 2 + 1.1), boardRotation, [0, sinT, cosT]);
    s.add(titlePart);
  }

  /* ── Self-locking horizontal X-cross stand (passes through the notch) ─── */
  const stand = makePart(
    'pc-stand-ledge',
    'Self-locking cross stand',
    'الحامل المتقاطع ذاتي القفل',
    t,
    [roundedRectPoints(-standW / 2, -standFront, standW, standFront + standRear, 6, 10)],
    [],
    { position: [0, 0, 0], rotation: [0, 0, 0] }
  );
  stand.meta = { source: 'perpetual-calendar', surfaceTone: 'walnut' };
  s.place(stand, [0, 0], [0, t / 2, 0], [-Math.PI / 2, 0, 0], [-1, 0, 0]);
  s.add(stand);

  /* ── SmartJoineryEngine: board notch ↔ stand (angled, self-locking) ───── */
  s.finalize();
  const shift = s.recenter();
  layout.originShift = shift;
  const boardMidZ = (y: number) => zBoard - (y - yAnchor) * Math.tan(theta);
  try {
    const pair = buildWorldMatingPair({
      id: 'pc-j-board-stand',
      type: 'angled',
      malePart: stand,
      femalePart: board,
      config: s.config,
      worldMatingPoint: [shift[0], t / 2 + shift[1], boardMidZ(t / 2) + shift[2]],
      nominalWidth: standW,
      maleDepth: t,
      femaleDepth: slotH,
      maleAxis: 'x',
      femaleAxis: 'y',
    });
    s.jointRecords.push(pair.record);
  } catch {
    /* unreachable */
  }

  attachJointRecords(s.parts, s.jointRecords);
  return { layout, parts: s.parts };
}

/* ══════════════════════════════════════════════════════════════════════════ */
/*  PRESET 7 — executive_rail_slider  «تقويم مكتبي تنفيذي بشرائح منزلقة + لوجو» */
/* ══════════════════════════════════════════════════════════════════════════ */

function buildExecutiveRailSlider(ctx: PresetContext): PresetResult {
  const { options, t, W, H, baseD, labels } = ctx;
  const s = ctx.session;
  const trackW = ctx.trackW;
  const theta = clamp(ctx.tilt || 14, 6, 26) * DEG;
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);
  const tau = t / cosT;
  const cy = (H - tau) / 2;
  const yAnchor = t + (t / 2) * sinT;
  const zBoard = 10;
  const boardRotation: [number, number, number] = [-theta, 0, 0];
  const boardPos: [number, number, number] = [0, yAnchor + cy * cosT, zBoard - cy * sinT];
  const plaqueWorldPoint = (lx: number, ly: number, lift = 0): [number, number, number] => {
    const p = rotateLocalToWorld([lx - W / 2, ly - cy, 0], boardRotation);
    return [p[0] + boardPos[0], p[1] + boardPos[1] + lift * sinT, p[2] + boardPos[2] + lift * cosT];
  };
  // Plaque MID-plane Z at a given world height (the only plane a joint record sees).
  const plaqueMidZ = (y: number) => zBoard - (y - yAnchor) * Math.tan(theta);

  /* ── Four rail rows: weekdays / days 1–16 / days 17–31 / months ───────── */
  const zoneLeft = 8;
  const zoneRight = W * 0.72;
  const x0 = zoneLeft + 6;
  const x1 = zoneRight - 8;
  const rowSlotY = [H - 17, H - 43, H - 69, H - 95];
  const labelOffset = -9.5;
  const rows: { id: string; keys: string[]; y: number }[] = [
    { id: 'weekday', keys: labels.weekdaysShort, y: rowSlotY[0] },
    { id: 'dayA', keys: labels.days.slice(0, 16), y: rowSlotY[1] },
    { id: 'dayB', keys: labels.days.slice(16, labels.dayCount), y: rowSlotY[2] },
    { id: 'month', keys: labels.monthsShort, y: rowSlotY[3] },
  ];
  const rowTokenX = (count: number): number[] =>
    Array.from({ length: count }, (_, i) => (count === 1 ? (x0 + x1) / 2 : x0 + ((x1 - x0) * i) / (count - 1)));

  const slotRowYs = rows.map((r) => r.y);
  // One prismatic hole through BOTH base layers must cover the tilted tab's
  // whole sweep: 2·t·tan(θ) of tilt across the stack plus the thickness
  // projection t/cos(θ).
  const zSlotPlaque = plaqueMidZ(t);
  const plaqueHoleLen = 2 * t * Math.tan(theta) + t / cosT + 0.1;
  const brandX = (zoneRight + W - 8) / 2;
  const charmT = 2.4;
  const neckD = trackW - 2 * ctx.trackClearance;
  const flangeW = trackW + 9;

  const layout: PerpetualCalendarLayout = {
    preset: 'executive_rail_slider',
    thickness: t,
    width: W,
    height: H,
    baseDepth: baseD,
    tiltAngleDeg: ctx.tilt,
    labels,
    tokens: [
      ...rows[0].keys.map((key, i) => ({
        id: `pc-weekday-${i}`,
        kind: 'weekday' as const,
        index: i,
        cx: rowTokenX(rows[0].keys.length)[i],
        cy: rows[0].y + labelOffset,
        size: 5,
        label: key,
      })),
      ...rows[3].keys.map((key, i) => ({
        id: `pc-month-${i + 1}`,
        kind: 'month' as const,
        index: i,
        cx: rowTokenX(rows[3].keys.length)[i],
        cy: rows[3].y + labelOffset,
        size: 5,
        label: key,
      })),
    ],
    rings: [],
    sliders: rows.map((row) => ({
      id: `pc-cursor-${row.id}`,
      slot: (row.id === 'weekday' ? 'weekday' : row.id === 'month' ? 'month' : 'day') as CalendarSliderSlot,
      indexOffset: row.id === 'dayB' ? 16 : 0,
      trackW,
      neckD,
      rearFlangeD: Math.max(trackW + 4, 16),
      perSideClearance: ctx.trackClearance,
      partIds: [`pc-cursor-${row.id}-front`, `pc-cursor-${row.id}-neck`, `pc-cursor-${row.id}-flange`],
      tokenIds: row.keys.map((_, i) => `pc-cursor-${row.id}-token-${i + 1}`),
      tokenWorld: rowTokenX(row.keys.length).map((x) => plaqueWorldPoint(x, row.y + labelOffset)),
      tokenRows: row.keys.map(() => 0),
    })),
    movers: [],
    plugs: [],
    tracks: slotRowYs.map((y, i) => ({
      id: `pc-track-${rows[i].id}`,
      width: trackW,
      rowCount: 1,
      rowY: [y],
      rowSpacing: 0,
      bridgeMm: 0,
      x0,
      x1,
    })),
    guides: [],
    boardTransform: { position: boardPos, rotation: boardRotation },
    originShift: [0, 0, 0],
    canonicalIndex: { month: 0, day: 0, weekday: 0 },
  };

  if (!ctx.geometry) return { layout, parts: [] };

  /* ── Angled plaque (290 × 125) with bottom tabs + 4 rail slots ────────── */
  const plaque = boardPart(
    'pc-plaque',
    'Executive calendar plaque',
    'لوحة التقويم التنفيذية',
    t,
    roundedRectPoints(0, 0, W, H, 9, 12),
    []
  );
  s.add(plaque);
  s.place(plaque, [W / 2, 0], [0, yAnchor, zBoard], boardRotation, [0, sinT, cosT]);

  const tabCentresX = tabCentres(W, s.config, Math.max(36, W * 0.16));
  const tabW = s.config.tabWidth;
  for (const cx of tabCentresX) {
    s.addTabPoly(plaque, tagPts(cx - tabW / 2, -tau, tabW, tau + 1));
  }

  /* ── Wall-hanging hardware (desk-only by default) ─────────────────────── */
  applyWallHangers(s, options, { part: plaque, x0: 0, x1: W, topY: H });

  /* ── Rail slots in the plaque + engraved labels under every rail ──────── */
  for (const row of rows) {
    s.hole(
      plaque,
      `pc-track-${row.id}`,
      capsulePts(x0 - trackW * 0.4, x1 + trackW * 0.4, row.y, trackW)
    );
    rowTokenX(row.keys.length).forEach((x, i) => {
      s.text(plaque, `pc-label-${row.id}-${i}`, row.keys[i], x, row.y + labelOffset, 12.4, 7.2, 4.9);
    });
  }
  // Engraved bezel frame line around the calendar zone.
  s.engrave(plaque, 'pc-bezel-line', roundedRectPoints(zoneLeft + 2, 6, zoneRight - zoneLeft - 2, H - 12, 6, 10));

  /* ── Branding zone: logo overlay, name / tagline, optional card slot ──── */
  const logoContours = normaliseContours(options.logoContours ?? [], { uprightY: true, centre: true });
  if (logoContours.length > 0) {
    const logoBox = contourBounds(logoContours);
    const logoScale = Math.min(52 / Math.max(logoBox.width, 1e-3), 40 / Math.max(logoBox.height, 1e-3));
    const logoPart = makePart(
      'pc-logo',
      'Company logo (raised acrylic)',
      'لوجو الشركة (أكريليك بارز)',
      2.0,
      logoContours.map((c) => cleanPolygon(c.map(([x, y]) => [x * logoScale, y * logoScale] as Point2D))),
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    logoPart.material = 'acrylic';
    s.place(logoPart, [0, 0], plaqueWorldPoint(brandX, H - 34, t / 2 + 1.0), boardRotation, [0, sinT, cosT]);
    s.add(logoPart);
  }
  const logoName = (options.logoName ?? '').trim();
  const logoTagline = (options.logoTagline ?? '').trim();
  if (logoName) {
    s.text(plaque, 'pc-logo-name', logoName, brandX, H - 58, W * 0.22, 9, 6.4);
  } else {
    s.text(plaque, 'pc-logo-name', labels.locale === 'en' ? 'YOUR LOGO' : 'لوجو الشركة', brandX, H - 58, W * 0.22, 9, 6.4);
  }
  if (logoTagline) {
    s.text(plaque, 'pc-logo-tagline', logoTagline, brandX, H - 70, W * 0.24, 7, 4.6);
  }
  if (options.includeCardSlot) {
    s.hole(plaque, 'pc-card-slot', roundedRectPoints(brandX - 30, H - 96, 60, 4, 2, 8));
  }

  /* ── Two-layer laminated base foot (290 × 90) ─────────────────────────── */
  const useBaseD = clamp(baseD || 90, 40, 160);
  const buildBasePlate = (id: string, name: string, nameAr: string, yCenter: number, layerIndex: number) => {
    const plate = makePart(
      id,
      name,
      nameAr,
      t,
      [roundedRectPoints(-W / 2, -useBaseD / 2, W, useBaseD, 6, 10)],
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    for (const cx of tabCentresX) {
      const lx = cx - W / 2;
      s.hole(plate, `${id}-slot-${layerIndex}-${cx.toFixed(2)}`, [
        [lx - tabW / 2, -t / 2],
        [lx + tabW / 2, -t / 2],
        [lx + tabW / 2, t / 2],
        [lx - tabW / 2, t / 2],
      ]);
    }
    s.place(plate, [0, 0], [0, yCenter, 0], [-Math.PI / 2, 0, 0], [0, 1, 0]);
    s.add(plate);
    return plate;
  };
  const baseBottom = buildBasePlate('pc-base-bottom', 'Executive foot — bottom layer', 'قاعدة تنفيذية — الطبقة السفلية', t / 2, 0);
  const baseTop = buildBasePlate('pc-base-top', 'Executive foot — top layer', 'قاعدة تنفيذية — الطبقة العلوية', t * 1.5, 1);

  /* ── Rear interlocking L-stand: riser + two gussets ───────────────────── */
  const riserZ = -useBaseD * 0.26;
  const riserH = clamp(H * 0.56, 40, 90);
  const riser = makePart(
    'pc-stand-riser',
    'Rear L-stand riser',
    'قائم الحامل الخلفي',
    t,
    [roundedRectPoints(0, 0, W, riserH, 6, 10)],
    [],
    { position: [0, 0, 0], rotation: [0, 0, 0] }
  );
  riser.meta = { source: 'perpetual-calendar', surfaceTone: 'walnut' };
  s.add(riser);
  s.place(riser, [W / 2, 0], [0, t, riserZ], [0, 0, 0], [0, 0, -1]);
  const riserTabXs = [-W * 0.28, 0, W * 0.28];
  for (const rx of riserTabXs) {
    s.addTabPoly(riser, tagPts(rx + W / 2 - tabW / 2, -t, tabW, t + 1));
    s.hole(baseTop, `pc-base-riser-slot-${rx.toFixed(1)}`, [
      [rx - tabW / 2, -riserZ - t / 2],
      [rx + tabW / 2, -riserZ - t / 2],
      [rx + tabW / 2, -riserZ + t / 2],
      [rx - tabW / 2, -riserZ + t / 2],
    ]);
  }

  const gussetX = [-W * 0.42, W * 0.42];
  const gusset = gussetX.map((gx, idx) => {
    const part = makePart(
      `pc-stand-gusset-${idx === 0 ? 'l' : 'r'}`,
      `Side gusset (${idx === 0 ? 'left' : 'right'})`,
      `دعامة جانبية (${idx === 0 ? 'يسار' : 'يمين'})`,
      t,
      [cleanPolygon([
        [useBaseD * 0.34, t],
        [-useBaseD * 0.3, t],
        [riserZ, t + riserH * 0.62],
      ])],
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    part.meta = { source: 'perpetual-calendar', surfaceTone: 'walnut' };
    for (const zTab of [useBaseD * 0.2, riserZ + 6]) {
      s.addTabPoly(part, tagPtsStrict(zTab - tabW / 2, 0, tabW, t + 1));
      s.hole(baseTop, `pc-base-gusset-${idx}-slot-${zTab.toFixed(1)}`, [
        [gx - t / 2, -zTab - tabW / 2],
        [gx + t / 2, -zTab - tabW / 2],
        [gx + t / 2, -zTab + tabW / 2],
        [gx - t / 2, -zTab + tabW / 2],
      ]);
    }
    s.place(part, [0, 0], [gx, 0, 0], [0, -Math.PI / 2, 0], [idx === 0 ? -1 : 1, 0, 0]);
    s.add(part);
    return part;
  });

  /* ── Backer + spacer layers behind the calendar zone (captive channels) ─ */
  const backW = zoneRight - zoneLeft - 4;
  const backH = H - 12;
  const backer = makePart(
    'pc-backer',
    'Walnut contrast backer',
    'لوح خلفي بلون الجوز',
    t,
    [roundedRectPoints(0, 0, backW, backH, 6, 10)],
    [],
    { position: [0, 0, 0], rotation: [0, 0, 0] }
  );
  backer.meta = { source: 'perpetual-calendar', surfaceTone: 'walnut' };
  const spacer = makePart(
    'pc-spacer',
    'Cursor channel spacer',
    'طبقة قنوات المؤشرات',
    t,
    [roundedRectPoints(0, 0, backW - 6, backH - 6, 5, 10)],
    [],
    { position: [0, 0, 0], rotation: [0, 0, 0] }
  );
  spacer.meta = { source: 'perpetual-calendar', surfaceTone: 'walnut' };
  s.add(backer);
  s.add(spacer);
  const zoneLeftEdge = zoneLeft + 2;
  const zoneBottomEdge = 6;
  const spacerLeft = zoneLeftEdge + 3;
  const spacerBottom = zoneBottomEdge + 3;
  const backW2 = backW - 6;
  const backH2 = backH - 6;
  // Channels in the spacer (wider than the plaque slots so flanges travel).
  for (const row of rows) {
    const channelPoly = capsulePts(
      x0 - spacerLeft - trackW * 0.4 - 3,
      x1 - spacerLeft + trackW * 0.4 + 3,
      row.y - spacerBottom,
      trackW + 6
    );
    spacer.contours.push(hole(`pc-spacer-channel-${row.id}`, channelPoly));
    s.recompute(spacer);
  }

  /* ── Four captive window cursors (front frame + neck + rear flange) ───── */
  const cursorFrames: [string, number, number][] = [];
  rows.forEach((row, rowIndex) => {
    const count = row.keys.length;
    const xs = rowTokenX(count);
    const x = xs[0];
    const frontFrame = makePart(
      `pc-cursor-${row.id}-front`,
      `Cursor frame (${row.id})`,
      `إطار المؤشر (${row.id})`,
      charmT,
      [roundedRectPoints(-10.5, -6.5, 21, 13, 2.6, 8)],
      [hole(`pc-cursor-${row.id}-window`, roundedRectPoints(-6, -3.4, 12, 6.8, 1.6, 8))],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    frontFrame.material = 'acrylic';
    const cursorNeck = makePart(
      `pc-cursor-${row.id}-neck`,
      `Cursor neck (${row.id})`,
      `رقبة المؤشر (${row.id})`,
      t,
      [tagPts(-neckD / 2, -neckD / 2, neckD, neckD)],
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    const cursorFlange = makePart(
      `pc-cursor-${row.id}-flange`,
      `Cursor rear flange (${row.id})`,
      `قرص تثبيت المؤشر (${row.id})`,
      t,
      [roundedRectPoints(-flangeW / 2, -8, flangeW, 16, 4, 8)],
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0] }
    );
    const labelY = row.y + labelOffset;
    s.place(frontFrame, [0, 0], plaqueWorldPoint(x, labelY, t / 2 + charmT / 2), boardRotation, [0, sinT, cosT]);
    s.place(cursorNeck, [0, 0], plaqueWorldPoint(x, row.y, 0), boardRotation, [0, sinT, cosT]);
    s.place(cursorFlange, [0, 0], plaqueWorldPoint(x, row.y, -t), boardRotation, [0, sinT, cosT]);
    s.add(frontFrame);
    s.add(cursorNeck);
    s.add(cursorFlange);
    cursorFrames.push([row.id, x, rowIndex]);
  });
  void cursorFrames;

  /* ── Backer / spacer placement (parallel to the plaque) ───────────────── */
  s.place(
    backer,
    [backW / 2, backH / 2],
    plaqueWorldPoint(zoneLeftEdge + backW / 2, zoneBottomEdge + backH / 2, -2 * t),
    boardRotation,
    [0, sinT, cosT]
  );
  s.place(
    spacer,
    [backW2 / 2, backH2 / 2],
    plaqueWorldPoint(spacerLeft + backW2 / 2, spacerBottom + backH2 / 2, -t),
    boardRotation,
    [0, sinT, cosT]
  );

  /* ── SmartJoineryEngine records ───────────────────────────────────────── */
  s.finalize();
  const shift = s.recenter();
  layout.originShift = shift;
  const shiftPoint = (p: [number, number, number]): [number, number, number] => [
    p[0] + shift[0],
    p[1] + shift[1],
    p[2] + shift[2],
  ];

  for (const cx of tabCentresX) {
    const worldX = cx - W / 2;
    for (const [layerIndex, female, layerY] of [
      [0, baseBottom, t * 0.5],
      [1, baseTop, t * 1.5],
    ] as [number, Part2D, number][]) {
      try {
        const pair = buildWorldMatingPair({
          id: `pc-j-plaque-base-${layerIndex}-${worldX.toFixed(2)}`,
          type: 'angled',
          malePart: plaque,
          femalePart: female,
          config: s.config,
          worldMatingPoint: shiftPoint([worldX, layerY, plaqueMidZ(layerY)]),
          nominalWidth: tabW,
          maleDepth: tau,
          femaleDepth: t / cosT + 0.1,
          maleAxis: 'x',
          femaleAxis: 'x',
        });
        s.jointRecords.push(pair.record);
      } catch {
        /* unreachable */
      }
    }
  }
  for (const rx of riserTabXs) {
    for (const [layerIndex, female, layerY] of [
      [0, baseBottom, t * 0.5],
      [1, baseTop, t * 1.5],
    ] as [number, Part2D, number][]) {
      try {
        const pair = buildWorldMatingPair({
          id: `pc-j-riser-base-${layerIndex}-${rx.toFixed(1)}`,
          type: 'finger',
          malePart: riser,
          femalePart: female,
          config: s.config,
          worldMatingPoint: shiftPoint([rx, layerY, riserZ]),
          nominalWidth: tabW,
          maleDepth: t,
          femaleDepth: t,
          maleAxis: 'x',
          femaleAxis: 'x',
        });
        s.jointRecords.push(pair.record);
      } catch {
        /* unreachable */
      }
    }
  }
  gussetX.forEach((gx, idx) => {
    for (const zTab of [useBaseD * 0.2, riserZ + 6]) {
      for (const [layerIndex, female, layerY] of [
        [0, baseBottom, t * 0.5],
        [1, baseTop, t * 1.5],
      ] as [number, Part2D, number][]) {
        try {
          const pair = buildWorldMatingPair({
            id: `pc-j-gusset-${idx}-base-${layerIndex}-${zTab.toFixed(1)}`,
            type: 'finger',
            malePart: gusset[idx],
            femalePart: female,
            config: s.config,
            worldMatingPoint: shiftPoint([gx, layerY, zTab]),
            nominalWidth: tabW,
            maleDepth: t,
            femaleDepth: t,
            maleAxis: 'x',
            femaleAxis: 'y',
          });
          s.jointRecords.push(pair.record);
        } catch {
          /* unreachable */
        }
      }
    }
  });
  // The plaque is fully locked by its own bottom tenons; the rear riser is a
  // gravity stop (its top edge backs the tilted plaque) and carries its own
  // tenons, so no extra seam record is invented here.

  attachJointRecords(s.parts, s.jointRecords);
  return { layout, parts: s.parts };
}

/** Rect helper used by the gusset tabs (local frame x = world Z). */
function tagPtsStrict(x: number, y: number, w: number, h: number): Point2D[] {
  return [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ];
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Dispatch                                                                  */
/* ────────────────────────────────────────────────────────────────────────── */

function buildPreset(preset: PerpetualCalendarPresetId, ctx: PresetContext): PresetResult {
  switch (preset) {
    case 'arch_rainbow_rings':
      return buildArchRainbowRings(ctx);
    case 'desk_serpentine_slider':
      return buildDeskSerpentineSlider(ctx);
    case 'wall_serpentine_pills':
      return buildWallSerpentinePills(ctx);
    case 'honeycomb_wedge':
      return buildHoneycombWedge(ctx);
    case 'modern_cord_slider':
      return buildModernCordSlider(ctx);
    case 'arch_cross_stand':
      return buildArchCrossStand(ctx);
    case 'executive_rail_slider':
      return buildExecutiveRailSlider(ctx);
    default:
      return buildArchRainbowRings(ctx);
  }
}

interface ResolvedOptions {
  preset: PerpetualCalendarPresetId;
  t: number;
  W: number;
  H: number;
  baseD: number;
  tilt: number;
  config: JoineryConfig;
  labels: CalendarLabelSet;
  options: PerpetualCalendarOptions;
}

function resolveCalendarOptions(
  options: PerpetualCalendarOptions,
  joineryOverride?: JoineryConfig | null
): ResolvedOptions {
  const preset = options.preset ?? 'arch_rainbow_rings';
  const presetDefaults = PERPETUAL_CALENDAR_PRESETS[preset]?.defaults ?? {};
  const merged: PerpetualCalendarOptions = { ...PERPETUAL_CALENDAR_DEFAULTS, ...presetDefaults, ...options };
  const t = clamp(merged.thickness ?? 2.6, 2.0, 6.0);
  const W = clamp(merged.width ?? 210, 90, 460);
  const H = clamp(merged.height ?? 275, 80, 460);
  const baseD = clamp(merged.baseDepth ?? 90, 0, 260);
  const tilt = clamp(merged.tiltAngleDeg ?? 0, 0, 40);
  const config = resolveJoineryConfig({
    joinery: merged.joinery ?? joineryOverride ?? undefined,
    thickness: t,
    fingerWidth: 12,
    clearance: 0,
    kerf: 0,
  });
  const labels = buildCalendarLabels({
    calendarLocale: merged.calendarLocale,
    weekStartsOn: merged.weekStartsOn,
    numeralStyle: merged.numeralStyle,
    hijriDayCount: merged.hijriDayCount,
  });  return { preset, t, W, H, baseD, tilt, config, labels, options: merged };
}

function createContext(
  resolved: ResolvedOptions,
  geometry: boolean
): PresetContext {
  const { t, options } = resolved;
  return {
    options,
    t,
    W: resolved.W,
    H: resolved.H,
    baseD: resolved.baseD,
    tilt: resolved.tilt,
    labels: resolved.labels,
    config: resolved.config,
    ringClearance: clamp(options.ringClearanceMm ?? 0.5, 0.2, 2.5),
    trackClearance: clamp(options.trackClearanceMm ?? 0.6, 0.2, 2.5),
    ringRim: clamp(options.ringRimWidthMm ?? 3.5, 2, 8),
    trackW: clamp(options.trackWidthMm ?? 12, 9, 20),
    geometry,
    session: createSession(t, resolved.config),
  };
}

/** Pure layout solve — no cut geometry, no text vectorisation. */
export function perpetualCalendarLayout(options: PerpetualCalendarOptions = {}): PerpetualCalendarLayout {
  const resolved = resolveCalendarOptions(options);
  const ctx = createContext(resolved, false);
  return buildPreset(resolved.preset, ctx).layout;
}

/** Mechanism audit consumed by the CLI verification gate. */
export function perpetualCalendarAudit(options: PerpetualCalendarOptions = {}): PerpetualCalendarAudit {
  const layout = perpetualCalendarLayout(options);
  const rings = layout.rings.map((ring) => ({
    id: ring.id,
    slot: ring.slot,
    tokenD: ring.tokenD,
    innerD: ring.innerD,
    outerD: ring.outerD,
    rim: ring.rim,
    radialClearance: ring.radialClearance,
    passesClearance: ring.innerD >= ring.tokenD + 0.8 - 1e-9,
  }));
  const sliders = layout.sliders.map((slider) => ({
    id: slider.id,
    slot: slider.slot,
    trackW: slider.trackW,
    neckD: slider.neckD,
    rearFlangeD: slider.rearFlangeD,
    perSideClearance: slider.perSideClearance,
    neckPasses: slider.neckD <= slider.trackW - 0.8 + 1e-9,
    flangePasses: slider.rearFlangeD >= slider.trackW + 3.0 - 1e-9,
  }));
  const plugs = (layout.plugs ?? []).map((plug) => ({
    id: plug.id,
    plugD: plug.plugD,
    socketD: plug.socketD,
    radialClearance: plug.radialClearance,
    passesClearance: plug.socketD >= plug.plugD + 0.8 - 1e-9,
  }));
  return {
    preset: layout.preset,
    labels: layout.labels,
    dayCount: layout.labels.dayCount,
    monthCount: layout.labels.monthsShort.length,
    weekdayCount: layout.labels.weekdaysShort.length,
    rings,
    sliders,
    plugs,
    tracks: layout.tracks,
    guides: layout.guides.length,
    tokenCount: layout.tokens.length,
  };
}

/**
 * PREVIEW-ONLY moves (assembly-space translations, mm) that slide every movable
 * ring / captive slider from its canonical pose to the requested date.
 */
export function perpetualCalendarPreviewMoves(
  options: PerpetualCalendarOptions = {},
  preview: Partial<PerpetualCalendarPreview> = {}
): Record<string, CalendarPartMove> {
  const layout = perpetualCalendarLayout(options);
  const moves: Record<string, CalendarPartMove> = {};
  const clampIndex = (value: number | undefined, max: number, fallback = 0): number => {
    if (!Number.isFinite(value as number)) return fallback;
    return Math.min(max, Math.max(0, Math.trunc(value as number)));
  };
  const target: Record<CalendarRingSlot | CalendarSliderSlot, number> = {
    month: clampIndex((preview.month ?? 1) - 1, layout.labels.monthsShort.length - 1),
    day: clampIndex((preview.day ?? 1) - 1, layout.labels.dayCount - 1),
    weekday: clampIndex(preview.weekday ?? 0, 6),
    pill: clampIndex(preview.weekday ?? 0, 6),
    hex: clampIndex(preview.weekday ?? 0, 6),
  };
  const deltaFor = (tokenWorld: [number, number, number][], index: number): [number, number, number] => {
    const from = tokenWorld[0] ?? [0, 0, 0];
    const to = tokenWorld[index] ?? from;
    return [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  };
  for (const ring of layout.rings) {
    moves[ring.id] = { translate: deltaFor(ring.tokenWorld, target[ring.slot]) };
  }
  for (const slider of layout.sliders) {
    const offset = slider.indexOffset ?? 0;
    const raw = target[slider.slot] - offset;
    const index = Math.min(slider.tokenWorld.length - 1, Math.max(0, raw));
    const translate = deltaFor(slider.tokenWorld, index);
    for (const partId of slider.partIds) moves[partId] = { translate };
  }
  for (const mover of layout.movers ?? []) {
    const translate = deltaFor(mover.tokenWorld, target[mover.slot]);
    for (const partId of mover.partIds) moves[partId] = { translate };
  }
  return moves;
}

/** Parse a calendar token part id → its kind/index (for 3D click-to-pick). */
export function parseCalendarTokenPartId(
  partId: string
): { kind: 'day' | 'month' | 'weekday'; index: number } | null {
  const match = /^pc-(day|month|weekday)-(\d+)$/.exec(partId);
  if (!match) return null;
  const index = Number(match[2]) - (match[1] === 'weekday' ? 0 : 1);
  if (!Number.isFinite(index) || index < 0) return null;
  return { kind: match[1] as 'day' | 'month' | 'weekday', index };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Entry point                                                               */
/* ────────────────────────────────────────────────────────────────────────── */

export function perpetualCalendarGenerator(
  options: PerpetualCalendarOptions = {},
  joineryOverride?: JoineryConfig | null
): Part2D[] {
  const resolved = resolveCalendarOptions(options, joineryOverride);
  const ctx = createContext(resolved, true);
  return buildPreset(resolved.preset, ctx).parts;
}
