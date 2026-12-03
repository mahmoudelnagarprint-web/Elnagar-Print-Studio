/**
 * Cajonera Drawer Cabinet Generator (Task 5).
 *
 * A multi-drawer cabinet assembled from the verified Task 2 carcass and the
 * verified Task 3 tenon conventions — no new joint math:
 *
 *  - Carcass: the interlocking finger-jointed box (bottom, four walls and an
 *    optional top when `hasLid`). Panels are byte-for-byte the verified ones.
 *  - `drawers` cavities are separated by `drawers - 1` horizontal shelves.
 *    Each shelf is the verified half-lap divider plate laid flat (local X =
 *    world X, local Y = world Z) whose end tenons seat in slots cut through
 *    the left/right walls at mid-depth — the exact grid-divider slot
 *    convention rotated into the horizontal plane.
 *  - Every cavity receives a drawer front seated CO-PLANAR inside a window
 *    cut through the front wall (same slab, so the tab/hole boolean is the
 *    verified rectangle convention). Two tabs per front — top at ¼ width and
 *    bottom at ¾ width so neighbouring tabs never meet inside the shared
 *    rail — protrude into matching notches, fixing each front flush.
 *
 * Kerf compensation is deliberately NOT applied here; the app compensates the
 * registry output exactly once (App.tsx).
 */

import type { Part2D, JointRecord, Point2D } from '../engine-2d/types';
import type { GeneratorParams } from './index';
import {
  FingerJointSolver,
  rectPoints,
  toPath,
  unionPolygons,
  boundsOf
} from '../engine-2d/joint-solver';
import {
  attachJointRecords,
  buildWorldMatingPair,
  planEdgeIntervals,
  resolveJoineryConfig,
} from '../engine-2d/joinery-engine';
import {
  DRAWER_BOTTOM_RISE_MM,
  DRAWER_SLIDE_RATIO,
  buildFivePieceDrawer,
  resolveDrawerSlideClearances,
} from '../engine-2d/drawer-box';

