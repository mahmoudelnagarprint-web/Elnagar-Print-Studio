/**
 * Elnagar Print Laser Studio - Generator Registry
 * Single source of truth for all parametric generators.
 * Maps GeneratorType -> generate function.
 */

import type { Part2D } from '../engine-2d/types';
import type { JoineryConfig } from '../engine-2d/joinery-engine';
import { boxGenerator } from './box-generator';
import { dividersGenerator } from './dividers-generator';
import { lettersGenerator } from './letters-generator';
import { roundedGenerator } from './rounded-generator';
import { trapezoidalGenerator } from './trapezoidal-generator';
import { slidingLidGenerator } from './sliding-lid-generator';
import { buildHingeBox } from './hinge-box';
import { cajoneraGenerator } from './cajonera-generator';
import { hexagonalGenerator } from './hexagonal-generator';
import { flexBoxGenerator } from './flex-box-generator';
import { shape2boxGenerator, type Shape2BoxOptions } from '../engine-2d/generators/shape2box';
import {
  quadLanternGenerator,
  type QuadLanternOptions
} from '../engine-2d/generators/quad-lantern';
import {
  collageFrameGenerator,
  type CollageFrameSpec
} from '../engine-2d/generators/collage-frame';
import {
  deskOrganizerGenerator,
  type DeskOrganizerOptions
} from '../engine-2d/generators/desk-organizer';
import {
  servingTrayGenerator,
  type ServingTrayOptions
} from '../engine-2d/generators/serving-tray';
import {
  giftBoxGenerator,
  type GiftBoxOptions
} from '../engine-2d/generators/gift-box';
import {
  ramadanCrescentGenerator,
  type RamadanCrescentOptions
} from '../engine-2d/generators/ramadan-crescent';
import {
  kitchenTowelGenerator,
  type KitchenTowelOptions
} from '../engine-2d/generators/kitchen-towel-organizer';
import {
  perpetualCalendarGenerator,
  type PerpetualCalendarOptions
} from '../engine-2d/generators/perpetual-calendar';
import {
  houseGiftBoxGenerator,
  type HouseGiftBoxOptions
} from '../engine-2d/generators/house-gift-box';

export type GeneratorType =
  | 'box'
  | 'dividers'
  | 'letters'
  | 'rounded'
  | 'trapezoidal'
  | 'sliding'
  | 'eye_hinge'
  | 'cajonera'
  | 'hexagonal'
  | 'integrated_hinge'
  | 'flex_box'
  | 'shape2box'
  | 'quad-lantern'
  | 'collage-frame'
  | 'serving-tray'
  | 'desk-organizer'
  | 'gift-box'
  | 'ramadan-crescent'
  | 'kitchen-towel'
  | 'perpetual-calendar'
  | 'house-box';

export interface GeneratorParams {
  width: number;
  depth: number;
  height: number;
  thickness: number;
  fingerWidth: number;
  /** 0 / undefined = derive the count from the tab width. */
  fingerCount?: number;
  clearance: number;
  /**
   * SmartJoineryEngine live configuration (`محرك التعشيق الذكي`).
   * When present it is the AUTHORITATIVE source for tab distribution and fit
   * clearance on every native generator; the legacy fingerWidth / fingerCount /
   * clearance fields are only used when this block is absent (CLI/legacy path).
   */
  joinery?: Partial<JoineryConfig>;
  /**
   * GLOBAL drawer clearance control (mm per side, 0.5–2.5, default 1.0).
   * This is a MOVING clearance for sliding drawers only — it is never routed
   * into any fixed wood-to-wood joint.
   */
  drawerClearanceMm?: number;
  hasLid: boolean;
  gridRows: number;
  gridCols: number;
  letterText: string;
  loadedFont?: unknown; // opentype.Font — typed loosely to avoid engine-2d coupling
  /**
   * Shape2Box only: silhouette + construction mode. The studio passes the
   * active shape library selection through here (width/height/thickness/hasLid
   * come from the standard params).
   */
  shape2box?: Omit<Shape2BoxOptions, 'width' | 'height' | 'thickness' | 'hasLid'>;
  /**
   * QuadLantern only: the lantern's own parametric dimensions. The global
   * `thickness` is passed through separately.
   */
  quadLantern?: Omit<QuadLanternOptions, 'thickness'>;
  /**
   * CollageFrame only: the complete tableau specification (photo frames,
   * welded text/artwork, outer shell, back layer, mounting style).
   */
  collageFrame?: CollageFrameSpec;
  /**
   * DeskOrganizer only: the organizer's own parametric dimensions. Width /
   * depth / height come from this block (the organizer is not a box), while
   * the global `thickness` is still passed through the generator path.
   */
  deskOrganizer?: DeskOrganizerUiOptions;
  /**
   * ServingTray only: the tray's own parametric dimensions. The global
   * `thickness` is passed through separately.
   */
  servingTray?: Omit<ServingTrayOptions, 'thickness'>;
  /** GiftBox only: the luxury box's complete parametric specification. */
  giftBox?: Omit<GiftBoxOptions, 'thickness'>;
  /**
   * RamadanCrescent only: the crescent / rotating lantern studio spec.
   * Width / depth / base height default from the global params when omitted.
   */
  ramadanCrescent?: Omit<RamadanCrescentOptions, 'thickness'>;
  /**
   * KitchenTowelOrganizer only: the complete roll / shelf / basket / drawer
   * studio spec. Thickness is passed through the global parameter.
   */
  kitchenTowel?: Omit<KitchenTowelOptions, 'thickness' | 'joinery'>;
  /**
   * PerpetualCalendar only: the complete calendar studio spec (preset, board /
   * stand dimensions, language, shapes and uploaded SVG artwork). Thickness is
   * passed through the global parameter, joinery from the shared engine block.
   */
  perpetualCalendar?: Omit<PerpetualCalendarOptions, 'thickness' | 'joinery'>;
  /**
   * HouseGiftBox only: the complete cottage / lamp spec (preset, dimensions,
   * roof pitch, windows, latch, LED mount, roof photo, decor). Thickness and
   * the live joinery block are passed through the global parameters.
   */
  houseBox?: Omit<HouseGiftBoxOptions, 'thickness' | 'joinery'>;
}

