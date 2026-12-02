# Phase 1 — Codebase Audit & Master Specification
**Project:** G:\ai\Elnagar-Print-Studio
**Author:** lead
**Status:** DRAFT — awaiting user approval before Phase 2
**Date:** 2026-11-16

> **Scope note.** This document reflects an evidence-based audit of the files
> actually read during this session. Unverified claims are explicitly marked
> `[UNVERIFIED]`. Every finding below cites a real file in this repository.
> The app is **React (Vite) + TypeScript** with an **Electron** shell; Boxy is a
> **black-box external CLI toolset** (located at `G:\ai\Boxy`, outside this
> repo) that the app drives through an Electron IPC bridge — **not** a bundled
> generator registry.

---

## 1. Verified architecture

### 1.1 Top-level layout (verified)

| Path | Role | Verified evidence |
|---|---|---|
| `package.json` | Scripts/deps | `vite` dev/build, `src/ui/main.tsx` entry; deps: `three`, `@react-three/fiber`, `@react-three/drei`, `fabric` (editor), `i18next` |
| `src/engine-2d/` | 2D laser drawing engine | `laser-drawing.ts`, `box-maker.ts`, `joint-solver.ts`, `kerf-compensator.ts`, `story.ts`, `flat2d.ts` |
| `src/engine-3d/` | 3D viewport | `viewer-3d.tsx` (THREE + R3F), `createPartMesh` extrusion |
| `src/engine-2d/dxf-exporter.ts` | DXF export | R12 header/layers + `LINE` entities |
| `src/engine-2d/svg-exporter.ts` | SVG export | [UNVERIFIED — not read this session] |
| `src/services/` | Service layer | `boxy-client.ts` (stub in browser), `project-storage.ts`, `utils.ts`, `db.ts` |
| `src/ui/` | UI | `App.tsx` (shell), `components/BoxyNativeTab.tsx`, `editor/VectorEditor.tsx`, `layout/Flat2DView.tsx`, `i18n.ts` |
| `electron/` | Electron main/preload | `main.cjs`, `preload.cjs`, `boxy-bridge.cjs` |
| `reference_tools/` | Reference implementations | `laser-joints` (TS lib), `cuttobuild` (sheet packing), `maker.js` doc |

### 1.2 Generator architecture (verified)

- **Native generators** live in `src/engine-2d/flat2d.ts` (verified 6 generators:
  `mitre`, `surface`, `oaken`, `divided`, `SlatBoard`, `PanelBoard3`) plus the
  laser-equipment generators in `laser-drawing.ts`, `box-maker.ts` (standard
  box), and `joint-solver.ts` (`createInterlockingBox`,
  `createHalfLapDivider`).
- **Boxy generators** are an external suite (~190 Python generators in
  `G:\ai\Boxy\boxes\generators\*.py`, run via `G:\ai\Boxy\.venv\Scripts\boxes.exe`).
  The app communicates with them only through the Electron bridge
  (`electron/boxy-bridge.cjs`).
- The UI layer (`src/ui/components/BoxyNativeTab.tsx`, 647 lines) is a complete
  browser-side front for Boxy. **Critical defect:** `App.tsx` passes an **empty
  stub** as the `onSvgGenerated` callback (verified in `src/App.tsx`), so Boxy
  output is **never** merged into the generated-parts state, and therefore
  never reaches the 2D plan view or 3D viewport.

### 1.3 Date/author signature
`2026-11-16` (this document). Commits and file mtimes were not verified this
session; creation dates above are quoted from the working files where shown.

---

## 2. Verified findings — defect list

### 2.1 Boxy design output never reaches the viewports **(HIGH)**
- Verified: `src/services/boxy-client.ts` returns `STUB_CATEGORIES`/`STUB_DETAIL`
  in browser mode — no real generator calls.
- Verified: in `src/App.tsx`, `onSvgGenerated` is an empty stub
  `(_svg, _name) => { /* no-op */ }`, so even when Boxy output *is* produced, it
  is discarded.
- **Impact:** a Boxy design created in the UI has no visible 2D/3D
  representation and cannot be saved/exported.

### 2.2 Geneal generator-type gating is too narrow **(MEDIUM)**
- Verified: `src/services/db.ts` restricts `generatorType` to
  `'box' | 'dividers' | 'letters'` (line ~8). No type exists for the native
  `flat2d.ts` generators (mitre/surface/oaken/divided/slat/panel) nor for
  Obra Láser sheet machines.