export function cajoneraGenerator(params: GeneratorParams): Part2D[] {
  const {
    width: W,
    depth: D,
    height: H,
    thickness: t,
    fingerWidth = Math.max(t * 2.5, 8),
    fingerCount,
    clearance = 0, // STRICT 1:1 CAD MODE — zero clearance
    hasLid = true,
    gridRows = 3
  } = params;

  // Six thicknesses of width/height keep the corner finger bands and the
  // drawer-face rails separate.
  if (!(W > 6 * t) || !(D > 2 * t) || !(H > 6 * t)) {
    throw new Error('Cajonera width/height must exceed six material thicknesses.');
  }

  const drawers = Math.max(1, Math.round(gridRows));

  // Interior envelope (world Y).
  const innerW = W - 2 * t;
  const innerD = D - 2 * t;
  const innerBottom = hasLid ? -(H - 2 * t) / 2 : -H / 2 + t;
  const innerTop = hasLid ? (H - 2 * t) / 2 : H / 2;
  const innerH = innerTop - innerBottom;

  if (innerH - (drawers - 1) * t <= 0) {
    throw new Error('Too many drawers for this cabinet height.');
  }
  const cavityH = (innerH - (drawers - 1) * t) / drawers;
  if (cavityH <= 2 * t) {
    throw new Error('Drawer cavities collapse at this height and drawer count.');
  }

  // World-Y centres of the shelf plates (cavity k ends at shelf k).
  const shelfY: number[] = [];
  for (let k = 1; k < drawers; k++) {
    shelfY.push(innerBottom + k * (cavityH + t) - t / 2);
  }

  // Drawer-face windows in the front wall (wall-local mm, y from bottom).
  // The 3t corner finger bands of the verified walls stay untouched.
  const band = 3 * t;
  const winX0 = band;
  const wWin = W - 2 * band;
  if (wWin < 4 * t) {
    throw new Error('Cabinet is too narrow for drawer fronts.');
  }
  const railSpan = H - 2 * band;
  const hWin = (railSpan - (drawers - 1) * t) / drawers;
  if (hWin <= t) {
    throw new Error('Drawer fronts collapse at this height and drawer count.');
  }

  // ── SmartJoineryEngine configuration (authoritative when supplied) ────────
  // One resolved config drives the carcass tab distribution, the shelf wall
  // slots, the shelf tenons, the drawer-front window clearance and the
  // drawer-front tab width. Absent → the legacy params stay authoritative.
  const config = params.joinery
    ? resolveJoineryConfig({
        joinery: params.joinery,
        thickness: t,
        fingerWidth,
        fingerCount,
        clearance,
      })
    : null;
  // Fit clearance: the live config owns it when present (legacy param otherwise).
  const c = config ? config.clearance : Math.max(0, clearance);
  const shelfClearance = config ? config.clearance : clearance;

  // Front tabs: top tab at ¼ width, bottom tab at ¾ width, protruding t/2.
  const tabW = config
    ? Math.min(Math.max(config.minTabWidth, config.tabWidth), wWin / 4)
    : Math.min(Math.max(2 * t, 8), wWin / 4);
  void tabW;

  // Shelf end-tenon width along the shelf depth edge. With a live engine config
  // the edge planner decides it, so the tenon and its wall slot always match.
  const shelfPlan = config ? planEdgeIntervals(innerD, config, [], { preserveMargin: true }) : null;
  const tabWidth = config
    ? Math.min(
        shelfPlan && shelfPlan.tabWidth > 0
          ? shelfPlan.tabWidth
          : Math.max(config.minTabWidth, config.tabWidth),
        innerD
      )
    : Math.min(Math.max(2 * t, fingerWidth), innerD);

  // 1. Verified carcass + shelf tenon slots + plain drawer openings centred on
  //    each real cavity, so a full drawer box can never foul a shelf.
  const frontWindows = buildFrontWindows(H, innerBottom, cavityH, hWin, wWin, band, t, drawers);
  const parts = FingerJointSolver.createInterlockingBox({
    width: W,
    depth: D,
    height: H,
    thickness: t,
    fingerWidth,
    fingerCount,
    clearance,
    hasLid,
    interiorSlots: {
      tabWidth,
      ...(shelfY.length > 0 ? { leftRightShelvesY: shelfY, shelfTabWidth: tabWidth } : {}),
      ...(frontWindows.length > 0 ? { frontWindows } : {})
    },
    ...(params.joinery ? { joinery: params.joinery } : {}),
  });

  // 2. Shelves: the verified half-lap plate with end tenons, laid flat.
  for (let k = 1; k < drawers; k++) {
    const shelf = FingerJointSolver.createHalfLapDivider({
      length: innerW,
      height: innerD,
      materialThickness: t,
      slotPositions: [],
      slotFromTop: true,
      clearanceMm: shelfClearance,
      endTabWidth: tabWidth,
      endTabLength: t
    });
    parts.push({
      ...shelf,
      id: `caj-shelf-${k}`,
      name: `Drawer Rail ${k}`,
      nameAr: `قاطع أدراج ${k}`,
      assemblyTransform: {
        position: [0, shelfY[k - 1], 0],
        rotation: [-Math.PI / 2, 0, 0] as [number, number, number],
        normal: [0, 1, 0] as [number, number, number]
      }
    });
  }

  // 3. TRUE five-piece sliding drawers — each one a complete interlocked box
  //    sized STRICTLY from its front-wall opening and the isolated MOVING
  //    clearances (side 1.0 mm/side, top 1.5 mm, rear stop 1.5 mm). The front
  //    face is flush with the cabinet front and the box slides forward (+Z).
  const clearances = resolveDrawerSlideClearances({
    side: params.drawerClearanceMm ?? 1.0,
  });
  const faceZ = D / 2;
  const bayInnerD = D - t;
  const drawerTabW = Math.min(
    Math.max(2 * t, 8),
    Math.max(6, Math.min(wWin, hWin) / 4)
  );
  for (let i = 0; i < drawers; i++) {
    // Opening is centred inside cavity i (same geometry as the front windows).
    const c0 = innerBottom + i * (cavityH + t);
    const winBottomWorld = c0 + cavityH / 2 - hWin / 2;
    const bayInnerW = wWin;
    const bayInnerH = hWin;
    const outerW = bayInnerW - 2 * clearances.side;
    const outerH = bayInnerH - clearances.top;
    const outerD = bayInnerD - clearances.rear;
    if (outerW < 3 * t || outerH < 3 * t || outerD < 3 * t) {
      throw new Error(`Cajonera drawer ${i + 1} collapses at this cabinet size.`);
    }
    const bottomY = winBottomWorld + DRAWER_BOTTOM_RISE_MM;
    const built = buildFivePieceDrawer({
      drawerId: `caj-drawer-${i + 1}`,
      idPrefix: `caj-drawer-${i + 1}`,
      thickness: t,
      tabWidth: drawerTabW,
      outerW,
      outerH,
      outerD,
      centerX: 0,
      faceZ,
      bottomY,
      slideSign: 1,
      bayInnerW,
      bayInnerH,
      bayInnerD,
      clearances,
      handle: 'finger_notch',
      joinery: config ?? null,
      source: 'cajonera',
    });
    const slideAxis: [number, number, number] = [0, 0, 1];
    const slideDistance = outerD * DRAWER_SLIDE_RATIO;
    for (const part of built.parts) {
      if (part.assemblyTransform) {
        part.assemblyTransform.kinematics = {
          type: 'slide',
          axis: slideAxis,
          distance: slideDistance,
        };
      }
    }
    parts.push(...built.parts);
  }

  // 4. Structural-joint telemetry (engine path only): every shelf end tenon is
  //    one real finger joint into the left/right wall slot. Both local centres
  //    are inverse-transformed from ONE shared 3D world mating point, so they
  //    provably describe the same physical interface (never fabricated).
  //    The five-piece drawer's own fixed joints are attached by its builder.
  if (config) {
    const records: JointRecord[] = [];
    const byId = new Map(parts.map((part) => [part.id, part]));
    for (let k = 1; k < drawers; k++) {
      const shelf = byId.get(`caj-shelf-${k}`);
      if (!shelf) continue;
      for (const [wallId, sign] of [['panel-right', 1], ['panel-left', -1]] as const) {
        const wall = byId.get(wallId);
        if (!wall) continue;
        records.push(
          buildWorldMatingPair({
            id: `cj-shelf-${k}-${wallId}`,
            type: 'finger',
            worldMatingPoint: [(sign * (W - t)) / 2, shelfY[k - 1], 0],
            malePart: shelf,
            femalePart: wall,
            config,
            nominalWidth: tabWidth,
            maleAxis: 'y',
            femaleAxis: 'x',
            maleDepth: t,
            femaleDepth: t,
          }).record
        );
      }
    }
    attachJointRecords(parts, records);
  }

  return parts;
}

/**
 * Drawer openings in the front wall: plain rectangular windows.
 *
 * The old design seated a tabbed front inlay co-planar inside each window.
 * A TRUE sliding drawer must pass through the window, so the opening is now a
 * clean rectangle equal to the drawer's clear bay: `wWin × hWin`. The 1.0 mm /
 * side + 1.5 mm top MOVING clearances are applied to the drawer envelope, not
 * to the opening, so the drawer never binds.
 */
function buildFrontWindows(
  H: number,
  innerBottom: number,
  cavityH: number,
  hWin: number,
  wWin: number,
  band: number,
  t: number,
  drawers: number
): Point2D[][] {
  const windows: Point2D[][] = [];
  for (let i = 0; i < drawers; i++) {
    // Cavity i occupies [c0, c0 + cavityH] in world Y; the opening is centred
    // inside it so the drawer box clears the shelves above and below.
    const c0 = innerBottom + i * (cavityH + t);
    const centreWorldY = c0 + cavityH / 2;
    // Wall-local y is measured from the wall's bottom edge (world −H/2).
    const y0 = centreWorldY + H / 2 - hWin / 2;
    windows.push(rectPoints(band, y0, wWin, hWin));
  }
  return windows;
}
