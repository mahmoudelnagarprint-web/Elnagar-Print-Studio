/**
 * Elnagar Print Laser Studio - Engine 2D Types
 * Mathematical and geometric data structures for laser cutting CAD.
 */

export type Point2D = [number, number];

/* ────────────────────────────────────────────────────────────────────────── */
/*  SmartJoineryEngine — the ONE authoritative configuration contract         */
/*  (pure data; lives here so Part2D/GeneratorParams stay dependency-free)    */
/* ────────────────────────────────────────────────────────────────────────── */

export type JoineryDistributionMode = 'auto' | 'fixed_width' | 'fixed_count';
export type TabDepthMode = 'flush' | 'recessed' | 'protruding';
export type CornerReliefMode = 'sharp' | 'micro_fillet';

export interface JoineryConfig {
  /** Material thickness t. The workshop default is 2.6 mm. */
  thickness: number;
  /** How tabs are distributed along an edge. */
  distributionMode: JoineryDistributionMode;
  /** Target width in `auto`, exact width in `fixed_width` (mm). */
  tabWidth: number;
  /** Exact tabs per edge in `fixed_count` (clamped on short edges). */
  fingerCount: number;
  /** Minimum solid shoulder from a panel corner before the first tab (mm). */
  cornerMargin: number;
  /** Gap between tabs as a multiple of the tab width. */
  gapRatio: number;
  /** Hard structural floor for a cuttable tab width (mm). */
  minTabWidth: number;
  /** Flush = exactly t; recessed/protruding add `tabDepthDelta`. */
  tabDepthMode: TabDepthMode;
  /** Signed extra tab depth for decorative protruding/recessed tenons (mm). */
  tabDepthDelta: number;
  /** Sharp corners for pure zero-kerf laser cutting (optional micro fillet). */
  cornerRelief: CornerReliefMode;
  /** Laser beam width (full kerf, mm). 0 = strict 1:1 CAD mode. */
  kerf: number;
  /** Fit clearance (mm), widens the female slot only. */
  clearance: number;
}