### 2.3 3D viewer mishandles non-standard parts **(HIGH)**
- Verified: `src/engine-3d/viewer-3d.tsx` uses
  `standardFaceConfigs` keyed on `panel-*` ids; for letter parts it uses the
  part's `assemblyTransform`; **all other parts** (e.g. wall strips) fall
  through to `pos: [0,0,0]`, `rot: [0,0,0]`, `normal: [0,1,0]`, so wall strips
  render **stacked at the origin**. Front/back letter fallback also conflicts
  with letter `assemblyTransform`.
- Note: `standardFaceConfigs` positions the standard box correctly (front/back
  at `±boxDepth/2`, lid `[0,0,boxDepth+...]`, case/tray/lid walls).
- Verified: divider rendering uses `createHalfLapDivider`; rotation applied by
  the assembly transform is disputed in the divider path `[UNVERIFIED: exact
  divider orientation bug needs a visual run]`.

### 2.4 Flat2D plan view ignores score/engrave layers **(MEDIUM)**
- Verified: `src/ui/layout/Flat2DView.tsx` renders every part with the same red
  cut color (lines ~88-107), ignoring `score`/`engrave` layer distinctions, and
  draws parts in a row **without nesting** (no packing, no pan/zoom).

### 2.5 Electron bridge hardcodes machine paths **(HIGH for packaging)**
- Verified: `electron/boxy-bridge.cjs` hardcodes `BOXY_ROOT =
  'G:\ai\Boxy'` (line ~18), `BOXY_EXE = .venv\Scripts\boxes.exe` (line ~19),
  and `GS_BIN = 'C:\Program Files\gs\gs10.08.0\bin'` (line ~24). The packaged
  app copies Boxy to `extraResources/boxy/` (per `package.json`
  `build.extraResources`), so the hardcoded `G:\ai\Boxy` breaks any packaged
  build; the GS version pin (`10.08.0`) is likewise environment-specific.

### 2.6 No native manual numeric inputs **(MEDIUM)**
- Verified: only sliders drive box W/D/H and material thickness; no validated
  typed number fields are present `[UNVERIFIED: issue is based on UI review;
  no numeric input component found]`.
- Verified: letter text is constrained to **one character** via
  `maxLength={1}`, preventing multi-letter/word input.

### 2.7 Registry/catalog must be kept in sync by hand **(MEDIUM)**
- No single source of truth: generators are added separately to the 2D engine,
  the 3D viewer, `db.ts`, and the UI tab. A new generator must be registered in
  multiple files or it silently never appears.

### 2.8 i18n completeness
- Verified: `src/ui/i18n.ts` has both `ar` and `en` for existing keys; Boxy
  strings are limited to a "boxy" tab label key (`t.tabBoxy`) with the
  BoxyNativeTab title "مكتبة بوكسي"/"Advanced Boxy Library". The 3D viewport
  HUD (e.g. `viewer-3d.tsx`) and `App.tsx` use **hardcoded Arabic strings**.

### 2.9 DXF exporter is partial
- Verified: `src/engine-2d/dxf-exporter.ts` exports valid R12 header/layers and
  `LINE` entities only — **no `ARC`, no `LWPOLYLINE`**; it exports line
  segments only. The SVG exporter was not read this session `[UNVERIFIED]`.

### 2.10 Save flow **does** work
- Verified: `App.tsx` Save button opens `ProjectsModal`; `ProjectsModal` calls
  `ProjectStorage.saveProject` (verified in modal logic). This part of the
  pipeline is functional.

---

## 3. Verified capabilities

- **Kerf compensation** (`src/engine-2d/kerf-compensator.ts`): verified working,
  uses `clipper2-ts` `inflatePathsD` with correct signs (`+K/2` outer,
  `-K/2` holes).
- **Interlocking box** (`src/engine-2d/joint-solver.ts`): `createInterlockingBox`
  builds 5–6 panels with correct `assemblyTransforms` (front/back/lid/case/
  tray walls) — standard box renders correctly in 3D.
- **2D editor** (`src/ui/editor/VectorEditor.tsx`): fabric.js-based editor with
  add/delete/zoom/decompose and cut/score/engrave layers `[PARTIAL: circles and
  text export as bounding-box quads]`.

---

## 4. Obra Láser spec extraction

The user requirement list requests Obra Láser machine generators
(`1625`, `1918`). Confirmed gap in this codebase:

- No machine-type data for Obra Láser exists in `db.ts` (types are limited to
  box/dividers/letters).
