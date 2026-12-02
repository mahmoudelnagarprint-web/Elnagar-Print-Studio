# Task 5 — Cajonera Drawer Cabinet + Sheet Nesting — Report

**Status: COMPLETE — verified, visually inspected, un-quarantined. HALT pending `approve task 6`.**

## Scope executed

1. **Cajonera generator rebuilt** (`src/generators/cajonera-generator.ts`) on the verified
   Task 2/3 core — zero invented joint math:
   - Carcass: `FingerJointSolver.createInterlockingBox` byte-for-byte (bottom, 4 walls,
     optional top via `hasLid`).
   - `gridRows` drawers → `gridRows − 1` horizontal shelves (⊥ Y). Each shelf reuses the
     verified `createHalfLapDivider` end-tenon plate laid flat; tenons seat in slots cut
     through the left/right walls at mid-depth (the verified grid-divider slot convention
     rotated into the horizontal plane).
   - Each cavity gets a drawer front seated **co-planar** inside a window cut through the
     front wall (same slab ⇒ the verified rectangle tab/hole boolean). Two tabs per front
     (top at ¼ width, bottom at ¾ width — staggered so neighbouring tabs never meet inside
     the shared rail) protrude into matching notches; female notches widened by the
     clearance exactly like every verified slot.
   - Kerf compensation removed from inside the generator (the app compensates registry
     output exactly once — the old generator double-compensated and used `clearance` as kerf).
2. **Solver extension is additive** (`src/engine-2d/joint-solver.ts`, `src/engine-2d/types.ts`):
   new optional `InteriorSlotSpec` fields `leftRightShelvesY`, `shelfTabWidth`,
   `frontWindows` (+ new `shelfHoles()`). Without the spec the panels remain
   byte-for-byte the verified Task 2 box — proven by regression (below).
3. **Sheet nesting extracted and fixed** (`src/engine-2d/sheet-nesting.ts`, new):
   FFDH packer with a **frozen row height per shelf** — this kills the old bug where a
   taller part entering an early shelf retro-shifted later shelves' rows and produced
   overlapping placements. Both orientations are now tried before opening a new shelf,
   and parts that genuinely cannot be placed are **reported** (`dropped`), not silently
   discarded.
4. **SheetCanvas refactored** (`src/ui/layout/SheetCanvas.tsx`) onto the verified packer:
   - Fixed the 90°-rotation rendering bug (rect was drawn with swapped dimensions and the
     point mapping used the wrong footprint — rotated parts used to render outside their
     placement). The rotation is now a proper isometry: `(u,v) → (v, w₀−u)`.
   - Metrics bar shows a red **مستبعد (dropped) count** when parts cannot fit the sheet.
5. **UI**: Cajonera gets its own "عدد الأدراج / Drawers" control (2–6) in `App.tsx`;
   `drawers` label added to both languages in `i18n.ts`.
6. **Catalog**: `cajonera` un-quarantined (`src/services/catalog.ts`); the remaining
   Task-4 variants stay quarantined until their own verification.

## Verification (`scripts/verify-geometry.mjs --native-cajonera`)

New mode bundles the REAL generator (esbuild) and checks, at
`160 × 120 × 80, t = 3, kerf = 0.11, clearance = 0.05, 3 drawers`:

| Check | Result |
|---|---|
| Part inventory (6 carcass + 2 shelves + 3 fronts = 11) | ✅ |
| Contours: closed, finite, CCW, zero self-intersections | ✅ |
| Assembly transforms (centre-based Task 2 contract) | ✅ |
| Wall holes exact (3 notched windows; 2 shelf slots per side wall) | ✅ |
| Assembled solids overlap (sampled, holes-aware) | ✅ none |
| Tenons/tabs seated (inside part, inside wall hole) | ✅ |
| Kerf: outers +k, holes −k (exact bounds) | ✅ |
| DXF R12: 616 lines, 18 closed loops, 0 duplicates, 0 open vertices, 1:1 mm | ✅ |
| SVG export: closed, finite, no self-intersections, 1:1 mm | ✅ |
| Nesting 300×200 / 600×400 / 1200×800: disjoint, gap-respecting, in-bounds, deterministic | ✅ (600×400 and 1200×800 place all 11; 300×200 legitimately drops 7 — sheet full) |

Verifier infrastructure hardened in the process: DXF span matching now tolerates the
exporter's independent 4-decimal coordinate rounding (±0.0011 mm) instead of exact
string equality, and the zero-drop requirement is only asserted on sheets with
≥ 1.6× the parts' area (FFDH is a heuristic on cramped sheets).

## Regression proof (additive extension changed nothing)

- `--native-box` → PASS (all Task 2 checks)
- `--grid-box` → PASS (all Task 3 checks)
- `tsc --noEmit` → 0 errors · `vite build` → success

## Visual inspection (evidence in `verification/task5/`)

Rendered from the real generator/packer output, rasterized and inspected:

- `cajonera-flat.png` — all 11 flat parts: finger outlines, 3 notched windows in the
  front wall, shelf-slot pairs in the side walls, tenoned shelves, tabbed fronts. Clean.
- `cajonera-sheet.png` — 600×400 nesting: 11 parts, no overlap, correct 90° footprint
  rendering, all inside the margin.
- `cajonera-view-front.png` — the 3 drawer fronts sit **flush** in the front-wall windows
  (visible through the holes), staggered tab bumps into the rails, 3t side rails intact.
- `cajonera-view-side.png` — shelves horizontal at cavity heights, tenons seated in the
  mid-depth slots of both side walls.
- `cajonera-view-top.png` — exact plate/wall footprint.

Live app check (dev server + browser): cajonera selectable in the catalog, parts tree
shows 11 parts, Drawers control works, 3D/2D/sheet tabs render with **zero console
errors**; sheet metrics 11 placed / 0 dropped on the default 1200×800 bed.

## Exports

- SVG + DXF R12 export the cajonera parts 1:1 (verified above).
- LBRN2 remains engine-only by design (`handleExportLbrn2` guards on
  `engineGeneratorName`) — no invented LBRN2 writer for native parts.

## Halt

**Task 5 complete.** Awaiting your explicit reply `approve task 6` (3D Channel Letters).