export interface BoundingBox2D {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export type LaserLayerType = 'cut' | 'score' | 'engrave';

/* ────────────────────────────────────────────────────────────────────────── */
/*  SmartJoineryEngine telemetry contract                                    */
/*  (defined here so Part2D stays a pure serialisable data structure; the     */
/*  engine imports and re-exports these types.)                               */
/* ────────────────────────────────────────────────────────────────────────── */

/** Axis-aligned (optionally rotated) rectangle in panel-local millimetres. */
export interface JointRect {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Rotation about the rect centre in radians (angled / sloped joints). */
  angle?: number;
}

export type JointRecordType = 'finger' | 'mortise' | 'half_lap' | 'curved' | 'angled';
export type JointRecordStatus = 'ok' | 'clamped' | 'warning';

/**
 * One registered structural joint pair: the male tab on `malePartId` and the
 * receiving female slot on `femalePartId`. Every emitted joint records both
 * local centres so 3D world-space mating can be verified independently.
 */
export interface JointRecord {
  id: string;
  type: JointRecordType;
  malePartId: string;
  femalePartId: string;
  /** Nominal male tab width along the edge (mm). */
  tabWidth: number;
  /** Nominal female slot width including fit clearance (mm). */
  slotWidth: number;
  tabDepth: number;
  slotDepth: number;
  /** Tab centre in the male panel's local millimetres. */
  maleLocalCenter: Point2D;
  /** Slot centre in the female panel's local millimetres. */
  femaleLocalCenter: Point2D;
  status: JointRecordStatus;
  warningReason?: string;
  maleNormal?: Point2D;
  femaleNormal?: Point2D;
  maleRect?: JointRect;
  femaleRect?: JointRect;
  kerf?: number;
  clearance?: number;
}

export interface Contour2D {
  id: string;
  points: Point2D[];
  isHole: boolean;
  closed: boolean;
  layer?: LaserLayerType;
}

/** Physical role of one panel inside a five-piece sliding drawer. */
export type DrawerPanelRole = 'bottom' | 'side-left' | 'side-right' | 'back' | 'front' | 'handle' | 'plaque';

/**
 * Drawer / mechanism metadata carried by every part that belongs to a moving
 * drawer. The 3D viewer groups parts by `drawerId` and slides them along the
 * exact unit `slideDirection` by `maxSlideDistance` (0.70 × drawer depth).
 * Clearance envelope fields document the real, isolated moving fits.
 */
export interface PartMeta {
  /** One physical drawer, shared by all five+ of its panels. */
  drawerId?: string;
  /** Optional looser group tag (kept for future multi-drawer mechanisms). */
  drawerGroupId?: string;
  drawerRole?: DrawerPanelRole;
  /** Unit outward glide axis in world/part coordinates. */
  slideAxis?: [number, number, number];
  /** Unit outward slide direction (same as slideAxis, explicit alias). */
  slideDirection?: [number, number, number];
  /** Optional per-part explosion direction override (3-D preview only). */
  explodeVector?: [number, number, number];
  /** Maximum travel at 100 % open (mm); 0.70 × drawer outer depth. */
  maxSlideDistance?: number;
  /** Exact receiving-bay opening this drawer was sized from (mm). */
  bayInnerW?: number;
  bayInnerH?: number;
  bayInnerD?: number;
  /** Drawer outer envelope (mm). */
  drawerOuterW?: number;
  drawerOuterH?: number;
  drawerOuterD?: number;
  /** Isolated MOVING clearances used to compute the envelope (mm). */
  sideSlideClearance?: number;
  topSlideClearance?: number;
  rearStopClearance?: number;
  /* ── Rotational hinge mechanisms (lids / doors) ────────────────────────── */
  /** One physical hinged assembly (lid, left door, right door, …). */
  hingeGroupId?: string;
  /** True hinge pivot in world millimetres (rotation axis passes through it). */
  hingePivotWorld?: [number, number, number];
  /** Unit rotation axis in world coordinates (e.g. [1,0,0] lid, [0,1,0] door). */
  hingeAxis?: [number, number, number];
  /** Maximum opening angle in degrees (95 lid, 105/110 doors). */
  maxOpenAngleDeg?: number;
  /** +1 / −1: sign of the rotation about `hingeAxis` when opening. */
  hingeDirection?: 1 | -1;
  /**
   * OPTIONAL nested hinge: this hinge group is parented to another hinge
   * group's pivot, so a secondary mechanism (the house's hasp bar on the roof
   * lid) follows the primary rotation before applying its own. The viewer
   * attaches the child pivot inside the parent pivot with a relative offset.
   */
  hingeParentGroupId?: string;
  /** Vertical lift mechanism group (rigid lift-off lids). */
  liftGroupId?: string;
  /** Maximum vertical travel in mm at 100 % open. */
  liftDistanceMm?: number;
  /**
   * VISUAL-ONLY warm LED marker (preset 2 & the toggleable preset 1 preview).
   * The 3-D viewer draws translucent amber diffuser panes in the part's window
   * holes and a subtle point light. Never exported to SVG / DXF / nesting.
   */
  ledGlow?: boolean;
  /**
   * Continuous turntable group. Every part sharing this id is parented to ONE
   * vertical-axis pivot in the 3D viewer and spins at `spinRpm` (default 6 RPM).
   */
  spinGroupId?: string;
  /** Rotation speed in revolutions per minute (default 6). */
  spinRpm?: number;
  /** World-space point the spin pivot passes through (default assembly 0,0,0). */
  spinAxisWorld?: [number, number, number];
  /** Unit rotation axis in world coordinates (default +Y [0,1,0]). */
  spinAxisDir?: [number, number, number];
  /**
   * Optional 3D bend-path metadata for living-hinge flex wraps. The 2D / DXF /
   * SVG cut layout always keeps the part as a FLAT laser strip with a real
   * living-hinge slit lattice; the 3D preview renders the strip as a smooth
   * curved ribbon following `pathPoints` instead of a flat plank.
   */
  curvedBand3D?: {
    /** Ordered 2D bend path (in the band's bend plane). */
    pathPoints: [number, number][];
    /** Band width, i.e. the distance between the two long parallel edges. */
    height: number;
    plane: 'xy_extrude_z' | 'xz_extrude_y';
    /** For `xy_extrude_z`: world Z centre of the extruded ribbon. */
    zCenter?: number;
    /** For `xz_extrude_y`: world Y of the ribbon's bottom face. */
    yBottom?: number;
    /** Arc-length intervals in [unit steps of path points] with flex slits. */
    flexRanges?: [number, number][];
    /** Living-hinge slit pitch in mm (for the stripe rendering). */
    slitPitch?: number;
    /** Kerf slit width in mm (default 0.9) used by the 3D stripe renderer. */
    slitWidth?: number;
    /** True when the bend path is a closed loop (last point joins the first). */
    closed?: boolean;
    /**
     * Real 3D cut-outs in DEVELOPED band coordinates: `s` is the arc-length
     * from the path start (mm) and `y` is measured up from the band bottom.
     * The 3D ribbon renderer removes exactly these patches, so a drawer port
     * becomes a real hole rather than a painted-on decal.
     */
    openings?: { s0: number; s1: number; y0: number; y1: number }[];
    /**
     * How the preview explodes this band. `normal` slides it off its face
     * normal; `radial_xz` / `radial_xy` scale it outward about `explodeOrigin`
     * so a wrap never flies off toward -X.
     */
    explodeMode?: 'normal' | 'radial_xz' | 'radial_xy';
    /** Centre for radial explosion (world XZ for radial_xz, XY for radial_xy). */
    explodeOrigin?: [number, number];
    /** Exact tab stations along the developed band (mm from the path start). */
    tabStations?: number[];
    /** Shared tab / slot width in mm, so the parity gate can prove 1:1. */
    slotWidth?: number;
    /** Optional wood tone tag: 'walnut' renders dark in the 3D preview. */
    woodTone?: 'walnut' | 'oak' | null;
  };
  /** Optional surface tone hint for the 3D preview (e.g. 'walnut'). */
  surfaceTone?: string;
  /**
   * VISUAL-ONLY preview flag, generator-agnostic. A preview-only part is drawn
   * by the 3D viewer exactly like `renderOnly`, but it is never a cut part: it
   * must not reach SVG / DXF export, sheet nesting, the 2D flat view or any
   * part count. `isCuttablePart()` (svg-export-engine.ts) is the single
   * predicate every 2D consumer filters through.
   */
  previewOnly?: boolean;
  /** Free-form producer tag (e.g. 'serving-tray', 'cajonera'). */
  source?: string;
  /**
   * VISUAL-ONLY 3D reference cylinder (paper-towel roll). The viewer draws it
   * as a translucent mesh; it is never a cut part and never reaches SVG / DXF.
   */
  paperRollPreview?: {
    center: [number, number, number];
    axis: 'x' | 'y';
    diameter: number;
    length: number;
  };
}

export interface Part2D {
  id: string;
  name: string;
  nameAr?: string;
  materialThickness: number;
  contours: Contour2D[];
  bounds: BoundingBox2D;
  quantity?: number;
  /**
   * Optional sheet material tag. `acrylic` parts render frosted/clear in the
   * 3D preview (lids, knobs); everything else defaults to wood/mdf.
   */
  material?: 'mdf' | 'acrylic' | 'overlay';
  /**
   * Optional override for the 3D extrusion depth. Parts whose physical length
   * runs along the extrusion axis (hinge pins) set this; every other part
   * extrudes by `materialThickness`.
   */
  extrudeDepth?: number;
  /**
   * 3D-preview-only helper geometry (e.g. translucent photo placeholders).
   * Render-only parts must never be exported, nested or counted as cut pieces.
   */
  renderOnly?: boolean;
  /**
   * Mechanism metadata (drawer id, slide direction/distance, bay envelope).
   * Consumed by the interactive 3D viewer and the drawer/grounding auditor.
   */
  meta?: PartMeta;
  /**
   * SmartJoineryEngine telemetry: every structural joint this part takes part
   * in (as male, female, or both). Populated by the generators through
   * `attachJointRecords`; consumed by the live inspector, the cutout keep-out
   * API and the CLI world-space verifier. Never affects export geometry.
   */
  joints?: JointRecord[];
  // Position and orientation in 3D assembly space
  assemblyTransform?: {
    position: [number, number, number];
    rotation: [number, number, number];
    /** Outward normal vector for explosion direction in 3D viewer */
    normal?: [number, number, number];
    /**
     * Lid motion for variant boxes (Task 4). `hinge` pivots the part about a
     * world axis through `origin` (right-hand rule, positive angle opens);
     * `slide` translates the part along `axis` by `distance * lidOpening`.
     */
    kinematics?: {
      type: 'hinge';
      origin: [number, number, number];
      axis?: [number, number, number];
      /** Total opening angle in radians (default π/2). */
      openAngle?: number;
    } | {
      type: 'slide';
      axis: [number, number, number];
      distance: number;
    };
    /**
     * Living-hinge bend (Task 4 flex corners): the flat strip wraps around a
     * vertical axis at (cx, cz). Local +x is arc length; the strip runs from
     * angle `startDeg + sweepDeg` down to `startDeg` (facets sample it in
     * between), with the strip's centre plane at `radius` and its 2D y-centre
     * at world height `y`.
     */
    bend?: {
      cx: number;
      cz: number;
      y: number;
      radius: number;
      startDeg: number;
      sweepDeg: number;
      facets: number;
    };
    /**
     * Continuous swept wall shell (Shape2Box living-hinge mode). The flat
     * living-hinge strip is a single cut piece on the bed, but in 3D it wraps
     * around the silhouette perimeter into a closed vertical shell. `path` is
     * the centreline in world XZ (x → world X, y → world Z); the ribbon is
     * extruded vertically between `yBottom` and `yTop` with the given
     * `thickness`. A path whose first and last points coincide is closed.
     */
    shell?: {
      path: Point2D[];
      yBottom: number;
      yTop: number;
      thickness: number;
      /**
       * Living-hinge kerf slits mapped onto the shell: `x` is the arc length
       * along `path` (mm from the path start), [y0, y1] the world-Y span.
       */
      slits?: { x: number; y0: number; y1: number }[];
      /** Slit kerf width in mm (default 0.35). */
      slitWidth?: number;
    };
  };
}

export interface KerfOptions {
  kerfMm: number;
  autoDetectHoles?: boolean;
  miterLimit?: number;
}

export interface FingerJointConfig {
  edgeLength: number;
  materialThickness: number;
  targetFingerWidth?: number;
  fingerCount?: number;
  clearanceMm?: number;
  kerfMm?: number;
  maleStarts?: boolean;
  cornerMarginMm?: number;
  /** Live studio-wide engine configuration (overrides the legacy fields). */
  joinery?: Partial<JoineryConfig>;
}

export interface FingerSpan {
  start: number;
  end: number;
  isTab: boolean;
  width: number;
}

export interface EdgeJointResult {
  spans: FingerSpan[];
  pathSegments: Point2D[];
  totalTabs: number;
  actualFingerWidth: number;
}

export interface HalfLapDividerConfig {
  length: number;
  height: number;
  materialThickness: number;
  slotPositions: number[]; // X locations of intersecting slots
  slotFromTop?: boolean;   // true = slot cuts down from top (to middle), false = cuts up from bottom
  clearanceMm?: number;
  kerfMm?: number;
  /** Optional tenon width/height on both ends that enters a wall slot. */
  endTabWidth?: number;
  endTabLength?: number;
}

/**
 * Optional interior wall slots that receive divider end tenons.
 * Positions are given in world millimetres.
 */
export interface InteriorSlotSpec {
  /** World X positions of the Y-dividers → holes in the front/back walls. */
  frontBackX?: number[];
  /** World Z positions of the X-dividers → holes in the left/right walls. */
  leftRightZ?: number[];
  /** Divider tenon width along the wall height. */
  tabWidth: number;
  /**
   * Task 5 (Cajonera): world-Y heights of horizontal shelf tenons that enter
   * the left/right walls at mid-depth. Absent → no shelf slots.
   */
  leftRightShelvesY?: number[];
  /** Shelf tenon width along the wall depth (world Z). */
  shelfTabWidth?: number;
  /**
   * Task 5 (Cajonera): closed CCW window contours in front-wall local
   * millimetres ([0..W] × [0..H]) punched as inner loops into the front wall.
   * Absent → the front wall stays byte-for-byte the verified Task 2 panel.
   */
  frontWindows?: Point2D[][];
}

export interface ExportOptions {
  units?: 'mm' | 'inch';
  dxfVersion?: 'R12' | 'R14';
  separateLayersByColor?: boolean;
  bedWidth?: number;
  bedHeight?: number;
}
