# Task 6 — 3D Channel Letters — Report

**Status: COMPLETE — geometry verified, real-font verified, live app checked, 2D/sheet preview orientation fixed.**

## Scope executed

1. **Channel-letter generator rebuilt** (`src/engine-2d/complex-generator.ts`) on the verified
   centred-panel core — no invented joint math:
   - **Multi-glyph layout.** Each character's OpenType path is laid out left-to-right by its real
     advance (`advanceWidth / unitsPerEm × fontSize`) and flipped into CAD Y-up. Words like
     `ELN` produce one face pair plus the perimeter walls of every glyph.
   - **Hole classification by containment, not winding.** Font outlines are not standardised
     (the stencil fallback `A` is CW), so an area-sign test misclassifies glyphs. Contours are
     processed largest-area first; a contour is a hole iff its first point lies inside an odd
     number of already-classified contours. Winding is then canonicalised: **CCW outers, CW
     holes** — the form every downstream consumer assumes (Three.js extrusion, material-outward
     normals, hole assignment).
   - **One perimeter wall strip per segment** (segments shorter than `1.5 × tabWidth` are
     skipped). Strip body = `D − t` with one tenon tab of thickness `t` at each end, so the strip
     spans exactly `[−(D+t)/2, +(D+t)/2]` about `z = 0` (`height = D + t`).
   - **Exact 3D assembly transform.** Local `+X` → perimeter tangent, local `+Y` → world `+Z`
     via `Rz(rotZ)·Rx(π/2)` (Three.js XYZ Euler `[π/2, rotZ, 0]`), position relative to the
     letter bounding-box centre, material-outward normal `(ty, −tx, 0)`.
   - **One centred mortise per wall** cut into **both** faces: `(tabWidth + clearance) × t`,
     ordered clockwise so it is a true hole.
   - Front/back faces sit on `z = ±D/2` with normals `±Z`.

2. **Fix — 2D flat preview was mirrored** (`src/ui/layout/Flat2DView.tsx`).
   CAD geometry is Y-up; the canvas is Y-down. Drawing raw coordinates rendered every asymmetric
   part upside-down — invisible for symmetric box panels, obvious for channel letters (`AB`
   appeared as `∀ᙠ`). The per-part transform now flips the axis
   (`translate(x, top + maxY·s) · scale(s, −s)`), so letters render upright. **Exports were never
   affected** — SVG/DXF always used the CAD coordinates.

3. **Fix — sheet-nesting preview had the same mirroring** (`src/ui/layout/SheetCanvas.tsx`).
   Contours are now converted to the SVG's Y-down frame before the packer's footprint mapping,
   keeping both rotations rigid (0°: `(u, h₀−v)`; 90°: `(h₀−v, w₀−u)`).

## Verification (`scripts/verify-geometry.mjs --native-variants`)

The verifier bundles the **real** generator (esbuild) and runs the letter 3D contract at
`160 × 120 × 80, t = 3, kerf = 0.11, clearance = 0.05`.

| Letter check (all `true`) | Meaning |
|---|---|
| `letterFacesExist` / `letterFacesAtHalfDepth` | front & back at `z = ±D/2` |
| `letterWallCount` | ≥ 3 perimeter strips |
| `letterWallsStanding` | local `+Y` → world `+Z` (column-1 test) |
| `letterWallsHorizontalNormals` | every wall normal has `nz = 0` |
| `letterWallsDistinct` / `letterWallsNotStacked` | one position per segment, ≤1 at origin |
| `letterWallDepthExact` | strip height `= D + t`, `minY = −t` |
| general | closed, finite, canonical winding, **0 self-intersections** |
| `kerfClean` | part count preserved; outers `+k`, holes `−k`; no self-intersections |
| `dxfClean` | DXF R12 (`AC1009`), `$INSUNITS 4` (mm), no duplicates, no open vertices |

All **11 native variants pass** (box, dividers, letters, rounded, trapezoidal, sliding,
eye_hinge, cajonera, hexagonal, integrated_hinge, flex_box). Regression modes
`--native-box`, `--grid-box`, `--native-cajonera` all pass.

### Real-font, multi-character test

Bundled generator + the app's `AllertaStencil-Regular.ttf`, app defaults
(`font 160, depth 160, t 3, tab 10, kerf 0.15`):

| Text | Parts | Wall strips | Face contours (outers / slots) | Result |
|---|---|---|---|---|
| `A` | 11 | 9 | 11 (2 / 9) | PASS |
| `AB` | 18 | 16 | 20 (4 / 16) | PASS |
| `A8` | 15 | 13 | 17 (4 / 13) | PASS |
| `ELN` | 28 | 26 | 33 (7 / 26) | PASS |

Each text passed: closed contours, finite coordinates, canonical winding, zero
self-intersections, points inside bounds, walls standing, distinct positions, depth `D+t`,
kerf count preserved, DXF R12 mm.

## Live app check (dev server + browser)

- The unified catalog exposes **حروف وشعارات مجسمة 3D** under *حروف وديكور*.
- Selecting it: parts tree **11** for `A`; typing `AB` re-computes to **18** parts.
- 2D tab renders both faces + all wall strips with end tenons; **`AB` is upright** after the fix
  (before the fix it rendered upside-down — evidence below).
- Sheet tab places **18/18** parts on the 1200×800 bed; all **56** rendered contour paths stay
  inside their placement rectangles (max overshoot 0.000 mm), confirming the Y-flip is a rigid
  remap, not a geometry shift.
- Console: only the external Google-Fonts fetch fails (offline), no runtime errors.

The live 3D canvas screenshot could not be captured in this session because the browser tab was
not visible (a hidden tab pauses `requestAnimationFrame`, so the WebGL scene does not present a
new frame). The 3D contract is instead asserted numerically by the verifier above.

## Evidence (`verification/task6/screens/`)

- `task6-letters-flat2d-before-fix.png` — `AB` mirrored (the bug).
- `task6-letters-flat2d-upright.png` — `AB` upright with both faces, holes and tenoned wall strips.
- `task6-01-standard-box.png` — regression: standard box still renders correctly.

Raw verifier output: `verification/task6/{native-box,grid-box,native-cajonera,native-variants}.json`.

## Exports

- SVG 1:1 and DXF R12 export the letter faces (multi-outer + holes) and wall strips exactly.
- LBRN2 remains engine-only by design — no invented LBRN2 writer for native parts.

## Program checks

```
npx tsc --noEmit   → 0 errors
vite build         → ✓ 2146 modules (chunk-size warning pre-existing)
```

## Follow-up (not part of this task)

- `VectorEditor` (Fabric) still draws CAD Y directly, so its **preview** is mirrored for
  asymmetric parts; its numeric round-trip is identity, so its exports are correct. A display
  flip (with the matching inverse on extraction) is a candidate for a later task.

## Halt

**Task 6 complete.** Awaiting the next task instruction.
