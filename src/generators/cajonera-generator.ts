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
  const tabP = t / 2;
  const tabTopX = winX0 + wWin * 0.25;
  const tabBotX = winX0 + wWin * 0.75;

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

  // 1. Verified carcass + shelf tenon slots + drawer-face windows.
  const frontWindows = buildFrontWindows(band, wWin, hWin, t, tabW, tabP, tabTopX, tabBotX, c, drawers);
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

  // 3. Drawer fronts seated co-planar inside the front-wall windows.
  const frontZ = (D - t) / 2;
  for (let i = 0; i < drawers; i++) {
    const y0 = band + i * (hWin + t);
    const y1 = y0 + hWin;

    // Panel outline in wall-local coordinates (tabs share the wall's x axis).
    const outline = unionPolygons([
      toPath(rectPoints(winX0, y0, wWin, hWin)),
      toPath(rectPoints(tabTopX - tabW / 2, y1, tabW, tabP)),
      toPath(rectPoints(tabBotX - tabW / 2, y0 - tabP, tabW, tabP))
    ]);

    parts.push({
      id: `caj-front-${i + 1}`,
      name: `Drawer Front ${i + 1}`,
      nameAr: `واجهة الدرج ${i + 1}`,
      materialThickness: t,
      contours: [
        {
          id: `caj-front-${i + 1}-outer`,
          points: outline,
          isHole: false,
          closed: true,
          layer: 'cut'
        }
      ],
      bounds: boundsOf(outline),
      assemblyTransform: {
        position: [0, (y0 + y1) / 2 - H / 2, frontZ],
        rotation: [0, 0, 0] as [number, number, number],
        normal: [0, 0, 1] as [number, number, number]
      }
    });
  }

  // 4. Structural-joint telemetry (engine path only): every shelf end tenon is
  //    one real finger joint into the left/right wall slot. Both local centres
  //    are inverse-transformed from ONE shared 3D world mating point, so they
  //    provably describe the same physical interface (never fabricated).
  //    The drawer-front tabs/windows are decorative face alignment and are
  //    deliberately NOT registered.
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
 * Window holes for the front wall: each window is the drawer rectangle union
 * its two tab notches (female side widened by the clearance, centred). The
 * notch overlapping the window edge keeps the union a single closed loop.
 */
function buildFrontWindows(
  band: number,
  wWin: number,
  hWin: number,
  t: number,
  tabW: number,
  tabP: number,
  tabTopX: number,
  tabBotX: number,
  clearance: number,
  drawers: number
): Point2D[][] {
  const windows: Point2D[][] = [];
  for (let i = 0; i < drawers; i++) {
    const y0 = band + i * (hWin + t);
    const y1 = y0 + hWin;
    const notchW = tabW + clearance;
    const notchD = tabP + clearance;
    windows.push(
      unionPolygons([
        toPath(rectPoints(band, y0, wWin, hWin)),
        toPath(rectPoints(tabTopX - notchW / 2, y1, notchW, notchD)),
        toPath(rectPoints(tabBotX - notchW / 2, y0 - notchD, notchW, notchD))
      ])
    );
  }
  return windows;
}
