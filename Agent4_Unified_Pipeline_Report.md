# Agent 4 — Unified Pipeline Report

**Date:** 2026-11-19
**Project:** G:\ai\Elnagar-Print-Studio
**Status:** ✅ COMPLETE — all 8 task items done, tsc 0 errors, production build succeeds, live-app verification passed

---

## ملخص تنفيذي (Arabic Executive Summary)

تم توحيد كل المولدات في مكتبة واحدة داخل التطبيق: **198 مولداً** (11 مولد TypeScript أصلي + 187 مولد من محرك بايثون عبر IPC). المكتبة مقسمة إلى 8 فئات مع بحث فوري ثنائي اللغة، وأي مولد يتم اختياره يعرض قطعه فوراً في المناظر الأربعة (3D، 2D، المحرر، رصّ اللوح). تم حذف كل آثار "بوكسي/Boxy" من واجهة المستخدم (طبقة IPC الداخلية احتفظت باسمها كما هو مطلوب). توليد محرك بايثون يعمل حياً: SVG → محلل المتجهات → Part2D[] → نفس خط التصنيع (تعويض الكيرف + السُمك). التحقق تم على التطبيق الحي عبر Electron + CDP: توليد ABox أنتج 6 قطع صحيحة مع الثقوب، وFlexBox أنتج 4 قطع بالمنحنيات، والتبديل عربي/إنجليزي يقلب الاتجاه RTL/LTR بالكامل. `tsc --noEmit` = 0 أخطاء، و`npm run build` ناجح.

---

## 1. What Was Done (task items → outcome)

| # | Task | Outcome |
|---|------|---------|
| 1 | BoxyNativeTab.tsx (orphaned, 27KB) | **Deleted**, repurposed as `UnifiedCatalog.tsx` (param-control patterns reused, all Boxy branding removed) |
| 2 | boxy-client.ts / boxy-types.ts rename | **Renamed** to `engine-client.ts` / `engine-types.ts`; types renamed `Boxy*` → `Engine*`; all imports updated. IPC channel `window.boxyBridge` kept (per contract — electron/*.cjs untouched naming) |
| 3 | Unified catalog UI | **Built** `src/ui/components/UnifiedCatalog.tsx` + `src/services/catalog.ts`: 198 generators, 8 categories, instant multi-term bilingual search, numeric+slider controls, choice dropdowns, boolean checkboxes, debounced auto-regeneration |
| 4 | Wire into App.tsx → all 4 views | **Done**: one `generatedParts` pipeline feeds Viewer3D, Flat2DView, SheetCanvas, VectorEditor, parts tree, SVG/DXF export |
| 5 | Python IPC → SVG → Part2D[] | **Done**: `window.boxyBridge.generateSvg` → `parseSvgToParts` (upgraded) → kerf compensation → flat 3D assembly layout |
| 6 | Bilingual AR/RTL + EN/LTR | **Done**: all catalog strings in i18n.ts (ar+en), logical CSS properties (ps/pe/start/end), document.documentElement dir/lang now syncs with language toggle |
| 7 | tsc + build | **Both pass**: `npx tsc --noEmit` → 0 errors; `npm run build` → ✓ built (2143 modules) |
| 8 | This report | **Saved** |

## 2. Files Created / Modified / Deleted

**Created**
- `src/services/engine-types.ts` — Engine* IPC types (replaces boxy-types.ts)
- `src/services/engine-client.ts` — engine IPC client + browser fallbacks (replaces boxy-client.ts)
- `src/services/catalog.ts` — unified catalog model: 8 categories, bilingual labels, native entries, Python-generator classification rules, search/grouping
- `src/ui/components/UnifiedCatalog.tsx` — the unified catalog UI (~600 lines)

**Modified**
- `src/App.tsx` — catalog replaces the 11-button style selector; dual-source parts pipeline; engine flat-grid 3D layout (`layoutPartsFlat`); viewer framing from part bounds; native-only panels hidden when engine active; project save/load carries `engineGenerator`/`engineParams`; document dir/lang sync; reset clears engine state
- `src/engine-2d/svg-parser-bridge.ts` — major upgrade (see §3)
- `src/ui/layout/i18n.ts` — +18 catalog keys per language
- `src/storage/db.ts`, `src/ui/layout/ProjectsModal.tsx` — optional `engineGenerator`/`engineParams` project fields
- `electron/boxy-bridge.cjs` — bug fixes only (internal naming kept): ANSI-escape stripping in `--list` parsing **and** legacy disk-cache sanitization (cached categories contained raw `\x1b[4m…` codes); `--help` ANSI stripping; one retry on empty params; empty results never cached

**Deleted**
- `src/ui/components/BoxyNativeTab.tsx`
- `src/services/boxy-client.ts`
- `src/services/boxy-types.ts`

## 3. SVG Parser Upgrade (critical for engine parts)

The previous parser treated every `<path>` as a separate part, ignored holes, and only supported M/L/H/V/C/Q/Z. Boxes.py output uses one `<g id="p-N">` per physical part with blue inner-cut contours. New parser:

- **Part grouping**: each `<g id="p-N">` → one Part2D; generic SVGs fall back to per-shape parts
- **Hole classification**: subpaths split on M/m; largest-area contour = outer; contained contours (ray-casting test) = holes (`isHole: true`) — verified: ABox walls carry 5–7 finger-joint holes each
- **Full path grammar**: M/L/H/V/C/S/Q/T/A/Z absolute+relative; cubic/quadratic Bézier and elliptical-arc flattening (endpoint→center parameterization)
- **Layer semantics from Boxes.py ColorMode**: black=outer cut, blue=inner cut, green/cyan=score (etching), red=engrave (annotations); rgb() and hex forms
- Robust number regex (decimals/exponents), duplicate-point dedupe, multi-subpath M implicit linetos

## 4. Unified Catalog Architecture

```
UnifiedCatalog (sidebar)
├── native entries (11)  ── onSelectNative(type) ──► generatorMap[type](params) ─┐
└── python entries (187) ── getEngineGeneratorParams ──► dynamic controls        │
        │  thickness/burn synced with global manufacturing settings              │
        └── generateEngineSvg (IPC, debounced 700ms auto-regen, race-guarded)    │
                └── parseSvgToParts(svg, thickness, name) ──► rawEngineParts ────┤
                                                                                 ▼
App.generatedParts = kerf-compensate(parts) [+ layoutPartsFlat for engine parts]
        ├── Viewer3D (flat shelf-packed assembly, exploded view, part selection)
        ├── Flat2DView ├── SheetCanvas (bin-packing) ├── VectorEditor (Fabric.js)
        └── SVG 1:1 / DXF R12 export, parts tree, IndexedDB project save/load
```

**Categories (8):** Standard Boxes · Hinged/Sliding · Drawers/Dividers · Flex/Curved · Letters/Decor · Frames/Stands · Gears/Mechanical · Organizers. Python generators classified by name rules (gear/planetary/pulley→Gears, wall*/skadis→Organizers, *tray*/insert→Drawers, hinge/sliding→Hinged, frame/display/stand→Frames, flex/rounded→Flex, sign/decor→Letters) with engine-category fallback.

