# SmartJoineryEngine — Acceptance Report

Studio-wide parametric joinery core for **Elnagar Print Laser Studio**.
Every structural wood-to-wood joint emitted by the native generators now flows
through **one** authoritative brain in `src/engine-2d/joinery-engine.ts`
(re-exported via `joint-export-core.ts`).

Manufacturing default preserved everywhere: **thickness = 2.6 mm,
kerf = 0.000 mm, clearance = 0.000 mm (1:1 zero-kerf)**.

---

## 1. Audit findings & autonomous fixes

| # | Finding | Fix |
| --- | --- | --- |
| A1 | Hardcoded tab decisions outside the joint core: Shape2Box `planTabs` heuristic (`len/70`, clamp 18), QuadLantern `tabWidth = options.tabWidth \|\| 10`, ServingTray fixed tenon rows `[-W/4, W/4]`, DeskOrganizer fixed rows `[0.13,0.5,0.87]`, `[0.16,0.38,0.62,0.84]`, joint-solver `margin = 3·t` constant | all routed through `planEdgeIntervals` / `distributeTabs` driven by the live `JoineryConfig` |
| A2 | **DO-1** desk-organizer base plate mortises authored in the wrong frame (`worldX + W/2`, `D − worldZ`); 6 holes outside the sheet, bounds 432 × 340.65 | corrected to the plate frame `x = worldX`, `y = D/2 − worldZ`; bounds now exactly 340 × 245, 0 holes outside |
| A3 | **DO-2** verticals' rear tenons (`t × tabW`) entered back-wall mortises emitted as `tabW × t` — rotated 90°, physically unassemblable | mortise + ledger now match the tenon |
| A4 | **DO-5** parts were positioned from their body centre while `partLocalToWorld`/the viewer centre on the **bounds**, displacing upright panels by `t/2` (1.3 mm at t=2.6, 2 mm at t=4) | assembly Y/Z centres corrected; world mating error now 8.3e-7 mm |
| A5 | Pen-module ledger passed world (X,Z) where host-local mm were required | converted to shelf-local |
| A6 | **Euler order bug** in the new engine helpers: `rotateLocalToWorld` applied Rx→Ry→Rz while three.js `'XYZ'` is `R = Rx·Ry·Rz`. Every compound rotation disagreed (quad-lantern n=4 panel: 21.8 mm) | engine + both verifiers corrected (Z→Y→X local→world, X→Y→Z inverse); one convention now |
| A7 | Box generator crashed ("panel collapsed/disconnected") when `cornerMargin ≤ thickness` (zero-area tab union contact) | structural floor: effective shoulder `max(cornerMargin, 1.25·t)` with `clamped` telemetry |
| A8 | ServingTray divider half-laps were shallow `t/2` laps; crossing dividers could not meet | true `H/2` half-lap via `buildHalfLapJoint` on the engine path (legacy depth preserved when no config) |
| A9 | DeskOrganizer decorative feet arches could contain a planned tenon → disconnected island | arches supplied to the planner as `obstacles` |
| A10 | Moving clearances mixed with structural fits | ServingTray drawer 1.0 mm / lid 0.6 mm extracted to named constants + runtime isolation assertion; DeskOrganizer drawer clearances 1.0/1.5/2.0 never fed into config; verified unchanged with `clearance = 0.3` |
| A11 | No machine-readable joint telemetry, no cutout protection | `JointRecord` on every `Part2D.joints` + `getJoineryKeepOutZones(part)` |
| A12 | **DO-3** shelf / drawer-deck "rear" tongue drawn on the FRONT edge while the back wall carried the mortise (no physical seam, left unregistered) | plate now spans the clear depth with the tongue passing through the back wall (`worldZ ∈ [−D/2, −D/2+t]`); pinned outline envelope preserved; tongue↔slot centres coincide in 3D (0 mm) |
| A13 | **DO-6** drawer back-panel side nibs at `bz0 + t/2` while the side panels started at `bz0 + t` (one thickness apart) | side panels run the full box depth (`D − t`), back panel nests between them; nib/notch are one interface; bottom mortise moved to `Dd/2`; moving clearances untouched |
| A14 | **`love_checker`** threw "Box panel collapsed to fewer than 3 vertices": layout asked for a non-existent grid row (NaN cells); frames never met (rim added back unscaled); bridges were CW and cancelled by NonZero union; `findBridge` aborted on touching samples; mixed winding poisoned booleans | 4×2 checkerboard with clamped indices, rim travels with the frame, CCW bridges + closed-weld pass, touching-sample fallback, winding normalisation on every boolean input; all 7 presets now weld to ONE front piece with 0 defects |