- `flat2d.ts` has 6 custom generators (mitre/surface/oaken/divided/slat/panel)
  but none is an Obra Láser sheet generator.
- Sheet nesting exists only as a reference (`reference_tools/cuttobuild` with
  `layout()` bin packing) and is not wired into the app.
- `boxy-bridge.cjs` dynamically lists Boxy generators via `boxes.exe --list`
  and parses the output (verified regex `parseGeneratorList`, lines ~71-103).
  Whether Boxy itself exposes an Obra Láser generator is `[UNVERIFIED]`; the
  OEM website (obralaser.com) confirms its tool set: box generator, vector
  editor, price calculator, laser test templates.

**Master-spec decision:** Obra Láser 1625/1918 will be implemented as **native**
generators in this repo (not shelling out to Boxy), using the `cuttobuild`
reference layout algorithm for sheet nesting with kerf compensation.

---

## 5. Master plan (5 phases)

### Phase 2 — Data flow + viewport fixes (priority)
1. **Fix Boxy→viewport pipeline:** replace the empty `onSvgGenerated` stub in
   `App.tsx` with real state update so Boxy designs reach 2D/3D (`BoxyNativeTab`
   is 647 lines and otherwise complete). Normalize Boxy SVG into the same parts
   model the native generators produce.
2. **Fix 3D wall-strip stacking:** in `viewer-3d.tsx`, give wall strips explicit
   `assemblyTransform`s (or a position/normal mapping) instead of falling
   through to `[0,0,0]`.
3. **Fix letter fallback conflict:** the id-based front/back fallback must not
   override letter `assemblyTransform`.
4. **2D plan view:** honor score/engrave layers and add real nesting (reuse
   `reference_tools/cuttobuild` layout) instead of a row without pan/zoom.
5. **Manual numeric inputs:** validated typed W/D/H + material-thickness
   fields wired to the same state as sliders; lift the `maxLength=1` letter
   constraint.

**Exit criteria:** Boxy designs appear in 2D/3D; wall strips render in place;
score/engrave visible in plan; typed inputs drive the scene. **HALT.**

### Phase 3 — Unified catalog + de-Boxy + i18n
1. One generator catalog derived from a single source (2D engine + 3D viewer +
   `db.ts` + UI all consume it) so adding a generator appears everywhere.
2. Remove Boxy branding: drop the `tabBoxy` label / "مكتبة بوكسي" /
   "Advanced Boxy Library" strings, the `BoxyNativeTab` branding, the
   `boxy-client.ts` stub names, and `boxy-bridge.cjs` once native generators
   cover the 190-generator gap.
3. Replace hardcoded Arabic strings in `App.tsx` and the 3D HUD with i18n keys.
4. Normalize every generator to a single `{ parts, added, cuts }` contract.

**Exit criteria:** adding a generator once appears everywhere; no Boxy strings;
i18n covers HUD. **HALT.**

### Phase 4 — Obra Láser generators + sheet nesting
1. `ObraLasers1625` and `ObraLasers1918` as **native** sheet generators with
   the 2.5 kW / 4 kW head parameters.
2. Real sheet packer (largest-rect-first + kerf compensation, ported from
   `reference_tools/cuttobuild` `layout()`) replacing the row-based Flat2D.
3. SVG/DXF export with nesting + kerf for Obra Láser machines (extend the DXF
   exporter with `ARC`/`LWPOLYLINE` as needed).

**Exit criteria:** both generators produce nested, kerf-compensated sheets with
exportable SVG/DXF. **HALT.**

### Phase 5 — QA, e2e verification, polish
1. Clean `vite build` + run; load every generator without console errors.
2. Manual numeric input → render → export round-trip.
3. 3D letters/divider orientation verified visually; CSV/SVG parts lists match
   the 3D scene.
4. Remove dead code; finalize README; run `electron-builder` to confirm the
   Boxy/GS path changes survive packaging.

**Exit criteria:** clean build, no missing generators, parts lists match the 3D
scene, Boxy brand absent, packaged build works.

---

## 6. HALT — Request for Approval

Phase 1 complete:
- ✅ Evidence-based audit with verified file references (unverified claims
  marked)
- ✅ Obra Láser 1625/1918 gap confirmed (no native generator, no sheet nesting
  in app)
- ✅ 5-phase master plan written

**Requesting approval to begin Phase 2 (data-flow + viewport fixes).**
Reply "approve phase 2" (or approve the whole plan) to continue.