export type GeneratorFn = (params: GeneratorParams) => Part2D[];

/** DeskOrganizer option block as carried through the registry. */
export type DeskOrganizerUiOptions = Omit<DeskOrganizerOptions, 'thickness'>;

/**
 * Generator types whose geometry genuinely contains a removable top lid.
 * `sliding` has an integral sliding lid and `letters` has no lid at all, so
 * neither exposes the viewport Lid / No Lid toggle.
 */
export const lidCapableTypes: readonly GeneratorType[] = [
  'box',
  'dividers',
  'rounded',
  'trapezoidal',
  'eye_hinge',
  'integrated_hinge',
  'cajonera',
  'hexagonal',
  'flex_box',
  'shape2box',
];

export function supportsLidToggle(type: GeneratorType): boolean {
  return lidCapableTypes.includes(type);
}

export const generatorMap: Record<GeneratorType, GeneratorFn> = {
  box: boxGenerator,
  dividers: dividersGenerator,
  letters: lettersGenerator,
  rounded: roundedGenerator,
  trapezoidal: trapezoidalGenerator,
  sliding: slidingLidGenerator,
  eye_hinge: (params) => buildHingeBox(params, 'eye'),
  cajonera: cajoneraGenerator,
  hexagonal: hexagonalGenerator,
  integrated_hinge: (params) => buildHingeBox(params, 'finger'),
  flex_box: flexBoxGenerator,
  shape2box: (params) =>
    shape2boxGenerator({
      ...(params.shape2box ?? {}),
      points: params.shape2box?.points ?? [],
      width: params.width,
      height: params.height,
      thickness: params.thickness,
      hasLid: params.hasLid,
      // Live SmartJoineryEngine contract: when present it is authoritative for
      // tab distribution / margins / gap ratio on every silhouette wall.
      ...(params.joinery ? { joinery: params.joinery } : {}),
      // Global Joints controls drive Shape2Box tabs/slots too (manual count
      // wins; otherwise the tab width fixes the count).
      tabWidth: params.shape2box?.tabWidth ?? params.fingerWidth,
      fingerCount: params.shape2box?.fingerCount ?? params.fingerCount,
    }),
  'desk-organizer': (params) =>
    deskOrganizerGenerator({
      width: 340,
      depth: 245,
      height: 280,
      ...(params.deskOrganizer ?? {}),
      thickness: params.thickness,
      ...(params.drawerClearanceMm !== undefined
        ? { drawerSideClearance: params.drawerClearanceMm }
        : {}),
      ...(params.joinery ? { joinery: params.joinery } : {}),
    }),
  'collage-frame': (params) =>
    collageFrameGenerator({
      ...(params.collageFrame ?? {}),
      thickness: params.thickness,
      ...(params.joinery ? { joinery: params.joinery } : {}),
    }),
  'quad-lantern': (params) =>
    quadLanternGenerator({
      ...(params.quadLantern ?? {
        sideCount: 4,
        totalHeight: 240,
        baseBottomDiameter: 105,
        waistDiameter: 82,
        crownDiameter: 126,
        domeTopDiameter: 54,
        skirtRatio: 0.22,
        bodyRatio: 0.52,
        domeRatio: 0.26,
        cutoutStyle: 'classic_ramadan' as const,
        crownStyle: 'ogee' as const,
        includeHangingRing: true,
        includeTopCap: true,
        includeLEDOpening: true,
      }),
      thickness: params.thickness,
      ...(params.joinery ? { joinery: params.joinery } : {}),
    }),
  'gift-box': (params) =>
    giftBoxGenerator(
      {
        ...(params.giftBox ?? {}),
        thickness: params.thickness,
        ...(params.drawerClearanceMm !== undefined &&
        params.giftBox?.drawerSideClearance === undefined
          ? { drawerSideClearance: params.drawerClearanceMm }
          : {}),
      },
      params.joinery ?? undefined
    ),
  'kitchen-towel': (params) =>
    kitchenTowelGenerator(
      {
        ...(params.kitchenTowel ?? {}),
        thickness: params.thickness,
        ...(params.drawerClearanceMm !== undefined &&
        params.kitchenTowel?.drawerSideClearance === undefined
          ? { drawerSideClearance: params.drawerClearanceMm }
          : {}),
      }
    ),
  'ramadan-crescent': (params) =>
    ramadanCrescentGenerator({
      width: params.width,
      depth: params.depth,
      totalHeight: params.height,
      ...(params.ramadanCrescent ?? {}),
      thickness: params.thickness,
      ...(params.drawerClearanceMm !== undefined &&
      params.ramadanCrescent?.drawerSideClearance === undefined
        ? { drawerSideClearance: params.drawerClearanceMm }
        : {}),
      ...(params.joinery ? { joinery: params.joinery } : {}),
    }),
  'serving-tray': (params) =>
    servingTrayGenerator({
      width: params.width,
      depth: params.depth,
      height: params.height,
      ...(params.servingTray ?? {}),
      thickness: params.thickness,
      ...(params.drawerClearanceMm !== undefined
        ? { drawerSideClearance: params.drawerClearanceMm }
        : {}),
      ...(params.joinery ? { joinery: params.joinery } : {}),
    }),
  'perpetual-calendar': (params) =>
    perpetualCalendarGenerator({
      ...(params.perpetualCalendar ?? {}),
      thickness: params.thickness,
      ...(params.joinery ? { joinery: params.joinery } : {}),
    }),
  'house-box': (params) =>
    houseGiftBoxGenerator({
      ...(params.houseBox ?? {}),
      thickness: params.thickness,
      ...(params.joinery ? { joinery: params.joinery } : {}),
    }),
};