---

## 2. Engine architecture (`SmartJoineryEngine`)

One serializable `JoineryConfig` (thickness, distributionMode, tabWidth,
fingerCount, cornerMargin, gapRatio, minTabWidth, tabDepthMode, cornerRelief,
kerf, clearance) with `DEFAULT_JOINERY_CONFIG` (2.6 / auto / 12 / 3 / 8 / 1.0 /
4 / flush / sharp / 0 / 0) and `JOINERY_PRESETS`
(`standard_1to1`, `press_fit`, `easy_assembly`).

Solvers:

1. `planEdgeIntervals(span, config, obstacles?)` — symmetric, obstacle-aware
   adaptive planner (splits around drawer cutouts/divider crossings/arches,
   re-balances each valid sub-span, reports `ok|clamped|warning`).
2. `buildFingerJointEdge({start,end,normal,config,role})` — stepped male/female
   polyline, zero duplicate vertices.
3. `buildPairedTabAndMortise(...)` — ONE call emits both the male tenon and the
   coupled CW through-slot + `JointRecord`; clearance widens the slot only,
   depth is always exactly the material thickness.
4. `buildCurvedPolylineJoints(polyline, config, options)` — cumulative
   arc-length sampling, local tangent/outward normal, sharp-kink detection with
   safe corner shoulders, matching `curvedMortiseSlots`.
5. `buildAngledAndSlopedJoints(span, tilt, dihedral, config)` —
   `projectedDepth = t/cos θ`, `dihedralInset = (t/2)·cot(β/2)`.
6. `buildHalfLapJoint(...)` — exact `t`-wide, `H/2`-deep cross-divider notches.
7. Safety/telemetry: `sanitizePolygon` (duplicate/degenerate/self-intersection +
   strict CCW outer / CW hole winding), `JointRegistry`, `attachJointRecords`,
   `getJoineryKeepOutZones`, and world helpers
   (`partLocalToWorld`, `buildWorldMatingPair`).

Nominal geometry is emitted; the single existing Clipper2 kerf pass exports
`tab = T+K`, `slot = T+C−K`. Verified at `K = 0.1 mm`:
`exportedTabWidth 12.100`, `exportedSlotWidth 11.900`, bbox growth +0.100 mm on
both axes, topology valid.

---

## 3. Generator wiring & 3D world-space mating

All native generators honour the config: box, dividers, cajonera,
rounded, trapezoidal, sliding-lid, hexagonal, hinge, flex, shape2box,
quad-lantern, serving-tray, desk-organizer, collage-frame.
Legacy path (no `joinery`) is byte-identical (owner-captured SHA-256
fingerprints; the pre-existing regression suites still pass unchanged).

| Generator | Parts | Paired records | Max 3D world-space error | Orphans |
| --- | --- | --- | --- | --- |
| native-box | 6 | 52 | **0.000000 mm** | 0 |
| grid-box | 10 | 64 | **0.000000 mm** | 0 |
| native-cajonera | 11 | 56 | **0.000000 mm** | 0 |
| shape2box | 16 | 24 | **0.000001 mm** | 0 |
| quad-lantern | 17 | 26 | **0.000001 mm** | 0 |
| serving-tray | 26 | 112 | **0.000000 mm** | 0 |
| desk-organizer | 19 | 130 | **0.000001 mm** | 0 |
| collage-frame (easel stand) | 3 | 2 | **0.000000 mm** | 0 |
| **Total** | | **466** | **0.000001 mm** (1 µm rounding) | **0** |

DeskOrganizer ledger completeness is asserted by the gate: **130/130 structural
ledger joints registered, 0 unregistered** (DO-3 and DO-6 included).

Max |tabWidth − slotWidth| = 0.000000 mm. Slot depth ≡ thickness.
Config propagation matrix: 8 generators × 9 configs = **72/72 cases pass**, and
every generator's output signature changes with the config (e.g. Shape2Box
24→48→92 records across auto / fixed_width 8 / fixed_count 5; QuadLantern tab
width 12 → 12.96 → 5.041; CollageFrame easel half-lap width `t` → `t+clearance`).

CollageFrame preset gate (`--collage-frame`): **7/7 presets pass**, each with
exactly **one connected welded `cf-front` piece**, 0 self-intersections, 0 open
contours, valid DXF R12 and valid 1200 × 800 nesting:

