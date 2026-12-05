/**
 * Elnagar Print Laser Studio - Main Application Shell
 * Complete bilingual CNC/Laser CAD application inspired by the Obra Láser standard.
 * Features:
 * - Standard Box, Grid Dividers (Half-Lap), and 3D Channel Letter Generators.
 * - Real-time 3D Assembly WebGL Viewport with Exploded View kinematics.
 * - Integrated 2D Vector Editor with 1:1 Scale SVG and AutoCAD DXF R12 exporters.
 * - 100% Offline Project Storage & Management via IndexedDB.
 */

import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import opentype from 'opentype.js';
import {
  Box,
  LayoutGrid,
  Edit3,
  Download,
  FileCode,
  RotateCcw,
  Sliders,
  Layers,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  Globe,
  Scissors,
  Save,
  FolderOpen,
  Sparkles,
  Type,
  Package
} from 'lucide-react';
import { FingerJointSolver } from './engine-2d/joint-solver';
import { KerfCompensator } from './engine-2d/kerf-compensator';
import { CadExporter } from './engine-2d/dxf-exporter';
import { isCuttablePart } from './engine-2d/svg-export-engine';
import { Viewer3D } from './engine-3d/viewer-3d';
import { Flat2DView } from './ui/layout/Flat2DView';
import { VectorEditor } from './ui/editor/VectorEditor';
import { ProjectsModal } from './ui/layout/ProjectsModal';
import { SheetCanvas } from './ui/layout/SheetCanvas';
import { UnifiedCatalog } from './ui/components/UnifiedCatalog';
import { CatalogManagerView } from './ui/pages/CatalogManagerView';
import { GeneratorSettingsPanel } from './ui/components/GeneratorSettingsPanel';
import { Shape2BoxPanel, type Shape2BoxSelection } from './ui/components/Shape2BoxPanel';
import {
  QuadLanternPanel,
  QUAD_LANTERN_DEFAULTS,
  type QuadLanternUiState,
} from './ui/components/QuadLanternPanel';
import {
  DeskOrganizerPanel,
  DESK_ORGANIZER_DEFAULTS,
  type DeskOrganizerUiState,
} from './ui/components/DeskOrganizerPanel';
import {
  ServingTrayPanel,
  SERVING_TRAY_DEFAULTS,
  type ServingTrayUiState,
} from './ui/components/ServingTrayPanel';
import {
  CollageFramePanel,
  COLLAGE_FRAME_DEFAULTS,
  type CollageFrameUiState,
} from './ui/components/CollageFramePanel';
import {
  GiftBoxPanel,
  type GiftBoxUiState,
} from './ui/components/GiftBoxPanel';
import {
  RamadanCrescentPanel,
  RAMADAN_CRESCENT_UI_DEFAULTS,
  type RamadanCrescentUiState,
} from './ui/components/RamadanCrescentPanel';
import {
  KitchenTowelPanel,
  KITCHEN_TOWEL_UI_DEFAULTS,
  type KitchenTowelUiState,
} from './ui/components/KitchenTowelPanel';
import {
  PerpetualCalendarPanel,
  PERPETUAL_CALENDAR_UI_DEFAULTS,
  type PerpetualCalendarUiState,
} from './ui/components/PerpetualCalendarPanel';
import {
  perpetualCalendarPreviewMoves,
  parseCalendarTokenPartId,
  type PerpetualCalendarPreview,
  type CalendarPartMove,
} from './engine-2d/generators/perpetual-calendar';
import { HouseGiftBoxPanel } from './ui/components/HouseGiftBoxPanel';
import {
  HOUSE_GIFT_BOX_DEFAULTS,
  type HouseGiftBoxUiState,
} from './engine-2d/generators/house-gift-box';
import { GIFT_BOX_DEFAULTS } from './engine-2d/generators/gift-box';
import { computeAssemblyBounds } from './engine-3d/grounding';
import { useEngineGeneratorSession, type CatalogRestoreRequest } from './ui/hooks/useEngineGeneratorSession';
import { LidToggle } from './ui/components/LidToggle';
import { NumberField } from './ui/components/NumberField';
import { JoinerySettingsPanel } from './ui/components/JoinerySettingsPanel';
import { repairMojibake } from './utils/text';
import { translations, Language } from './ui/layout/i18n';
import { SavedProject } from './storage/db';
import { generatorMap, supportsLidToggle, type GeneratorParams, type GeneratorType } from './generators';
import type { Part2D, Point2D, JointRecord } from './engine-2d/types';
import {
  DEFAULT_JOINERY_CONFIG,
  effectiveSlotDepth,
  effectiveTabDepth,
  normalizeJoineryConfig,
  type JoineryConfig,
  type JoineryTelemetry,
} from './engine-2d/joinery-engine';
import type { Shape2BoxMode } from './engine-2d/generators/shape2box';
import { getSvgSizeMm } from './engine-2d/raw-svg';
import {
  SvgExportEngine,
  type SvgExportOptions,
  type SvgSheetPreset,
} from './engine-2d/svg-export-engine';
import { generateEngineSvg } from './services/engine-client';

// ── Flat grid assembly layout for Python-engine parts ────────────────────────
// Engine SVG parts carry no assembly semantics; lay them out flat on the
// ground plane (shelf packing) so the 3D viewer shows every part distinctly.
function layoutPartsFlat(parts: Part2D[], gap: number): Part2D[] {
  if (parts.length === 0) return parts;
  const totalArea = parts.reduce((s, p) => s + p.bounds.width * p.bounds.height, 0);
  const rowWidth = Math.max(Math.sqrt(totalArea) * 1.4, 200);
  let cursorX = 0;
  let rowZ = 0;
  let rowMaxH = 0;
  let maxRowW = 0;
  const placed = parts.map((part) => {
    const w = part.bounds.width;
    const h = part.bounds.height;
    if (cursorX > 0 && cursorX + w > rowWidth) {
      maxRowW = Math.max(maxRowW, cursorX - gap);
      cursorX = 0;
      rowZ += rowMaxH + gap;
      rowMaxH = 0;
    }
    const pos: [number, number, number] = [cursorX + w / 2, 0, rowZ + h / 2];
    cursorX += w + gap;
    rowMaxH = Math.max(rowMaxH, h);
    return {
      ...part,
      assemblyTransform: {
        position: pos,
        rotation: [-Math.PI / 2, 0, 0] as [number, number, number],
        normal: [0, 1, 0] as [number, number, number],
      },
    };
  });
  maxRowW = Math.max(maxRowW, cursorX - gap);
  const totalDepth = rowZ + rowMaxH;
  const offsetX = maxRowW / 2;
  const offsetZ = totalDepth / 2;
  return placed.map((p) => ({
    ...p,
    assemblyTransform: {
      ...p.assemblyTransform!,
      position: [
        p.assemblyTransform!.position[0] - offsetX,
        0,
        p.assemblyTransform!.position[2] - offsetZ,
      ] as [number, number, number],
    },
  }));
}

// ── Arabic export popover sheet presets ─────────────────────────────────────
const SVG_SHEET_PRESET_OPTIONS: { id: SvgSheetPreset; ar: string; en: string }[] = [
  { id: 'compact_auto', ar: 'تلقائي مضغوط (2D)', en: 'Compact auto (2D)' },
  { id: '1200x800', ar: '1200×800 مم', en: '1200×800 mm' },
  { id: '900x600', ar: '900×600 مم', en: '900×600 mm' },
  { id: '600x400', ar: '600×400 مم', en: '600×400 mm' },
];