export const generatorLabels: Record<GeneratorType, { en: string; ar: string }> = {
  box: { en: '📦 Standard Box', ar: 'صندوق قياسي بتعشيق' },
  dividers: { en: '🗄️ Grid Compartments', ar: 'منظم وقواطع شبكية' },
  letters: { en: '🔤 3D Channel Letter', ar: 'حروف وشعارات مجسمة 3D' },
  rounded: { en: '🔘 Rounded Corner Box', ar: 'صندوق بأركان مدورة' },
  trapezoidal: { en: '📐 Trapezoidal (Tapered) Box', ar: 'صندوق مُنحرم (مائل)' },
  sliding: { en: '🎚️ Sliding Lid Box', ar: 'صندوق بالغطاء المنزلق' },
  eye_hinge: { en: '🔩 Eye Hinge Box', ar: 'صندوق بمفصلات العين' },
  cajonera: { en: '🚪 Cajonera Drawer Box', ar: 'درج صناديق (Cajonera)' },
  hexagonal: { en: '⬡ Hexagonal Six-Sided Box', ar: 'صندوق مسدس (ستة جوانب)' },
  integrated_hinge: { en: '🔗 Integrated Finger-Hinge Box', ar: 'صندوق بمفصل أصابع متكامل' },
  flex_box: { en: '🪜 Flex Box (Living Hinge)', ar: 'صندوق مرن (مفصل حي)' },
  shape2box: { en: '🎁 Shape2Box — Free Shape Box', ar: 'مولد الصناديق الحرة (Shape2Box)' },
  'quad-lantern': {
    en: '🏮 Ramadan Lantern (4–6 Sides)',
    ar: 'مولد الفانوس (رباعي / سداسي)'
  },
  'collage-frame': {
    en: '🖼️ Photo Collage & Wall Tableau',
    ar: 'مولد البراويز والتابلوهات'
  },
  'desk-organizer': {
    en: '🗃️ Modular Desk & File Organizer',
    ar: 'مولد منظم المكتب والملفات'
  },
  'serving-tray': {
    en: '🍽️ Serving & Hospitality Tray',
    ar: 'مولد صينية التقديم والضيافة'
  },
  'gift-box': {
    en: '🎁 Luxury Gift & Happiness Box',
    ar: 'مولد بوكس السعادة والهدايا'
  },
  'ramadan-crescent': {
    en: '🌙 Ramadan Crescent & Rotating Lantern',
    ar: 'مولد هلال رمضان والفانوس الدوّار'
  },
  'kitchen-towel': {
    en: '🧻 Kitchen Paper Towel & Spice Organizer',
    ar: 'مولد حامل مناديل المطبخ ومنظم التوابل'
  },
  'perpetual-calendar': {
    en: '📅 Perpetual Wooden Calendar',
    ar: 'مولد التقويم الخشبي الدائم'
  },
  'house-box': {
    en: '🏠 Wooden House Gift Box & Lamp',
    ar: 'مولد بوكس وأباجورة البيت الخشبي'
  },
};