| preset | cf-front outer contours | records | world error |
| --- | --- | --- | --- |
| family_cross | 1 | 2 | 0 mm |
| memories_grid | 1 | 2 | 0 mm |
| love_checker | 1 | 2 | 0 mm |
| love_rows | 1 | 2 | 0 mm |
| home_vertical | 1 | 2 | 0 mm |
| circle_ring | 1 | 2 | 0 mm |
| heart_collage | 1 | 2 | 0 mm |

---

## 4. Live UI & inspector

* `src/ui/components/JoinerySettingsPanel.tsx` — Arabic RTL panel
  **محرك التعشيق الذكي (خصائص التعشيق)**: segmented distribution mode, NumberField
  + slider for tabWidth / fingerCount / cornerMargin / gapRatio / thickness,
  collapsible calibration (presets, kerf −0.20…+0.20, clearance 0…+0.30,
  `استعادة القياسي 1:1`), and the live telemetry card (matched joints,
  `اللسان × عمق الفتحة`, worst error, clamped count, Arabic warning badges).
* Mounted for **every native generator**; thickness is globally synced both
  ways; kerf now drives the single compensation pass.
* `إبراز التعشيقات (Inspector)` toggle, **off by default**, shared by both views:
  * 2D — male tab rects emerald/amber, female mortises cyan, dimension callouts
    on hover/zoom, clipped to the part.
  * 3D — seam line-loops riding each real panel mesh (explode/hinge/drawer
    kinematics included) + dashed male↔female alignment guides when the
    exploded view is active.

---

## 5. Final gates (exact exit codes)

| Gate | Result |
| --- | --- |
| `npx tsc --noEmit` | **exit 0** |
| `node scripts/verify-geometry.mjs` (12 suites) | **exit 0** — audit-joints, native-box, native-variants, grid-box, native-cajonera, shape2box, quad-lantern (82/82), serving-tray (125/125), desk-organizer (73/73), **joinery-world** (8 generators / 466 joints), **joinery-matrix** (72/72), **collage-frame** (7/7 presets) |
| `npm run build` | **exit 0** — `dist/` refreshed (tsc + vite, 2174 modules, 26.23 s) |

Dedicated new gates: `node scripts/verify-geometry.mjs --joinery-world`,
`--joinery-matrix`, `--collage-frame` (also `node scripts/verify-joinery-world.mjs`).

---

## 6. Honest constraints

* Shape2Box hinge strips: the 2D part is the **unrolled** band; a single affine
  `assemblyTransform` cannot represent the wrap (`shell` does it in 3D), so
  strip↔slot pairs are not registered globally (measured affine error
  151–494 mm). Arc-length planning, keep-out slit protection and flat-mode
  telemetry are in place; wrapping-aware records would need a shell-space
  verifier.
* `buildCurvedPolylineJoints` is implemented and unit-verified (arc length
  376.722 vs 376.991 analytical on R60, 15 tabs, 0 self-intersections, corner
  shoulders). Shape2Box uses arc-length `planEdgeIntervals` rather than replacing
  its frozen, silhouette-validated slot profile with contour-following tabs.
* ~~DeskOrganizer DO-3 / DO-6~~ — **resolved**: both seams are physically
  correct in 2D and 3D, both exemptions were removed, and the gate asserts
  **130/130 ledger joints registered (0 unregistered structural)**.
* ~~`love_checker` collage preset throws "collapsed to fewer than 3 vertices"~~
  — **resolved**: the layout grid index bug, unscaled rim, CW bridge cancellation
  and winding poisoning were fixed; **all 7 presets weld to one front piece**
  with 0 defects (`--collage-frame` exits 0).
* Rounded/trapezoidal/sliding/hexagonal/hinge/flex variants consume the engine
  for distribution and clearance but do not emit `JointRecord`s (their custom
  seam pairings cannot be truthfully paired by the symmetric box model).

---

## 7. Files

New: `src/engine-2d/joinery-engine.ts`,
`src/ui/components/JoinerySettingsPanel.tsx`,
`scripts/verify-joinery-world.mjs`, `docs/SMART_JOINERY_ENGINE.md`.

Modified: `joint-export-core.ts`, `joint-solver.ts`, `types.ts`,
`engine-2d/index.ts`, `generators/index.ts`, all native generator modules,
`App.tsx`, `Flat2DView.tsx`, `viewer-3d.tsx`, `scripts/verify-geometry.mjs`.