**UX details:** instant search across EN+AR names/descriptions/keywords (multi-term AND); Native/Python badges per entry; primary vs advanced parameter split; smart slider ranges (burn 0–1/0.01, thickness 0.5–15/0.1, x/y 10–600…); explicit Generate button + auto-regeneration; stale-response race guard; offline notice with launch instructions when not in Electron; saved projects restore engine generator + params and regenerate.

## 5. Verification (real tool output)

| Check | Result |
|-------|--------|
| `npx tsc --noEmit` | **0 errors** (run twice, after all changes) |
| `npm run build` | **✓ built** — 2143 modules, dist/assets/index-*.js 1,486 kB (chunk-size warning only, pre-existing) |
| Bridge: listGenerators | 9 clean categories, **187 generators** (ANSI codes stripped) |
| Bridge: getGeneratorParams('ABox') | 29 params parsed |
| Bridge: generateOutput ABox / FlexBox / Gears | all `success: true` (22KB / 20KB / 22KB SVG) |
| Live app (Electron + CDP): catalog | rendered, `window.boxyBridge` present, **zero "Boxy/بوكسي" strings in UI** |
| Live app: ABox IPC→parser | **6 parts**, correct dims (100×80 bottom, 100×50 / 80×50 walls), holes classified (7/7/5/5) |
| Live app: FlexBox IPC→parser | **4 parts** (curved walls flattened correctly) |
| Live app: click ABox entry | auto-generated → "✓ 6 قطعة جاهزة", parts tree = 6 |
| Live app: Flat2DView / SheetCanvas / VectorEditor / Viewer3D | 83 paths / 107 shapes / 2 canvases / 1 WebGL canvas — all populated |
| Live app: search "gear" | Gears/Mechanical category filtered, 7 gear entries |
| Live app: native hexagonal click | hexagon parts in tree, native dimension panels restored |
| Live app: AR↔EN toggle | html+root dir rtl↔ltr, lang ar↔en, catalog labels switch, no branding |

## 6. Notes / Caveats

- `electron/boxy-bridge.cjs` and `electron/preload.cjs` keep internal `boxy` naming per the task contract; only UI-facing names/strings were de-branded.
- FlexBox uses `--sx` (not `--x`); the catalog is param-metadata-driven so per-generator argument names are always correct.
- Agent-3 generators (cajonera/flex-box/hexagonal…) apply an internal clearance compensation and App applies kerf on top — pre-existing behavior, left untouched.
- "Unstable" engine generators (Castle, Platonic, Rotary…) may fail at the CLI; errors surface in the catalog's error panel instead of crashing (IPC handlers always return the expected shape).
- Bundle chunk-size warning (>500 kB) is pre-existing (three.js + fabric + opentype); code-splitting is a future optimization, not a regression.
- First `boxes.exe --list` cold start takes ~4 min; the disk cache (now ANSI-sanitized on load) makes subsequent launches instant.