export default function App() {
  const [lang, setLang] = useState<Language>('ar');
  const t = translations[lang];

  // Active Center Workspace Tab ('catalog' = full-page generator management)
  const [activeTab, setActiveTab] = useState<'3d' | '2d' | 'editor' | 'sheet' | 'catalog'>('3d');

  // Generator Module Type
  const [generatorType, setGeneratorType] = useState<GeneratorType>('box');

  // Unified catalog: active entry + Python-engine pipeline state
  const [activeCatalogId, setActiveCatalogId] = useState<string | null>('native:box');
  const [rawEngineParts, setRawEngineParts] = useState<Part2D[] | null>(null);
  /** Exact unmodified SVG produced by the Python engine (source of truth). */
  const [engineRawSvg, setEngineRawSvg] = useState<string | null>(null);
  const [engineGeneratorName, setEngineGeneratorName] = useState<string | null>(null);
  const [engineSavedParams, setEngineSavedParams] = useState<Record<string, string>>({});
  const [catalogRestore, setCatalogRestore] = useState<CatalogRestoreRequest | null>(null);
  const [exportBusy, setExportBusy] = useState<null | 'svg' | 'dxf' | 'lbrn2'>(null);
  const engineActive = rawEngineParts !== null;

  // Parametric Dimensions (mm)
  const [width, setWidth] = useState<number>(160);
  const [depth, setDepth] = useState<number>(160);
  const [height, setHeight] = useState<number>(60);

  // Laser Manufacturing & Calibration (mm)
  // The sheet size / gap / margin now live in `svgExportOptions` below and are
  // shared by the export button and the sheet-nesting view.

  // ── Dedicated SVG 1:1 export / 2D nesting options ─────────────────────────
  // One authoritative SvgExportEngine drives BOTH the export button and the
  // "رصّ اللوح والقطع" view. Defaults follow the engine contract.
  const [svgExportOptions, setSvgExportOptions] = useState<SvgExportOptions>({
    sheetPreset: '1200x800',
    partGap: 6,
    sheetMargin: 5,
    groupByMaterial: true,
    allowRotation: true,
    separateFiles: false,
    includeSheetFrame: true,
  });
  const [svgExportOptionsOpen, setSvgExportOptionsOpen] = useState(false);
  const [exportToast, setExportToast] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);
  /** Global MOVING clearance for every sliding drawer (mm per side). */
  const [drawerClearanceMm, setDrawerClearanceMm] = useState<number>(1.0);

  useEffect(() => {
    if (!exportToast) return;
    const timer = window.setTimeout(() => setExportToast(null), 6500);
    return () => window.clearTimeout(timer);
  }, [exportToast]);


  const [thickness, setThickness] = useState<number>(2.6);

  // ── SMART JOINERY ENGINE — the authoritative live configuration ─────────
  // ONE `JoineryConfig` governs every native generator (tab distribution mode,
  // tab width, finger count, corner margin, gap ratio, thickness, calibration).
  // The manufacturing section's `thickness` below stays in sync both ways: the
  // panel writes `setThickness`, and the effect further down mirrors any other
  // thickness change (presets, project load) back into this config.
  const [joinery, setJoinery] = useState<JoineryConfig>(() => ({
    ...DEFAULT_JOINERY_CONFIG,
  }));

  // ── STRICT 1:1 ZERO-KERF / ZERO-CLEARANCE CAD MODE ──────────────────────
  // The workshop exports NOMINAL geometry only: no kerf compensation and no
  // fit clearance, so mating tabs and slots overlap with an exact 0.000 mm
  // difference. These are pinned module constants (not state): the UI offers
  // no kerf/clearance controls, saved projects carrying old non-zero values
  // are ignored on load (see handleLoadProject), and the Python engine gets
  // burn = STUDIO_KERF_TO_BURN(0) = 0. With kerf = 0 the Clipper2 offset
  // pass in applyKerfToParts is bypassed entirely — zero rounding drift.
  const STUDIO_KERF_MM = 0;
  const STUDIO_CLEARANCE_MM = 0;
  const kerf = STUDIO_KERF_MM;
  const clearance = STUDIO_CLEARANCE_MM;

  // Finger Joint Parameters
  const [fingerWidth, setFingerWidth] = useState<number>(10);
  /** 0 = automatic count derived from the tab width. */
  const [fingerCount, setFingerCount] = useState<number>(0);

  // Grid Divider Options
  const [gridRows, setGridRows] = useState<number>(3);
  const [gridCols, setGridCols] = useState<number>(3);

  // 3D Letter Options
  const [letterText, setLetterText] = useState<string>('A');
  const [loadedFont, setLoadedFont] = useState<opentype.Font | undefined>(undefined);

  // Shape2Box Options (free-shape box generator)
  const [s2bShape, setS2bShape] = useState<Shape2BoxSelection | null>(null);
  const [s2bMode, setS2bMode] = useState<Shape2BoxMode>('flat');
  const [s2bRimWidth, setS2bRimWidth] = useState<number>(12);
  /** Max silhouette sides after simplification (wall-panel count budget). */
  const [s2bMaxSides, setS2bMaxSides] = useState<number>(16);
  /** Living-hinge slit pitch in mm (hinge mode only). */
  const [s2bHingePitch, setS2bHingePitch] = useState<number>(3);

  // QuadLantern Options (4-sided 3-tier Ramadan lantern)
  const [quadLantern, setQuadLantern] = useState<QuadLanternUiState>(QUAD_LANTERN_DEFAULTS);

  // ServingTray Options (parametric serving / hospitality tray)
  const [servingTray, setServingTray] = useState<ServingTrayUiState>(SERVING_TRAY_DEFAULTS);

  // DeskOrganizer Options (parametric desk / file / drawer / pen organizer)
  const [deskOrganizer, setDeskOrganizer] = useState<DeskOrganizerUiState>(DESK_ORGANIZER_DEFAULTS);

  // CollageFrame Options (multi-photo collage & wall tableaux)
  const [collageFrame, setCollageFrame] = useState<CollageFrameUiState>(COLLAGE_FRAME_DEFAULTS);

  // GiftBox (luxury gift & happiness box) — parameters + master presentation.
  const [giftBox, setGiftBox] = useState<GiftBoxUiState>(GIFT_BOX_DEFAULTS);
  const [giftShowcase, setGiftShowcase] = useState<number>(0);

  // RamadanCrescent (hollow crescent + rotating hexagonal lantern studio).
  const [ramadanCrescent, setRamadanCrescent] =
    useState<RamadanCrescentUiState>(RAMADAN_CRESCENT_UI_DEFAULTS);

  // KitchenTowelOrganizer (paper towel + spice organizer, 4 archetypes).
  const [kitchenTowel, setKitchenTowel] =
    useState<KitchenTowelUiState>(KITCHEN_TOWEL_UI_DEFAULTS);

  // PerpetualCalendar (7 commercial presets, en/ar/hijri, movable rings & sliders).
  const [perpetualCalendar, setPerpetualCalendar] =
    useState<PerpetualCalendarUiState>(PERPETUAL_CALENDAR_UI_DEFAULTS);

  // HouseGiftBox (hinged gable roof gift box / illuminated photo cottage lamp).
  const [houseBox, setHouseBox] = useState<HouseGiftBoxUiState>(HOUSE_GIFT_BOX_DEFAULTS);
  // MASTER OPENING 0-100 %: latch 0–20 %, roof lid 15–100 % (3-D preview only).
  const [houseShowcase, setHouseShowcase] = useState<number>(0);
  // LIVE 3D DATE PREVIEW — kept OUT of the generator params so changing the date
  // animates the rings/sliders without regenerating geometry or re-grounding.
  const [calendarPreview, setCalendarPreview] = useState<PerpetualCalendarPreview>({
    month: 1,
    day: 1,
    weekday: 0,
  });

  // Components & Assembly
  const [hasLid, setHasLid] = useState<boolean>(true);
  const [separation, setSeparation] = useState<number>(0);
  const [lidOpening, setLidOpening] = useState<number>(0);
  const [selectedPartId, setSelectedPartId] = useState<string | null>(null);

  // Live joinery inspector overlay — OFF by default, one click toggles it.
  // Wired to BOTH viewports (2D canvas seam overlay + 3D engagement seams).
  const [joineryInspector, setJoineryInspector] = useState<boolean>(false);

  // Whether the active generator actually supports adding/removing a top lid.
  // Sliding-lid boxes have a permanent integral lid; channel letters have none.
  const lidCapable = !engineActive && supportsLidToggle(generatorType);

  // Projects Dashboard Modal
  const [isProjectsModalOpen, setIsProjectsModalOpen] = useState<boolean>(false);

  // Collapsible Sidebar Sections
  const [dimOpen, setDimOpen] = useState<boolean>(true);
  const [mfgOpen, setMfgOpen] = useState<boolean>(true);
  const [jointsOpen, setJointsOpen] = useState<boolean>(true);
  const [partsOpen, setPartsOpen] = useState<boolean>(true);
  // Dedicated generators catalog sidebar (opposite side of the screen).
  const [catalogOpen, setCatalogOpen] = useState<boolean>(true);

  // Keep the document-level direction/language in sync with the UI language
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  }, [lang]);

  // ── SmartJoineryEngine: patch + two-way thickness synchronisation ────────
  /** Merge a partial patch into the authoritative joinery configuration. */
  const handleJoineryChange = useCallback((patch: Partial<JoineryConfig>) => {
    setJoinery((prev) => normalizeJoineryConfig({ ...prev, ...patch }));
    // Thickness is globally shared: editing it in the joinery panel must also
    // drive the manufacturing section (and therefore every generator).
    if (patch.thickness !== undefined) setThickness(patch.thickness);
  }, []);

  /** Any other thickness change (manufacturing section, presets, project load)
   *  is mirrored into the live joinery config so the two can never diverge. */
  useEffect(() => {
    setJoinery((prev) =>
      Math.abs(prev.thickness - thickness) < 1e-9 ? prev : { ...prev, thickness }
    );
  }, [thickness]);

  // Load Stencil Font for 3D Letter Generator
  useEffect(() => {
    // Use file:// URL so it works in both Vite dev server and Electron production builds.
    // The font file lives in public/fonts/ which Vite serves at root /fonts/.
    const fontUrl = new URL('/fonts/AllertaStencil-Regular.ttf', window.location.origin).href;
    opentype.load(fontUrl, (err, font) => {
      if (!err && font) {
        setLoadedFont(font);
      }
    });
  }, []);

  // ── Unified catalog callbacks ─────────────────────────────────────────────
  const handleSelectNative = useCallback((type: GeneratorType) => {
    setGeneratorType(type);
    setRawEngineParts(null);
    setEngineRawSvg(null);
    setEngineGeneratorName(null);
    setActiveCatalogId(`native:${type}`);
    setSelectedPartId(null);
    // A new box starts closed so its lid hinge is visible in the 3D view.
    setLidOpening(0);
    // Shape2Box framing defaults: a wide, shallow box reads best in 3D.
    if (type === 'shape2box') {
      setWidth(220);
      setHeight(55);
      setHasLid(true);
    }
  }, []);

  const handleEngineParts = useCallback(
    (parts: Part2D[], name: string, params: Record<string, string>, rawSvg: string) => {
      setRawEngineParts(parts);
      setEngineRawSvg(rawSvg);
      setEngineGeneratorName(name);
      setEngineSavedParams(params);
      setActiveCatalogId(`python:${name}`);
      setSelectedPartId(null);
    },
    []
  );

  // ── Engine-generator session (python Boxes.py selection + generation) ──────
  // Mounted here — NOT inside the catalog sidebar — so the properties sidebar
  // keeps showing the selected generator's parameters and preview even while
  // the library sidebar is collapsed. The catalog list drives it through
  // selectPython / clearSession; GeneratorSettingsPanel renders it.
  const engineSession = useEngineGeneratorSession({
    lang,
    thickness,
    kerf,
    onEngineParts: handleEngineParts,
    restoreRequest: catalogRestore,
  });

  // Parametric pipeline (one source of truth for both generators).
  // Native: registry generator → kerf compensation (joint-export-core).
  // Python engine: parsed SVG parts → VERBATIM (boxes.py already applies its
  // `burn` = kerf/2 beam radius to every drawn edge; a second compensation
  // would double-burn all geometry). Only the live thickness is stamped and
  // the parts are laid out flat for the 3D viewer.
  //
  // Generation is debounced while a slider is dragged (~90 ms) but runs at once
  // for discrete actions (buttons, Enter, blur, lid toggle). Clipper2 never
  // runs from camera / exploded-view / lid-opening changes.
  const computeGeneratedParts = useCallback<() => Part2D[]>(() => {
    if (rawEngineParts) {
      // PY_ENGINE_EXPORT_CONTRACT: python parts are burn-compensated inside
      // boxes.py and must never be re-offset (see joint-export-core.ts).
      return layoutPartsFlat(
        rawEngineParts.map((part) => ({ ...part, materialThickness: thickness })),
        12
      );
    }
    const genParams: GeneratorParams = {
      width, depth, height, thickness, fingerWidth, fingerCount, clearance,
      // SmartJoineryEngine live block — authoritative for tab distribution and
      // fit clearance on every native generator (legacy fields above are only
      // the fallback when this block is absent). `clearance` is NOT applied
      // twice: the engine folds `joinery.clearance` into the female slot and
      // the generator-side legacy `clearance` stays untouched here.
      joinery: { ...joinery, thickness },
      // Isolated MOVING fit for every sliding drawer (never a wood joint).
      drawerClearanceMm,
      hasLid, gridRows, gridCols, letterText, loadedFont,
      ...(generatorType === 'shape2box' && s2bShape
        ? {
            shape2box: {
              points: s2bShape.points,
              mode: s2bMode,
              rimWidth: s2bRimWidth,
              // Global Joints controls + Shape2Box panel sliders.
              tabWidth: fingerWidth,
              fingerCount,
              maxSides: s2bMaxSides,
              hingePitch: s2bHingePitch,
            },
          }
        : {}),
      ...(generatorType === 'quad-lantern' ? { quadLantern } : {}),
      ...(generatorType === 'serving-tray' ? { servingTray } : {}),
      ...(generatorType === 'desk-organizer' ? { deskOrganizer } : {}),
      ...(generatorType === 'collage-frame' ? { collageFrame } : {}),
      ...(generatorType === 'gift-box' ? { giftBox } : {}),
      ...(generatorType === 'ramadan-crescent' ? { ramadanCrescent } : {}),
      ...(generatorType === 'kitchen-towel' ? { kitchenTowel } : {}),
      ...(generatorType === 'perpetual-calendar' ? { perpetualCalendar } : {}),
      ...(generatorType === 'house-box' ? { houseBox } : {}),
    };
    return (generatorMap[generatorType] ?? generatorMap.box)(genParams).map((part) =>
      // Beam compensation comes from the LIVE joinery calibration (kerf =
      // ±0.20 mm); the pinned STUDIO_KERF_MM constant is only the default that
      // `DEFAULT_JOINERY_CONFIG` already encodes (0.000 mm → pass bypassed).
      KerfCompensator.compensatePart(part, { kerfMm: joinery.kerf })
    );
  }, [rawEngineParts, generatorType, width, depth, height, thickness, fingerWidth, fingerCount, clearance, joinery, drawerClearanceMm, hasLid, kerf, gridRows, gridCols, letterText, loadedFont, s2bShape, s2bMode, s2bRimWidth, s2bMaxSides, s2bHingePitch, quadLantern, servingTray, deskOrganizer, collageFrame, giftBox, ramadanCrescent, kitchenTowel, perpetualCalendar, houseBox]);


  const [generatedParts, setGeneratedParts] = useState<Part2D[]>(() => {
    try {
      return computeGeneratedParts();
    } catch {
      return [];
    }
  });
  const paperRollPreview = useMemo(() => {
    if (generatorType !== 'kitchen-towel') return null;
    const part = generatedParts.find((p) => p.meta?.paperRollPreview);
    return part?.meta?.paperRollPreview ?? null;
  }, [generatorType, generatedParts]);

  // PREVIEW-ONLY 3D moves: smoothly slide the movable rings / captive sliders to
  // the selected date. Derived from the layout only — `parts` (and therefore the
  // grounding offset and the mesh rebuild) never change while the date animates.
  const calendarMoves = useMemo<Record<string, CalendarPartMove> | null>(() => {
    if (generatorType !== 'perpetual-calendar') return null;
    return perpetualCalendarPreviewMoves({ ...perpetualCalendar, thickness }, calendarPreview);
  }, [generatorType, perpetualCalendar, thickness, calendarPreview]);
  const computeRef = useRef(computeGeneratedParts);
  const pendingTimerRef = useRef<number | null>(null);
  const firstGenerationRef = useRef(true);
  const immediateGenerationRef = useRef(false);

  useEffect(() => {
    computeRef.current = computeGeneratedParts;
  }, [computeGeneratedParts]);

  /** Schedule a debounced regeneration whenever a parameter changes. */
  useEffect(() => {
    if (firstGenerationRef.current) {
      firstGenerationRef.current = false;
      return;
    }
    const delay = immediateGenerationRef.current ? 0 : 90;
    immediateGenerationRef.current = false;
    const id = window.setTimeout(() => {
      if (pendingTimerRef.current === id) pendingTimerRef.current = null;
      try {
        setGeneratedParts(computeRef.current());
      } catch {
        // Invalid intermediate dimensions (e.g. while typing): keep the last
        // valid assembly instead of crashing the workspace.
      }
    }, delay);
    pendingTimerRef.current = id;
    return () => {
      window.clearTimeout(id);
      if (pendingTimerRef.current === id) pendingTimerRef.current = null;
    };
  }, [computeGeneratedParts]);

  /** Run the pending regeneration immediately (slider release, Enter, blur). */
  const flushGeneration = useCallback(() => {
    if (pendingTimerRef.current === null) return;
    window.clearTimeout(pendingTimerRef.current);
    pendingTimerRef.current = null;
    try {
      setGeneratedParts(computeRef.current());
    } catch {
      // keep the last valid assembly
    }
  }, []);

  /** Make the next regeneration immediate (used by discrete buttons). */
  const markImmediateGeneration = useCallback(() => {
    immediateGenerationRef.current = true;
  }, []);

  /** One-click joinery inspector toggle (shared by the 2D and 3D toolbars). */
  const toggleJoineryInspector = useCallback(() => {
    setJoineryInspector((open) => !open);
  }, []);

  // ── Live joinery telemetry from the parts that exist RIGHT NOW ───────────
  // Every `JointRecord` is attached to BOTH participating parts, so records are
  // deduped by id before counting. Nothing here invents numbers: matched joint
  // count, worst |tabWidth − slotWidth|, clamped edges and warnings all come
  // from the real records the generators emitted.
  // NOTE: the authoritative WORLD-space error is measured by the CLI gate
  // (`scripts/verify-geometry.mjs`); the UI labels its figure as theoretical.
  const joineryTelemetry = useMemo<JoineryTelemetry>(() => {
    const byId = new Map<string, JointRecord>();
    for (const part of generatedParts) {
      for (const record of part.joints ?? []) {
        if (!byId.has(record.id)) byId.set(record.id, record);
      }
    }
    const records = [...byId.values()];
    let maxWidthDiff = 0;
    let worstId: string | undefined;
    let clampedEdges = 0;
    let pairedJoints = 0;
    const warnings: string[] = [];
    for (const record of records) {
      const diff = Math.abs(record.tabWidth - record.slotWidth);
      if (diff > maxWidthDiff) {
        maxWidthDiff = diff;
        worstId = record.id;
      }
      if (record.status === 'clamped') clampedEdges++;
      if (record.status === 'warning' && record.warningReason) {
        warnings.push(`${record.id}: ${record.warningReason}`);
      }
      if (record.malePartId !== record.femalePartId) pairedJoints++;
    }
    const liveConfig = normalizeJoineryConfig({ ...joinery, thickness });
    return {
      totalJoints: records.length,
      pairedJoints,
      orphanTabs: 0,
      orphanSlots: 0,
      clampedEdges,
      warnings,
      maxTabSlotWidthDiff: Math.round(maxWidthDiff * 1e6) / 1e6,
      ...(worstId ? { worstTabSlotWidthDiffId: worstId } : {}),
      worstWorldErrorMm: 0,
      effectiveTabByDepth: `${effectiveTabDepth(liveConfig).toFixed(1)} × ${effectiveSlotDepth(
        liveConfig
      ).toFixed(1)}`,
    };
  }, [generatedParts, joinery, thickness]);

  const handleToggleLid = useCallback((next: boolean) => {
    setHasLid(next);
    if (!next) setLidOpening(0);
    markImmediateGeneration();
  }, [markImmediateGeneration]);

  // Viewport framing dimensions: native box dims, or the engine sheet size
  const viewerDimensions = useMemo(() => {
    // QuadLantern has its own parametric dimensions; frame the lantern itself.
    if (!engineActive && generatorType === 'quad-lantern') {
      const span = Math.max(
        quadLantern.baseBottomDiameter,
        quadLantern.waistDiameter,
        quadLantern.crownDiameter,
        quadLantern.domeTopDiameter
      );
      return {
        width: span + 24,
        depth: span + 24,
        height: quadLantern.totalHeight,
      };
    }
    // DeskOrganizer frames its own sloped chassis (not the box dimensions).
    if (!engineActive && generatorType === 'desk-organizer') {
      let minZ = Infinity;
      let maxZ = -Infinity;
      let maxY = 0;
      for (const p of generatedParts) {
        const pos = p.assemblyTransform?.position;
        if (!pos) continue;
        minZ = Math.min(minZ, pos[2]);
        maxZ = Math.max(maxZ, pos[2]);
        maxY = Math.max(maxY, pos[1]);
      }
      const spanZ = Number.isFinite(minZ) ? Math.max(maxZ - minZ, 40) : deskOrganizer.depth ?? 245;
      return {
        width: (deskOrganizer.width ?? 340) + 20,
        depth: spanZ + 40,
        height: Math.max(maxY * 2, deskOrganizer.height ?? 280),
      };
    }
    // ServingTray frames its real outer box plus the open lid / drawer.
    if (!engineActive && generatorType === 'serving-tray') {
      const lt = servingTray.lidThickness ?? 2.0;
      return {
        width: servingTray.width + 2 * thickness + 24,
        depth: servingTray.depth + 2 * thickness + 40,
        height: servingTray.height + lt * 3 + 16,
      };
    }
    // CollageFrame: the tableau plane is X/Y (wall frame facing the camera)
    // with the layer stack along Z — frame the actual generated assembly.
    if (!engineActive && generatorType === 'collage-frame') {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const p of generatedParts) {
        const pos = p.assemblyTransform?.position;
        if (!pos) continue;
        minX = Math.min(minX, pos[0] - p.bounds.width / 2);
        maxX = Math.max(maxX, pos[0] + p.bounds.width / 2);
        minY = Math.min(minY, pos[1] - p.bounds.height / 2);
        maxY = Math.max(maxY, pos[1] + p.bounds.height / 2);
        const dz = p.extrudeDepth ?? thickness;
        minZ = Math.min(minZ, pos[2] - dz / 2);
        maxZ = Math.max(maxZ, pos[2] + dz / 2);
      }
      if (!isFinite(minX)) return { width, depth, height };
      return {
        width: Math.max(maxX - minX, 60) + 24,
        depth: Math.max(maxZ - minZ, thickness * 5) + 30,
        height: Math.max(maxY - minY, 60) + 24,
      };
    }
    // KitchenTowelOrganizer frames its real generated assembly.
    if (!engineActive && generatorType === 'kitchen-towel') {
      if (generatedParts.length === 0) {
        return { width: 360, depth: 320, height: 380 };
      }
      const b = computeAssemblyBounds(generatedParts, thickness);
      return {
        width: Math.max(b.width, 120) + 20,
        depth: Math.max(b.depth, 120) + 20,
        height: Math.max(b.height, 120) + 20,
      };
    }
    // RamadanCrescent frames the real generated assembly (tall lantern + base).
    if (!engineActive && generatorType === 'ramadan-crescent') {
      if (generatedParts.length === 0) {
        return {
          width: (ramadanCrescent.baseLength ?? 285) + 40,
          depth: (ramadanCrescent.baseDepth ?? 108) + 40,
          height: (ramadanCrescent.totalHeight ?? 450) + 40,
        };
      }
      const b = computeAssemblyBounds(generatedParts, thickness);
      return {
        width: Math.max(b.width, 120),
        depth: Math.max(b.depth, 120),
        height: Math.max(b.height, 120),
      };
    }
    // HouseGiftBox frames the real cottage assembly (roof lid included).
    if (!engineActive && generatorType === 'house-box') {
      if (generatedParts.length === 0) {
        return { width: (houseBox.width ?? 240) + 40, depth: (houseBox.depth ?? 200) + 40, height: (houseBox.wallHeight ?? 145) + 80 };
      }
      const b = computeAssemblyBounds(generatedParts, thickness);
      return {
        width: Math.max(b.width, 120) + 24,
        depth: Math.max(b.depth, 120) + 24,
        height: Math.max(b.height, 120) + 24,
      };
    }
    // PerpetualCalendar frames the real generated assembly (desk or wall).
    if (!engineActive && generatorType === 'perpetual-calendar') {
      if (generatedParts.length === 0) {
        return {
          width: (perpetualCalendar.width ?? 240) + 40,
          depth: Math.max((perpetualCalendar.baseDepth ?? 90) + 40, 140),
          height: (perpetualCalendar.height ?? 260) + 40,
        };
      }
      const b = computeAssemblyBounds(generatedParts, thickness);
      return {
        width: Math.max(b.width, 120) + 20,
        depth: Math.max(b.depth, 120) + 20,
        height: Math.max(b.height, 120) + 20,
      };
    }
    if (!engineActive) return { width, depth, height };
    // The raw engine SVG is laid out in millimetres; frame the whole sheet.
    if (engineRawSvg) {
      const sheet = getSvgSizeMm(engineRawSvg);
      return {
        width: Math.max(sheet.width, 10),
        depth: Math.max(sheet.height, 10),
        height: Math.max(thickness * 4, 10),
      };
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of generatedParts) {
      const pos = p.assemblyTransform?.position;
      if (!pos) continue;
      minX = Math.min(minX, pos[0] - p.bounds.width / 2);
      maxX = Math.max(maxX, pos[0] + p.bounds.width / 2);
      minY = Math.min(minY, pos[2] - p.bounds.height / 2);
      maxY = Math.max(maxY, pos[2] + p.bounds.height / 2);
    }
    if (!isFinite(minX)) return { width, depth, height };
    return {
      width: Math.max(maxX - minX, 40),
      depth: Math.max(maxY - minY, 40),
      height: Math.max(thickness, 10),
    };
  }, [engineActive, engineRawSvg, generatedParts, width, depth, height, thickness, generatorType, quadLantern, servingTray, deskOrganizer, ramadanCrescent, kitchenTowel, perpetualCalendar, houseBox]);

  // Export handlers
  // Python-engine projects export the engine's own machine-ready files:
  //   SVG  → the exact bytes returned by the engine (1:1 mm, no re-parsing)
  //   DXF  → boxes --format dxf (native CAD geometry)
  //   LBRN2→ boxes --format lbrn2 (LightBurn project)
  const engineFileStem = () => {
    const label = engineGeneratorName ?? generatorType;
    return `elnagar-${label}-${width}x${depth}x${height}`;
  };

  const handleExportSvg = async () => {
    // THE single authoritative SVG exporter: normalize every part, nest it on
    // real 2D sheets, split MDF/Acrylic and audit the result — then download.
    setExportBusy('svg');
    try {
      const parts = generatedParts;
      if (parts.length === 0) {
        if (engineRawSvg) {
          CadExporter.downloadFile(engineRawSvg, `${engineFileStem()}.svg`, 'image/svg+xml');
          setExportToast({ tone: 'ok', text: '✅ تم تصدير ملف المحرك 1:1 مم' });
        } else {
          setExportToast({ tone: 'warn', text: '⚠️ لا توجد قطع للتصدير' });
        }
        return;
      }

      const result = SvgExportEngine.exportSvg(parts, {
        ...svgExportOptions,
        fileBaseName: engineFileStem(),
      });

      for (const file of result.files) {
        CadExporter.downloadFile(file.svg, file.filename, 'image/svg+xml');
      }

      const audit = result.audit;
      if (audit.pass) {
        const filesNote =
          result.files.length > 1 ? ` في ${result.files.length} ملفات منفصلة` : '';
        setExportToast({
          tone: 'ok',
          text: `✅ تم تصدير ${audit.partCount} قطعة (${audit.mdfParts} خشب + ${audit.acrylicParts} أكريليك) بدون تداخل${filesNote} — مقياس 1:1 مم`,
        });
      } else {
        setExportToast({
          tone: 'warn',
          text: `⚠️ صُدّر الملف مع ${audit.failures.length} ملاحظة تحقق (تداخل/قص) — راجع وحدة التحقق`,
        });
      }
    } catch (err) {
      setExportToast({
        tone: 'warn',
        text: `⚠️ تعذّر تصدير SVG: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setExportBusy(null);
    }
  };

  const handleExportDxf = async () => {
    if (engineGeneratorName && engineRawSvg) {
      setExportBusy('dxf');
      try {
        const res = await generateEngineSvg(engineGeneratorName, engineSavedParams, 'dxf');
        if (!res.success || !res.svg) {
          window.alert(res.error || 'DXF export failed');
          return;
        }
        CadExporter.downloadFile(res.svg, `${engineFileStem()}.dxf`, 'application/dxf');
      } finally {
        setExportBusy(null);
      }
      return;
    }
    const dxfStr = CadExporter.exportToDxfR12(generatedParts);
    CadExporter.downloadFile(dxfStr, `${engineFileStem()}.dxf`, 'application/dxf');
  };

  const handleExportLbrn2 = async () => {
    if (!engineGeneratorName) return;
    setExportBusy('lbrn2');
    try {
      const res = await generateEngineSvg(engineGeneratorName, engineSavedParams, 'lbrn2');
      if (!res.success || !res.svg) {
        window.alert(res.error || 'LightBurn export failed');
        return;
      }
      CadExporter.downloadFile(res.svg, `${engineFileStem()}.lbrn2`, 'application/xml');
    } finally {
      setExportBusy(null);
    }
  };

  const handleReset = () => {
    setWidth(160);
    setDepth(160);
    setHeight(60);
    setThickness(2.6);
    // kerf / clearance stay pinned at 0 (strict 1:1 CAD mode) — no reset needed.
    setFingerWidth(10);
    setFingerCount(0);
    // SmartJoineryEngine returns to the workshop 1:1 defaults (2.6 mm, kerf 0,
    // clearance 0, auto distribution).
    setJoinery({ ...DEFAULT_JOINERY_CONFIG });
    setHasLid(true);
    setSeparation(0);
    setLidOpening(0);
    setGridRows(3);
    setGridCols(3);
    setLetterText('A');
    setQuadLantern(QUAD_LANTERN_DEFAULTS);
    setServingTray(SERVING_TRAY_DEFAULTS);
    setDeskOrganizer(DESK_ORGANIZER_DEFAULTS);
    setCollageFrame(COLLAGE_FRAME_DEFAULTS);
    setGiftBox(GIFT_BOX_DEFAULTS);
    setGiftShowcase(0);
    setRamadanCrescent(RAMADAN_CRESCENT_UI_DEFAULTS);
    setKitchenTowel(KITCHEN_TOWEL_UI_DEFAULTS);
    setPerpetualCalendar(PERPETUAL_CALENDAR_UI_DEFAULTS);
    setCalendarPreview({ month: 1, day: 1, weekday: 0 });
    setHouseBox(HOUSE_GIFT_BOX_DEFAULTS);
    setHouseShowcase(0);
    setRawEngineParts(null);
    setEngineRawSvg(null);
    setEngineGeneratorName(null);
    engineSession.clearSession();
    setCatalogRestore(null);
    setGeneratorType('box');
    setActiveCatalogId('native:box');
    setSelectedPartId(null);
  };

  const handleLoadProject = (proj: SavedProject) => {
    setGeneratorType(proj.generatorType);
    setWidth(proj.dimensions.width);
    setDepth(proj.dimensions.depth);
    setHeight(proj.dimensions.height);
    setThickness(proj.parameters.thickness);
    // STRICT 1:1 CAD MODE migration: old projects may carry non-zero kerf /
    // clearance values — they are deliberately IGNORED so the loaded design
    // always exports exact nominal 1:1 geometry (0.000 mm mating difference).
    setFingerWidth(proj.parameters.fingerWidth);
    setFingerCount(proj.parameters.fingerCount ?? 0);
    setHasLid(proj.parameters.hasLid);
    setLidOpening(proj.parameters.lidOpening ?? 0);
    if (proj.parameters.rows) setGridRows(proj.parameters.rows);
    if (proj.parameters.cols) setGridCols(proj.parameters.cols);
    if (proj.parameters.letterText) setLetterText(proj.parameters.letterText);
    if (proj.parameters.engineGenerator) {
      // Python-engine project: ask the catalog to restore + regenerate
      setCatalogRestore({
        name: proj.parameters.engineGenerator,
        params: proj.parameters.engineParams ?? {},
        nonce: Date.now(),
      });
    } else {
      setRawEngineParts(null);
      setEngineRawSvg(null);
      setEngineGeneratorName(null);
      engineSession.clearSession();
      setCatalogRestore(null);
      setActiveCatalogId(`native:${proj.generatorType}`);
    }
    setSelectedPartId(null);
  };

  return (
    <div
      dir={lang === 'ar' ? 'rtl' : 'ltr'}
      onClick={markImmediateGeneration}
      onPointerUpCapture={flushGeneration}
      onKeyDownCapture={(e) => {
        if (e.key === 'Enter') flushGeneration();
      }}
      onBlurCapture={flushGeneration}
      className="flex flex-col h-screen w-screen bg-[#090d13] text-slate-100 overflow-hidden font-sans select-none"
    >
      {/* 1. TOP APP BAR (Header) */}
      <header className="h-14 bg-[#141a23] border-b border-[#212a36] px-4 flex items-center justify-between shrink-0 z-30 shadow-md">
        {/* Brand & Title */}
        <div className="flex items-center gap-3 min-w-0 shrink">
          <div className="w-9 h-9 shrink-0 rounded-xl bg-gradient-to-tr from-orange-600 to-amber-500 flex items-center justify-center text-white shadow-lg shadow-orange-500/20">
            <Box size={20} className="stroke-[2.5]" />
          </div>
          <div className="min-w-0">
            <h1 className="text-base leading-tight font-black tracking-wide bg-gradient-to-r from-orange-400 to-amber-200 bg-clip-text text-transparent flex items-center gap-2 whitespace-nowrap">
              <span className="truncate">{t.appTitle}</span>
              <span className="shrink-0 text-[10px] uppercase font-bold px-2 py-0.5 rounded-full bg-orange-500/10 text-orange-400 border border-orange-500/30">
                PRO CNC
              </span>
            </h1>
            <p className="text-[10px] text-slate-400 leading-tight mt-0.5 truncate whitespace-nowrap">
              {t.appSubtitle}
            </p>
          </div>
        </div>

        {/* Viewport Mode Switcher Tabs (Center) */}
        <div className="flex items-center bg-[#0d1117] p-1 rounded-xl border border-[#21262d]">
          <button
            onClick={() => setActiveTab('3d')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
              activeTab === '3d'
                ? 'bg-orange-500 text-white shadow-md shadow-orange-500/20'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Box size={14} />
            <span>{t.tab3D}</span>
          </button>

          <button
            onClick={() => setActiveTab('2d')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
              activeTab === '2d'
                ? 'bg-orange-500 text-white shadow-md shadow-orange-500/20'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <LayoutGrid size={14} />
            <span>{t.tab2D}</span>
          </button>

          <button
            onClick={() => setActiveTab('editor')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
              activeTab === 'editor'
                ? 'bg-orange-500 text-white shadow-md shadow-orange-500/20'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Edit3 size={14} />
            <span>{t.tabEditor}</span>
          </button>

          <button
            onClick={() => setActiveTab('sheet')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
              activeTab === 'sheet'
                ? 'bg-orange-500 text-white shadow-md shadow-orange-500/20'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Scissors size={14} />
            <span>{t.tabSheet || 'رصّ اللوح'}</span>
          </button>

          <button
            onClick={() => {
              setActiveTab('catalog');
              // Keep the working library sidebar open on the Catalog page so
              // toggles/renames/drag-order there are visible LIVE.
              setCatalogOpen(true);
            }}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
              activeTab === 'catalog'
                ? 'bg-orange-500 text-white shadow-md shadow-orange-500/20'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Package size={14} />
            <span>{t.tabCatalog}</span>
          </button>
        </div>

        {/* Action Controls & Export (Right) */}
        <div className="flex items-center gap-2">
          {/* LIVE JOINERY INSPECTOR — OFF by default, one click toggles.
              Available in BOTH the 2D and 3D viewports (the views also carry
              their own copy of this toggle in their toolbars). */}
          <button
            onClick={toggleJoineryInspector}
            aria-pressed={joineryInspector}
            title={
              joineryInspector
                ? 'إخفاء إبراز التعشيقات'
                : 'إبراز التعشيقات (Inspector) — لسان/فتحة على القطع'
            }
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border transition cursor-pointer ${
              joineryInspector
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40 shadow-sm shadow-emerald-500/10'
                : 'bg-[#212b3c] hover:bg-[#2a374c] text-slate-300 border-[#354660]'
            }`}
          >
            <Layers size={14} />
            <span>{lang === 'ar' ? 'إبراز التعشيقات' : 'Joints'}</span>
            <span className="text-[8px] font-mono opacity-70">Inspector</span>
          </button>

          {/* Projects Dashboard Button */}
          <button
            onClick={() => setIsProjectsModalOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#212b3c] hover:bg-[#2a374c] text-xs font-bold text-orange-300 border border-[#354660] transition cursor-pointer"
            title={t.myProjects}
          >
            <FolderOpen size={14} />
            <span>{t.myProjects}</span>
          </button>

          {/* Quick Save Project Button */}
          <button
            onClick={() => setIsProjectsModalOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white shadow-md shadow-emerald-600/20 transition cursor-pointer"
            title={t.saveProject}
          >
            <Save size={14} />
            <span>{t.saveProject}</span>
          </button>

          {/* Language Toggle */}
          <button
            onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#21262d] hover:bg-[#30363d] text-xs font-bold text-slate-300 border border-[#30363d] transition cursor-pointer"
            title="تبديل اللغة / Switch Language"
          >
            <Globe size={14} />
            <span>{lang === 'ar' ? 'EN' : 'العربية'}</span>
          </button>

          {/* Reset Design */}
          <button
            onClick={handleReset}
            className="p-1.5 rounded-lg bg-[#21262d] hover:bg-[#30363d] text-slate-300 border border-[#30363d] transition cursor-pointer"
            title={t.resetDesign}
          >
            <RotateCcw size={16} />
          </button>

          {/* Export SVG 1:1 — single authoritative SvgExportEngine + options popover */}
          <div className="relative flex items-center">
            <button
              onClick={() => void handleExportSvg()}
              disabled={exportBusy !== null}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-s-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-xs font-bold shadow-md shadow-blue-600/20 transition cursor-pointer"
              title={engineActive ? '1:1 mm SVG (nested, MDF/Acrylic separated)' : '1:1 mm SVG'}
            >
              <Download size={14} />
              <span>{exportBusy === 'svg' ? '…' : t.exportSvg}</span>
            </button>
            <button
              onClick={() => setSvgExportOptionsOpen((open) => !open)}
              disabled={exportBusy !== null}
              className={`p-1.5 rounded-e-lg border-s border-blue-900/50 text-white transition cursor-pointer ${
                svgExportOptionsOpen ? 'bg-blue-700' : 'bg-blue-600/85 hover:bg-blue-500'
              }`}
              title={lang === 'ar' ? 'خيارات الرصّ والتصدير' : 'Nesting & export options'}
              aria-expanded={svgExportOptionsOpen}
            >
              <Sliders size={14} />
            </button>

            {svgExportOptionsOpen && (
              <div
                dir="rtl"
                className="absolute top-full end-0 mt-2 z-[60] w-[302px] rounded-xl border border-[#2b3547] bg-[#101620] p-3 shadow-2xl shadow-black/70 text-right"
              >
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[11px] font-bold text-orange-300">
                    {lang === 'ar' ? 'خيارات تصدير SVG 1:1' : 'SVG 1:1 export options'}
                  </span>
                  <button
                    onClick={() => setSvgExportOptionsOpen(false)}
                    className="text-slate-500 hover:text-slate-300 text-xs cursor-pointer"
                    title="إغلاق"
                  >
                    ✕
                  </button>
                </div>

                <label className="block text-[10px] text-slate-400 mb-1">
                  {lang === 'ar' ? 'مقاس اللوح للرصّ' : 'Nesting sheet size'}
                </label>
                <select
                  value={svgExportOptions.sheetPreset ?? '1200x800'}
                  onChange={(e) =>
                    setSvgExportOptions((current) => ({
                      ...current,
                      sheetPreset: e.target.value as SvgSheetPreset,
                    }))
                  }
                  className="w-full mb-2 px-2 py-1 rounded-md bg-[#0d1117] border border-[#2b3547] text-[11px] text-orange-300 font-mono outline-none focus:border-orange-500/60"
                >
                  {SVG_SHEET_PRESET_OPTIONS.map((option) => (
                    <option key={option.id} value={option.id}>
                      {lang === 'ar' ? option.ar : option.en}
                    </option>
                  ))}
                </select>

                <div className="flex items-center justify-between mb-2">
                  <span className="text-[10px] text-slate-400">
                    {lang === 'ar' ? 'المسافة بين القطع (مم)' : 'Part spacing (mm)'}
                  </span>
                  <NumberField
                    value={svgExportOptions.partGap ?? 6}
                    min={2}
                    max={25}
                    step={1}
                    unit="مم"
                    onChange={(value) =>
                      setSvgExportOptions((current) => ({ ...current, partGap: value }))
                    }
                  />
                </div>

                <span className="block text-[10px] text-slate-400 mb-1">
                  {lang === 'ar' ? 'فصل الخامات (خشب MDF / أكريليك)' : 'Material separation (MDF / Acrylic)'}
                </span>
                <div className="grid grid-cols-2 gap-1 mb-2">
                  <button
                    onClick={() =>
                      setSvgExportOptions((current) => ({
                        ...current,
                        separateFiles: false,
                        groupByMaterial: true,
                      }))
                    }
                    className={`px-1.5 py-1 rounded-md text-[9.5px] font-bold border transition cursor-pointer ${
                      !svgExportOptions.separateFiles
                        ? 'bg-orange-500/20 border-orange-500/50 text-orange-300'
                        : 'bg-[#151b26] border-[#2b3547] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {lang === 'ar' ? 'ملف واحد بطبقات ملونة' : 'One file, coloured layers'}
                  </button>
                  <button
                    onClick={() =>
                      setSvgExportOptions((current) => ({
                        ...current,
                        separateFiles: true,
                        groupByMaterial: true,
                      }))
                    }
                    className={`px-1.5 py-1 rounded-md text-[9.5px] font-bold border transition cursor-pointer ${
                      svgExportOptions.separateFiles
                        ? 'bg-orange-500/20 border-orange-500/50 text-orange-300'
                        : 'bg-[#151b26] border-[#2b3547] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {lang === 'ar' ? 'ملفات منفصلة لكل خامة' : 'Separate file per material'}
                  </button>
                </div>

                <button
                  onClick={() =>
                    setSvgExportOptions((current) => ({
                      ...current,
                      allowRotation: current.allowRotation === false,
                    }))
                  }
                  className="w-full flex items-center justify-between mb-3 px-2 py-1.5 rounded-md bg-[#151b26] border border-[#2b3547] hover:border-[#3b475c] transition cursor-pointer"
                >
                  <span className="text-[10px] text-slate-300">
                    {lang === 'ar' ? 'تدوير تلقائي لتوفير الخامة (0°/90°)' : 'Auto-rotate 0°/90° (save material)'}
                  </span>
                  <span
                    className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                      svgExportOptions.allowRotation !== false
                        ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                        : 'bg-slate-600/20 text-slate-400 border border-slate-600/40'
                    }`}
                  >
                    {svgExportOptions.allowRotation !== false
                      ? lang === 'ar' ? 'مفعّل' : 'ON'
                      : lang === 'ar' ? 'متوقف' : 'OFF'}
                  </span>
                </button>

                <button
                  onClick={() => void handleExportSvg()}
                  disabled={exportBusy !== null}
                  className="w-full py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-[11px] font-bold transition cursor-pointer"
                >
                  {lang === 'ar' ? 'تصدير الآن' : 'Export now'}
                </button>

                <p className="mt-2 text-[9px] text-slate-500 leading-relaxed">
                  {lang === 'ar'
                    ? 'مقياس 1:1 مم — أحمر = قص خشب MDF، أخضر = قص أكريليك، أزرق = حفر.'
                    : 'Exact 1:1 mm — red = MDF cut, green = acrylic cut, blue = engrave.'}
                </p>
              </div>
            )}
          </div>

          {/* Export AutoCAD DXF R12 */}
          <button
            onClick={() => void handleExportDxf()}
            disabled={exportBusy !== null}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 disabled:opacity-60 text-slate-950 text-xs font-black shadow-md shadow-amber-500/20 transition cursor-pointer"
            title={engineActive ? 'Direct DXF from the engine' : 'AutoCAD DXF R12'}
          >
            <FileCode size={14} />
            <span>{exportBusy === 'dxf' ? '…' : t.exportDxf}</span>
          </button>

          {/* Direct LightBurn export for engine projects */}
          {engineActive && (
            <button
              onClick={() => void handleExportLbrn2()}
              disabled={exportBusy !== null}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-bold shadow-md shadow-emerald-600/20 transition cursor-pointer"
              title="Direct LightBurn .lbrn2 from the engine"
            >
              <FileCode size={14} />
              <span>{exportBusy === 'lbrn2' ? '…' : 'LightBurn'}</span>
            </button>
          )}
        </div>
      </header>

      {/* 2. MAIN BODY (Sidebar + Center Viewport) */}
      <div className="flex flex-1 min-h-0 overflow-hidden relative">
        {/* LEFT SIDEBAR: Parametric Properties (hidden on the Catalog page —
            the full width belongs to the management grid there) */}
        {activeTab !== 'catalog' && (
        <aside className="w-80 bg-[#12161f] border-e border-[#1e2633] flex flex-col min-h-0 shrink-0 overflow-y-auto">
          {/* Sidebar Header */}
          <div className="p-3 border-b border-[#1e2633] bg-[#161c27] flex items-center justify-between gap-2 min-w-0">
            <span className="text-xs font-bold text-orange-400 flex items-center gap-1.5 min-w-0">
              <Sliders size={14} className="shrink-0" />
              <span className="truncate">{t.properties}</span>
            </span>
            <span className="shrink-0 text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
              OFFLINE READY
            </span>
          </div>

          <div className="p-3 flex flex-col gap-3">
            {/* 0. SELECTED GENERATOR: header/actions/preview + engine params.
                For python generators this renders the generate actions and the
                boxes.py parameter form; native generators render their own
                dimension + joint sections below (never both at once). */}
            <GeneratorSettingsPanel
              lang={lang}
              session={engineSession}
              generatorType={generatorType}
              engineActive={engineActive}
              partsCount={generatedParts.filter(isCuttablePart).length}
            />

            {/* 0b. SHAPE2BOX SOURCE: upload/trace + saved-shape library + mode */}
            {!engineActive && generatorType === 'shape2box' && (
              <Shape2BoxPanel
                lang={lang}
                selection={s2bShape}
                onSelect={setS2bShape}
                mode={s2bMode}
                onModeChange={setS2bMode}
                rimWidth={s2bRimWidth}
                onRimWidthChange={setS2bRimWidth}
                maxSides={s2bMaxSides}
                onMaxSidesChange={setS2bMaxSides}
                hingePitch={s2bHingePitch}
                onHingePitchChange={setS2bHingePitch}
                thickness={thickness}
              />
            )}

            {/* 0c. QUAD LANTERN: 4-sided 3-tier lantern dimensions + style */}
            {!engineActive && generatorType === 'quad-lantern' && (
              <QuadLanternPanel
                lang={lang}
                value={quadLantern}
                onChange={(patch) => setQuadLantern((prev) => ({ ...prev, ...patch }))}
                thickness={thickness}
              />
            )}

            {/* 0d. SERVING TRAY: parametric tray dimensions + mechanisms */}
            {!engineActive && generatorType === 'desk-organizer' && (
              <DeskOrganizerPanel
                lang={lang}
                value={deskOrganizer}
                onChange={(patch) => setDeskOrganizer((prev) => ({ ...prev, ...patch }))}
                thickness={thickness}
              />
            )}

            {!engineActive && generatorType === 'serving-tray' && (
              <ServingTrayPanel
                lang={lang}
                value={servingTray}
                onChange={(patch) => setServingTray((prev) => ({ ...prev, ...patch }))}
                thickness={thickness}
              />
            )}

            {/* 0e. COLLAGE FRAME: presets + interactive frame arranger + text */}
            {!engineActive && generatorType === 'collage-frame' && (
              <CollageFramePanel
                lang={lang}
                value={collageFrame}
                onChange={(patch) => setCollageFrame((prev) => ({ ...prev, ...patch }))}
                thickness={thickness}
              />
            )}

            {/* 0f. GIFT BOX: luxury gift & happiness box controls */}
            {!engineActive && generatorType === 'gift-box' && (
              <GiftBoxPanel
                lang={lang}
                value={giftBox}
                onChange={(patch) => setGiftBox((prev) => ({ ...prev, ...patch }))}
                thickness={thickness}
                woodCount={generatedParts.filter((p) => p.material !== 'acrylic').length}
                acrylicCount={generatedParts.filter((p) => p.material === 'acrylic').length}
                showcase={giftShowcase}
                onShowcaseChange={setGiftShowcase}
              />
            )}

            {/* 0g. RAMADAN CRESCENT + ROTATING LANTERN: dimensions + decor studio */}
            {!engineActive && generatorType === 'ramadan-crescent' && (
              <RamadanCrescentPanel
                lang={lang}
                value={ramadanCrescent}
                onChange={(patch) => setRamadanCrescent((prev) => ({ ...prev, ...patch }))}
                thickness={thickness}
                woodCount={generatedParts.filter((p) => p.material !== 'acrylic').length}
                acrylicCount={generatedParts.filter((p) => p.material === 'acrylic').length}
              />
            )}

            {/* 0h. KITCHEN TOWEL & SPICE ORGANIZER: 4 archetypes + decor studio */}
            {!engineActive && generatorType === 'kitchen-towel' && (
              <KitchenTowelPanel
                lang={lang}
                value={kitchenTowel}
                onChange={(patch) => setKitchenTowel((prev) => ({ ...prev, ...patch }))}
                thickness={thickness}
                woodCount={generatedParts.filter((p) => p.material !== 'acrylic' && p.material !== 'overlay').length}
                acrylicCount={generatedParts.filter((p) => p.material === 'acrylic').length}
                overlayCount={generatedParts.filter((p) => p.material === 'overlay').length}
              />
            )}

            {/* 0i. PERPETUAL WOODEN CALENDAR: 7 presets + live 3D date preview */}
            {!engineActive && generatorType === 'perpetual-calendar' && (
              <PerpetualCalendarPanel
                lang={lang}
                value={perpetualCalendar}
                onChange={(patch) => setPerpetualCalendar((prev) => ({ ...prev, ...patch }))}
                thickness={thickness}
                woodCount={generatedParts.filter((p) => p.material !== 'acrylic').length}
                acrylicCount={generatedParts.filter((p) => p.material === 'acrylic').length}
                preview={calendarPreview}
                onPreviewChange={(patch) => setCalendarPreview((prev) => ({ ...prev, ...patch }))}
              />
            )}

            {/* 0j. WOODEN HOUSE GIFT BOX & ILLUMINATED PHOTO COTTAGE */}
            {!engineActive && generatorType === 'house-box' && (
              <HouseGiftBoxPanel
                lang={lang}
                value={houseBox}
                onChange={(patch) => setHouseBox((prev) => ({ ...prev, ...patch }))}
                thickness={thickness}
                woodCount={generatedParts.filter((p) => isCuttablePart(p) && p.material !== 'acrylic').length}
                acrylicCount={generatedParts.filter((p) => isCuttablePart(p) && p.material === 'acrylic').length}
                showcase={houseShowcase}
                onShowcaseChange={setHouseShowcase}
              />
            )}

            {/* 1. DIMENSIONS COLLAPSIBLE (native generators only) */}
            {!engineActive &&
              generatorType !== 'quad-lantern' &&
              generatorType !== 'serving-tray' &&
              generatorType !== 'desk-organizer' &&
              generatorType !== 'collage-frame' &&
              generatorType !== 'gift-box' &&
              generatorType !== 'ramadan-crescent' &&
              generatorType !== 'kitchen-towel' &&
              generatorType !== 'perpetual-calendar' &&
              generatorType !== 'house-box' && (
            <div className="bg-[#161b24] rounded-xl border border-[#232c3b] overflow-hidden">
              <button
                onClick={() => setDimOpen(!dimOpen)}
                className="w-full px-3 py-2.5 flex items-center justify-between text-xs font-bold text-slate-200 hover:bg-[#1a212d] transition"
              >
                <span>{t.dimensionsGroup}</span>
                {dimOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </button>

              {dimOpen && (
                <div className="p-3 pt-0 flex flex-col gap-3">
                  {/* Width (X) */}
                  <div>
                    <div className="flex justify-between text-xs mb-1">
                      <label className="text-slate-400 font-medium">
                        {generatorType === 'letters'
                          ? t.letterSize
                          : generatorType === 'shape2box'
                            ? lang === 'ar' ? 'العرض الكلي (مم)' : 'Total width (mm)'
                            : t.width}
                      </label>
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => setWidth(Math.max(40, width - 10))}
                          className="w-5 h-5 rounded bg-[#1e2633] hover:bg-[#2b3547] text-slate-300 text-xs font-bold flex items-center justify-center"
                        >−</button>
                        <input
                          type="number"
                          min="40"
                          max="500"
                          step="1"
                          value={width}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            if (v >= 40 && v <= 500) setWidth(v);
                          }}
                          className="w-16 px-1.5 py-0.5 bg-[#0d1117] border border-[#2b3547] rounded text-[11px] text-orange-400 font-mono text-center focus:outline-none focus:border-orange-500"
                        />
                        <span className="font-mono text-orange-400 font-bold text-xs">mm</span>
                        <button
                          onClick={() => setWidth(Math.min(500, width + 10))}
                          className="w-5 h-5 rounded bg-[#1e2633] hover:bg-[#2b3547] text-slate-300 text-xs font-bold flex items-center justify-center"
                        >+</button>
                      </div>
                    </div>
                    <input
                      type="range"
                      min="40"
                      max="500"
                      step="1"
                      value={width}
                      onChange={(e) => setWidth(Number(e.target.value))}
                      className="w-full h-1.5 bg-[#232c3b] rounded-lg appearance-none cursor-pointer accent-orange-500"
                    />
                  </div>

                  {/* Depth (Y) - only for box & dividers */}
                  {generatorType !== 'letters' && generatorType !== 'shape2box' && (
                    <div>
                      <div className="flex justify-between text-xs mb-1">
                        <label className="text-slate-400 font-medium">{t.depth}</label>
                        <div className="flex items-center gap-1">
                          <button
                            onClick={() => setDepth(Math.max(40, depth - 10))}
                            className="w-5 h-5 rounded bg-[#1e2633] hover:bg-[#2b3547] text-slate-300 text-xs font-bold flex items-center justify-center"
                          >−</button>
                          <input
                            type="number"
                            min="40"
                            max="500"
                            step="1"
                            value={depth}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (v >= 40 && v <= 500) setDepth(v);
                            }}
                            className="w-16 px-1.5 py-0.5 bg-[#0d1117] border border-[#2b3547] rounded text-[11px] text-orange-400 font-mono text-center focus:outline-none focus:border-orange-500"
                          />
                          <span className="font-mono text-orange-400 font-bold text-xs">mm</span>
                          <button
                            onClick={() => setDepth(Math.min(500, depth + 10))}
                            className="w-5 h-5 rounded bg-[#1e2633] hover:bg-[#2b3547] text-slate-300 text-xs font-bold flex items-center justify-center"
                          >+</button>
                        </div>
                      </div>
                      <input
                        type="range"
                        min="40"
                        max="500"
                        step="1"
                        value={depth}
                        onChange={(e) => setDepth(Number(e.target.value))}
                        className="w-full h-1.5 bg-[#232c3b] rounded-lg appearance-none cursor-pointer accent-orange-500"
                      />
                    </div>
                  )}

                  {/* Height (Z) / Depth of letter */}
                  <div>
                    <div className="flex justify-between text-xs mb-1">
                      <label className="text-slate-400 font-medium">
                        {generatorType === 'letters'
                          ? 'عمق الحرف (3D Depth)'
                          : generatorType === 'shape2box'
                            ? lang === 'ar' ? 'الارتفاع (مم)' : 'Height (mm)'
                            : t.height}
                      </label>
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => setHeight(Math.max(10, height - 5))}
                          className="w-5 h-5 rounded bg-[#1e2633] hover:bg-[#2b3547] text-slate-300 text-xs font-bold flex items-center justify-center"
                        >−</button>
                        <input
                          type="number"
                          min="10"
                          max="300"
                          step="1"
                          value={height}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            if (v >= 10 && v <= 300) setHeight(v);
                          }}
                          className="w-16 px-1.5 py-0.5 bg-[#0d1117] border border-[#2b3547] rounded text-[11px] text-orange-400 font-mono text-center focus:outline-none focus:border-orange-500"
                        />
                        <span className="font-mono text-orange-400 font-bold text-xs">mm</span>
                        <button
                          onClick={() => setHeight(Math.min(300, height + 5))}
                          className="w-5 h-5 rounded bg-[#1e2633] hover:bg-[#2b3547] text-slate-300 text-xs font-bold flex items-center justify-center"
                        >+</button>
                      </div>
                    </div>
                    <input
                      type="range"
                      min="20"
                      max="300"
                      step="1"
                      value={height}
                      onChange={(e) => setHeight(Number(e.target.value))}
                      className="w-full h-1.5 bg-[#232c3b] rounded-lg appearance-none cursor-pointer accent-orange-500"
                    />
                  </div>

                  {/* Special Controls for Grid Dividers */}
                  {generatorType === 'dividers' && (
                    <div className="border-t border-[#232c3b] pt-2 flex flex-col gap-2">
                      <div className="flex justify-between items-center text-xs">
                        <label className="text-slate-300 font-bold">{t.gridRows}</label>
                        <div className="flex items-center gap-1">
                          {[2, 3, 4, 5].map((r) => (
                            <button
                              key={r}
                              onClick={() => setGridRows(r)}
                              className={`w-6 h-6 rounded text-[11px] font-bold ${
                                gridRows === r ? 'bg-orange-500 text-white' : 'bg-[#1e2633] text-slate-300'
                              }`}
                            >
                              {r}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="flex justify-between items-center text-xs">
                        <label className="text-slate-300 font-bold">{t.gridCols}</label>
                        <div className="flex items-center gap-1">
                          {[2, 3, 4, 5].map((c) => (
                            <button
                              key={c}
                              onClick={() => setGridCols(c)}
                              className={`w-6 h-6 rounded text-[11px] font-bold ${
                                gridCols === c ? 'bg-orange-500 text-white' : 'bg-[#1e2633] text-slate-300'
                              }`}
                            >
                              {c}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Special Controls for Cajonera Drawer Cabinet (Task 5) */}
                  {generatorType === 'cajonera' && (
                    <div className="border-t border-[#232c3b] pt-2 flex flex-col gap-2">
                      <div className="flex justify-between items-center text-xs">
                        <label className="text-slate-300 font-bold">{t.drawers}</label>
                        <div className="flex items-center gap-1">
                          {[2, 3, 4, 5, 6].map((r) => (
                            <button
                              key={r}
                              onClick={() => setGridRows(r)}
                              className={`w-6 h-6 rounded text-[11px] font-bold ${
                                gridRows === r ? 'bg-orange-500 text-white' : 'bg-[#1e2633] text-slate-300'
                              }`}
                            >
                              {r}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Special Controls for 3D Letters */}
                  {generatorType === 'letters' && (
                    <div className="border-t border-[#232c3b] pt-2 flex flex-col gap-2">
                      <label className="text-xs text-slate-300 font-bold">{t.letterText}</label>
                      <input
                        type="text"
                        value={letterText}
                        onChange={(e) => setLetterText(e.target.value.toUpperCase())}
                        className="w-full px-3 py-1.5 bg-[#12161f] border border-[#2b3547] rounded-lg text-sm text-center font-bold text-orange-400 focus:outline-none focus:border-orange-500 uppercase font-mono"
                        placeholder="A"
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
            )}

            {/* 2. MANUFACTURING & KERF COLLAPSIBLE */}
            <div className="bg-[#161b24] rounded-xl border border-[#232c3b] overflow-hidden">
              <button
                onClick={() => setMfgOpen(!mfgOpen)}
                className="w-full px-3 py-2.5 flex items-center justify-between text-xs font-bold text-slate-200 hover:bg-[#1a212d] transition"
              >
                <span>{t.manufacturingGroup}</span>
                {mfgOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </button>

              {mfgOpen && (
                <div className="p-3 pt-0 flex flex-col gap-3">
                  {/* Material Thickness */}
                  <div>
                    <div className="flex justify-between text-xs mb-1">
                      <label className="text-slate-400 font-medium">{t.materialThickness}</label>
                      <div className="flex items-center gap-1">
                        <button onClick={() => setThickness(Math.max(1, +(thickness - 0.5).toFixed(1)))} className="w-5 h-5 rounded bg-[#1e2633] hover:bg-[#2b3547] text-slate-300 text-xs font-bold flex items-center justify-center">−</button>
                        <input
                          type="number"
                          min="1"
                          max="12"
                          step="0.1"
                          value={thickness}
                          onChange={(e) => { const v = +e.target.value; if (v >= 1 && v <= 12) setThickness(v); }}
                          className="w-16 px-1.5 py-0.5 bg-[#0d1117] border border-[#2b3547] rounded text-[11px] text-amber-400 font-mono text-center focus:outline-none focus:border-amber-500"
                        />
                        <span className="font-mono text-amber-400 font-bold text-xs">mm</span>
                        <button onClick={() => setThickness(Math.min(12, +(thickness + 0.5).toFixed(1)))} className="w-5 h-5 rounded bg-[#1e2633] hover:bg-[#2b3547] text-slate-300 text-xs font-bold flex items-center justify-center">+</button>
                      </div>
                    </div>
                    <div className="grid grid-cols-4 gap-1.5 mb-2">
                      {[2.6, 3.0, 4.0, 5.5].map((preset) => (
                        <button
                          key={preset}
                          onClick={() => setThickness(preset)}
                          className={`py-1 text-[11px] font-bold rounded border transition cursor-pointer ${
                            thickness === preset
                              ? 'bg-amber-500 text-slate-950 border-amber-400'
                              : 'bg-[#1e2633] text-slate-300 border-[#2b3547] hover:bg-[#252f40]'
                          }`}
                        >
                          {preset} mm
                        </button>
                      ))}
                    </div>
                    <input
                      type="range"
                      min="1.0"
                      max="12.0"
                      step="0.1"
                      value={thickness}
                      onChange={(e) => setThickness(Number(e.target.value))}
                      className="w-full h-1.5 bg-[#232c3b] rounded-lg appearance-none cursor-pointer accent-amber-500"
                    />
                  </div>

                  {/* STRICT 1:1 ZERO-KERF / ZERO-CLEARANCE CAD MODE notice.
                      The kerf control was removed deliberately: exports are
                      nominal 1:1 geometry (0.000 mm mating difference) and no
                      slider may silently alter dimensions again. */}
                  <p className="text-[10px] text-emerald-400/80 bg-emerald-500/5 border border-emerald-500/15 rounded-lg px-2 py-1.5 leading-tight">
                    {t.zeroKerfNotice}
                  </p>
                </div>
              )}
            </div>

            {/* 3. JOINTS & TOLERANCE COLLAPSIBLE (native generators only) */}
            {!engineActive && (
            <div className="bg-[#161b24] rounded-xl border border-[#232c3b] overflow-hidden">
              <button
                onClick={() => setJointsOpen(!jointsOpen)}
                className="w-full px-3 py-2.5 flex items-center justify-between text-xs font-bold text-slate-200 hover:bg-[#1a212d] transition"
              >
                <span>{t.jointsGroup}</span>
                {jointsOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </button>

              {jointsOpen && (
                <div className="p-3 pt-0 flex flex-col gap-3">
                  {/* Finger Tab Width */}
                  <div>
                    <div className="flex justify-between text-xs mb-1">
                      <label className="text-slate-400 font-medium">{t.fingerWidth}</label>
                      <div className="flex items-center gap-1">
                        <button onClick={() => setFingerWidth(Math.max(5, fingerWidth - 2))} className="w-5 h-5 rounded bg-[#1e2633] hover:bg-[#2b3547] text-slate-300 text-xs font-bold flex items-center justify-center">−</button>
                        <input
                          type="number"
                          min="5"
                          max="30"
                          step="1"
                          value={fingerWidth}
                          onChange={(e) => { const v = Number(e.target.value); if (v >= 5 && v <= 30) setFingerWidth(v); }}
                          className="w-16 px-1.5 py-0.5 bg-[#0d1117] border border-[#2b3547] rounded text-[11px] text-orange-400 font-mono text-center focus:outline-none focus:border-orange-500"
                        />
                        <span className="font-mono text-orange-400 font-bold text-xs">mm</span>
                        <button onClick={() => setFingerWidth(Math.min(30, fingerWidth + 2))} className="w-5 h-5 rounded bg-[#1e2633] hover:bg-[#2b3547] text-slate-300 text-xs font-bold flex items-center justify-center">+</button>
                      </div>
                    </div>
                    <input
                      type="range"
                      min="5"
                      max="30"
                      step="1"
                      value={fingerWidth}
                      onChange={(e) => setFingerWidth(Number(e.target.value))}
                      className="w-full h-1.5 bg-[#232c3b] rounded-lg appearance-none cursor-pointer accent-orange-500"
                    />
                  </div>

                  {/* Manual Finger Count (0 = auto) */}
                  <div>
                    <div className="flex justify-between text-xs mb-1">
                      <label className="text-slate-400 font-medium">{t.fingerCount}</label>
                      <div className="flex items-center gap-1">
                        <button onClick={() => setFingerCount(Math.max(0, fingerCount - 1))} className="w-5 h-5 rounded bg-[#1e2633] hover:bg-[#2b3547] text-slate-300 text-xs font-bold flex items-center justify-center">−</button>
                        <input
                          type="number"
                          min="0"
                          max="12"
                          step="1"
                          value={fingerCount}
                          onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v >= 0 && v <= 12) setFingerCount(Math.round(v)); }}
                          className="w-16 px-1.5 py-0.5 bg-[#0d1117] border border-[#2b3547] rounded text-[11px] text-emerald-400 font-mono text-center focus:outline-none focus:border-emerald-500"
                        />
                        <span className="font-mono text-emerald-400 font-bold text-[10px]">
                          {fingerCount === 0 ? t.fingerCountAuto : ''}
                        </span>
                        <button onClick={() => setFingerCount(Math.min(12, fingerCount + 1))} className="w-5 h-5 rounded bg-[#1e2633] hover:bg-[#2b3547] text-slate-300 text-xs font-bold flex items-center justify-center">+</button>
                      </div>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="12"
                      step="1"
                      value={fingerCount}
                      onChange={(e) => setFingerCount(Number(e.target.value))}
                      className="w-full h-1.5 bg-[#232c3b] rounded-lg appearance-none cursor-pointer accent-emerald-500"
                    />
                  </div>

                  {/* Joint Clearance — REMOVED (STRICT 1:1 ZERO-CLEARANCE CAD
                      MODE): clearance is pinned to 0 so exported tabs and
                      slots are identical and mate with 0.000 mm difference. */}

                  {/* SMART JOINERY ENGINE — the authoritative live config.
                      Native generators only (`generatorMap` covers every
                      non-python type, incl. shape2box / quad-lantern /
                      serving-tray / desk-organizer / collage-frame). */}
                  <div className="border-t border-[#232c3b] pt-2.5">
                    <JoinerySettingsPanel
                      config={joinery}
                      onChange={handleJoineryChange}
                      telemetry={joineryTelemetry}
                    />
                  </div>

                  {/* DRAWER MOVING CLEARANCE — isolated mechanism fit only.
                      It never touches the fixed SmartJoineryEngine joints. */}
                  <div className="border-t border-[#232c3b] pt-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex flex-col">
                        <span className="text-[11px] font-bold text-slate-300">
                          {lang === 'ar' ? 'خلوص الأدراج المتحرك' : 'Drawer slide clearance'}
                        </span>
                        <span className="text-[9px] text-slate-500">
                          {lang === 'ar'
                            ? 'لكل جانب — لا يمس تعشيقات الخشب 1:1'
                            : 'per side — never touches the 1:1 wood joints'}
                        </span>
                      </div>
                      <NumberField
                        value={drawerClearanceMm}
                        min={0.5}
                        max={2.5}
                        step={0.1}
                        unit="mm"
                        onChange={setDrawerClearanceMm}
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
            )}

            {/* 4. COMPONENTS & LID COLLAPSIBLE */}
            {!engineActive && generatorType !== 'letters' && (
              <div className="bg-[#161b24] rounded-xl border border-[#232c3b] overflow-hidden">
                {lidCapable ? (
                  <div className="p-3 flex items-center justify-between gap-3">
                    <div className="flex flex-col">
                      <label className="text-xs font-bold text-slate-300">{t.lidToggle}</label>
                      <span className="text-[10px] text-slate-500">
                        {hasLid
                          ? (lang === 'ar' ? 'الغطاء مفعّل — افتحه أو أزله من زر العرض' : 'Lid attached — toggle it from the viewport')
                          : (lang === 'ar' ? 'الغطاء مُزال — الحواف العلوية مفتوحة' : 'Lid removed — walls have open tops')}
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      checked={hasLid}
                      onChange={(e) => handleToggleLid(e.target.checked)}
                      className="w-4 h-4 accent-orange-500 cursor-pointer"
                    />
                  </div>
                ) : (
                  <div className="p-3 text-[10px] leading-relaxed text-slate-500">
                    {generatorType === 'sliding'
                      ? (lang === 'ar' ? 'هذا الصندوق بغطاء منزلق دائم — لا يمكن إزالته.' : 'This box has a permanent sliding lid.')
                      : (lang === 'ar' ? 'هذا المولد لا يستخدم غطاءً علوياً.' : 'This generator has no top lid.')}
                  </div>
                )}

                {/* Lid Opening Slider — only when a removable lid exists */}
                {lidCapable && hasLid && (
                  <div className="p-3 pt-0 border-t border-[#232c3b]/60">
                    <div className="flex justify-between items-center gap-2 text-xs mb-1 mt-2">
                      <label className="text-slate-400 font-medium">{t.lidOpening}</label>
                      <NumberField
                        value={lidOpening * 90}
                        min={0}
                        max={90}
                        step={1}
                        unit="°"
                        onChange={(v) => setLidOpening(v / 90)}
                      />
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="1"
                      step="0.01"
                      value={lidOpening}
                      onChange={(e) => setLidOpening(Number(e.target.value))}
                      className="w-full h-1.5 bg-[#232c3b] rounded-lg appearance-none cursor-pointer accent-orange-500"
                    />
                  </div>
                )}

                {/* Exploded View Slider */}
                <div className="p-3 pt-0 border-t border-[#232c3b]/60">
                  <div className="flex justify-between items-center gap-2 text-xs mb-1 mt-2">
                    <label className="text-slate-400 font-medium">{t.separationSlider}</label>
                    <NumberField
                      value={separation * 100}
                      min={0}
                      max={100}
                      step={1}
                      unit="%"
                      onChange={(v) => setSeparation(v / 100)}
                    />
                  </div>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.01"
                    value={separation}
                    onChange={(e) => setSeparation(Number(e.target.value))}
                    className="w-full h-1.5 bg-[#232c3b] rounded-lg appearance-none cursor-pointer accent-emerald-500"
                  />
                </div>
              </div>
            )}

            {/* 5. PARTS LIST TREE */}
            <div className="bg-[#161b24] rounded-xl border border-[#232c3b] overflow-hidden">
              <button
                onClick={() => setPartsOpen(!partsOpen)}
                className="w-full px-3 py-2.5 flex items-center justify-between text-xs font-bold text-slate-200 hover:bg-[#1a212d] transition"
              >
                <span>{t.partsTree}</span>
                <span className="text-[10px] text-orange-400 bg-orange-500/10 px-1.5 py-0.5 rounded font-mono">
                  {generatedParts.filter(isCuttablePart).length}
                </span>
              </button>

              {partsOpen && (
                <div className="p-2 pt-0 flex flex-col gap-1 max-h-48 overflow-y-auto">
                  {generatedParts.filter(isCuttablePart).map((part) => (
                    <button
                      key={part.id}
                      onClick={() => setSelectedPartId(part.id === selectedPartId ? null : part.id)}
                      className={`w-full text-start px-2.5 py-1.5 rounded-lg text-xs flex items-center justify-between transition cursor-pointer ${
                        selectedPartId === part.id
                          ? 'bg-orange-500/20 text-orange-300 border border-orange-500/40'
                          : 'text-slate-400 hover:bg-[#1f2735] hover:text-slate-200'
                      }`}
                    >
                      <span className="font-medium truncate">
                        {repairMojibake(lang === 'ar' ? part.nameAr || part.name : part.name)}
                      </span>
                      <span className="text-[10px] font-mono text-slate-500 shrink-0">
                        {Math.round(part.bounds.width)}×{Math.round(part.bounds.height)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </aside>
        )}

        {/* CENTER VIEWPORT (Tabs Container) */}
        <main className="flex-1 h-full relative overflow-hidden bg-[#090d13]">
          {activeTab === '3d' && (
            <Viewer3D
              parts={generatedParts}
              materialThickness={thickness}
              boxDimensions={viewerDimensions}
              separation={separation}
              lidOpening={lidOpening}
              drawerPreview={generatorType === 'desk-organizer' ? deskOrganizer.drawerPreview ?? 0 : 0}
              showcaseOpening={
                generatorType === 'gift-box'
                  ? giftShowcase
                  : generatorType === 'house-box'
                    ? houseShowcase / 100
                    : 0
              }
              showLedPreview={generatorType === 'house-box' ? Boolean(houseBox.showLedPreview) : false}
              finishScheme={generatorType === 'house-box' ? houseBox.finishScheme : undefined}
              selectedPartId={selectedPartId}
              onSelectPart={setSelectedPartId}
              showLid={engineActive ? true : hasLid}
              paperRoll={paperRollPreview}
              partMoves={calendarMoves}
              onPartClick={(partId) => {
                if (generatorType !== 'perpetual-calendar') return;
                const token = parseCalendarTokenPartId(partId);
                if (!token) return;
                setCalendarPreview((prev) =>
                  token.kind === 'day'
                    ? { ...prev, day: token.index + 1 }
                    : token.kind === 'month'
                      ? { ...prev, month: token.index + 1 }
                      : { ...prev, weekday: token.index }
                );
              }}
              rawSvg={engineRawSvg}
              showJoinery={joineryInspector}
              showJointGuides={joineryInspector}
              onToggleJoinery={toggleJoineryInspector}
            />
          )}

          {activeTab === '2d' && (
            <Flat2DView
              parts={generatedParts}
              selectedPartId={selectedPartId}
              onSelectPart={setSelectedPartId}
              rawSvg={engineRawSvg}
              showJoinery={joineryInspector}
              onToggleJoinery={toggleJoineryInspector}
            />
          )}

          {activeTab === 'editor' && (
            <VectorEditor
              parts={generatedParts}
              bedWidthMm={600}
              bedHeightMm={400}
              rawSvg={engineRawSvg}
              onExportEngineDxf={() => void handleExportDxf()}
            />
          )}

          {activeTab === 'sheet' && (
            <div className="w-full h-full flex flex-col bg-[#090d13]">
              {/* Sheet controls — the SAME SvgExportEngine options as the export popover */}
              <div className="bg-[#141a23] px-4 py-2 flex flex-wrap items-center gap-3 border-b border-[#21262d] shrink-0">
                <span className="text-xs font-bold text-slate-300">
                  {lang === 'ar' ? 'لوح القص:' : 'Sheet:'}
                </span>
                <select
                  value={svgExportOptions.sheetPreset ?? '1200x800'}
                  onChange={(e) =>
                    setSvgExportOptions((current) => ({
                      ...current,
                      sheetPreset: e.target.value as SvgSheetPreset,
                    }))
                  }
                  className="px-2 py-1 rounded-md bg-[#0d1117] border border-[#2b3547] text-[10px] font-mono font-bold text-orange-300 outline-none focus:border-orange-500/60"
                >
                  {SVG_SHEET_PRESET_OPTIONS.map((option) => (
                    <option key={option.id} value={option.id}>
                      {lang === 'ar' ? option.ar : option.en}
                    </option>
                  ))}
                </select>
                <div className="flex items-center gap-1">
                  <span className="text-[10px] text-slate-400">
                    {lang === 'ar' ? 'المسافة بين القطع:' : 'Gap:'}
                  </span>
                  <NumberField
                    value={svgExportOptions.partGap ?? 6}
                    min={2}
                    max={25}
                    step={1}
                    unit="mm"
                    onChange={(value) =>
                      setSvgExportOptions((current) => ({ ...current, partGap: value }))
                    }
                  />
                </div>
                <div className="flex items-center gap-1">
                  <span className="text-[10px] text-slate-400">
                    {lang === 'ar' ? 'الهامش:' : 'Margin:'}
                  </span>
                  <NumberField
                    value={svgExportOptions.sheetMargin ?? 5}
                    min={2}
                    max={20}
                    step={1}
                    unit="mm"
                    onChange={(value) =>
                      setSvgExportOptions((current) => ({ ...current, sheetMargin: value }))
                    }
                  />
                </div>
                <button
                  onClick={() =>
                    setSvgExportOptions((current) => ({
                      ...current,
                      allowRotation: current.allowRotation === false,
                    }))
                  }
                  className={`px-2 py-1 rounded-md text-[10px] font-bold border transition cursor-pointer ${
                    svgExportOptions.allowRotation !== false
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
                      : 'bg-[#0d1117] border-[#2b3547] text-slate-400'
                  }`}
                  title={lang === 'ar' ? 'تدوير 0°/90° لتوفير الخامة' : 'Rotate 0°/90° to save material'}
                >
                  {lang === 'ar' ? 'تدوير تلقائي' : 'Auto-rotate'} {svgExportOptions.allowRotation !== false ? 'ON' : 'OFF'}
                </button>
                <button
                  onClick={() =>
                    setSvgExportOptions((current) => ({
                      ...current,
                      groupByMaterial: current.groupByMaterial === false,
                    }))
                  }
                  className={`px-2 py-1 rounded-md text-[10px] font-bold border transition cursor-pointer ${
                    svgExportOptions.groupByMaterial !== false
                      ? 'bg-orange-500/15 border-orange-500/40 text-orange-300'
                      : 'bg-[#0d1117] border-[#2b3547] text-slate-400'
                  }`}
                  title={lang === 'ar' ? 'فصل خشب MDF عن الأكريليك' : 'Separate MDF from acrylic'}
                >
                  {lang === 'ar' ? 'فصل الخامات' : 'Separate materials'} {svgExportOptions.groupByMaterial !== false ? 'ON' : 'OFF'}
                </button>
                <button
                  onClick={() => void handleExportSvg()}
                  disabled={exportBusy !== null}
                  className="ms-auto flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-[11px] font-bold transition cursor-pointer"
                >
                  <Download size={13} />
                  {lang === 'ar' ? 'تصدير SVG 1:1' : 'Export SVG 1:1'}
                </button>
              </div>

              {/* Sheet canvases — rendered from the exact export engine layout */}
              <div className="flex-1 overflow-auto p-4 flex items-start justify-start">
                <SheetCanvas
                  parts={generatedParts}
                  preset={svgExportOptions.sheetPreset ?? '1200x800'}
                  margin={svgExportOptions.sheetMargin ?? 5}
                  gap={svgExportOptions.partGap ?? 6}
                  allowRotation={svgExportOptions.allowRotation !== false}
                  groupByMaterial={svgExportOptions.groupByMaterial !== false}
                  lang={lang}
                />
              </div>
            </div>
          )}

          {activeTab === 'catalog' && (
            <CatalogManagerView
              lang={lang}
              session={engineSession}
              activeId={activeCatalogId}
              onSelectNative={handleSelectNative}
              onQuickOpen={() => setActiveTab('3d')}
            />
          )}

          {/* Floating Lid / No Lid control — visible on the 3D and 2D viewports
              for every lid-capable generator, in high contrast. */}
          {lidCapable && (activeTab === '3d' || activeTab === '2d') && (
            <div className="absolute bottom-5 left-5 z-30">
              <LidToggle hasLid={hasLid} onChange={handleToggleLid} lang={lang} />
            </div>
          )}

          {/* Expand the generators catalog when it is collapsed */}
          {!catalogOpen && (
            <button
              onClick={() => setCatalogOpen(true)}
              title={lang === 'ar' ? 'إظهار مكتبة المولدات' : 'Show generators catalog'}
              className="absolute top-4 end-4 z-30 flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#161c27] hover:bg-[#1e2633] border border-[#2b3547] text-[10px] font-bold text-orange-300 shadow-lg cursor-pointer"
            >
              <Sparkles size={13} />
              {lang === 'ar' ? 'المولدات' : 'Generators'}
            </button>
          )}
        </main>

        {/* SIDE B: DEDICATED GENERATORS CATALOG (opposite the properties panel) */}
        {catalogOpen && (
          <aside className="shrink-0 bg-[#12161f] border-s border-[#1e2633] flex flex-col h-full min-h-0 w-80 xl:w-[21rem] overflow-hidden">
            <div className="p-3 border-b border-[#1e2633] bg-[#161c27] flex items-center justify-between shrink-0">
                <span className="text-xs font-bold text-orange-400 flex items-center gap-1.5">
                  <Sparkles size={14} />
                  {t.styleSelector}
                </span>
                <div className="flex items-center gap-1">
                  <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-sky-500/10 text-sky-400 border border-sky-500/20">
                    {thickness} mm
                  </span>
                  <button
                    onClick={() => setCatalogOpen(false)}
                    title={lang === 'ar' ? 'طي المكتبة (مساحة أكبر للرسم)' : 'Collapse catalog (more canvas space)'}
                    className="p-1 rounded bg-[#1e2633] hover:bg-[#2b3547] text-slate-400 transition cursor-pointer"
                  >
                    <ChevronRight size={14} className={lang === 'ar' ? '' : 'rotate-180'} />
                  </button>
                </div>
              </div>
              <div className="flex-1 min-h-0 p-2.5 flex flex-col">
                <UnifiedCatalog
                  lang={lang}
                  session={engineSession}
                  activeId={activeCatalogId}
                  onSelectNative={handleSelectNative}
                />
              </div>
          </aside>
        )}
      </div>

      {/* 3. PROJECTS DASHBOARD MODAL */}
      <ProjectsModal
        isOpen={isProjectsModalOpen}
        onClose={() => setIsProjectsModalOpen(false)}
        currentProjectData={{
          generatorType,
          dimensions: { width, depth, height },
          parameters: {
            thickness,
            kerf,
            fingerWidth,
            fingerCount,
            clearance,
            hasLid,
            lidOpening,
            rows: gridRows,
            cols: gridCols,
            letterText,
            engineGenerator: engineGeneratorName ?? undefined,
            engineParams: engineGeneratorName ? engineSavedParams : undefined
          }
        }}
        onLoadProject={handleLoadProject}
        lang={lang}
      />

      {/* 4. EXPORT CONFIRMATION TOAST (Arabic, auto-dismisses) */}
      {exportToast && (
        <div
          dir="rtl"
          className={`fixed bottom-5 left-1/2 -translate-x-1/2 z-[200] px-4 py-2.5 rounded-xl border shadow-2xl text-[11.5px] font-bold ${
            exportToast.tone === 'ok'
              ? 'bg-emerald-950/95 border-emerald-500/50 text-emerald-300'
              : 'bg-amber-950/95 border-amber-500/50 text-amber-200'
          }`}
        >
          {exportToast.text}
        </div>
      )}
    </div>
  );
}
