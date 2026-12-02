# SmartJoineryEngine — Integration Contract

`src/engine-2d/joinery-engine.ts` is the ONE authoritative joinery brain for the
studio. It is re-exported through `src/engine-2d/joint-export-core.ts` and
`src/engine-2d/index.ts`.

## Workshop defaults (hard requirement)

```
thickness = 2.6 mm   kerf = 0.000 mm   clearance = 0.000 mm   (1:1 zero-kerf)
```

`DEFAULT_JOINERY_CONFIG` encodes exactly that. `JOINERY_PRESETS` exposes the
`standard_1to1` / `press_fit` / `easy_assembly` quick presets.

## Configuration

```ts
interface JoineryConfig {
  thickness: number;                 // 1.0 – 12.0, default 2.6
  distributionMode: 'auto' | 'fixed_width' | 'fixed_count';   // default auto
  tabWidth: number;                  // 3 – 45, default 12 (target / exact width)
  fingerCount: number;               // 1 – 24, default 3 (fixed_count only)
  cornerMargin: number;              // 3 – 35, default 8
  gapRatio: number;                  // 0.5 – 2.2, default 1
  minTabWidth: number;               // default 4
  tabDepthMode: 'flush' | 'recessed' | 'protruding';  // default flush
  tabDepthDelta: number;             // default 0
  cornerRelief: 'sharp' | 'micro_fillet';             // default sharp
  kerf: number;                      // default 0
  clearance: number;                 // default 0
}
```

Helpers: `normalizeJoineryConfig(partial)`, `resolveJoineryConfig({ joinery,
thickness, fingerWidth, fingerCount, clearance })` (legacy adapter — with no
`joinery` the historical `fingerWidth/fingerCount/clearance` behaviour is
preserved **byte-identically**), `SmartJoineryEngine.resolve(...)`.

## Solvers

| Function | Purpose |
| --- | --- |
| `planEdgeIntervals(span, config, obstacles?)` | symmetric obstacle-aware tab intervals; returns `{ intervals, tabWidths, tabWidth, gap, tabCount, margin, subSpans, status, warnings }` |
| `buildFingerJointEdge({ start, end, normal, config, role })` | stepped male/female edge polyline, zero duplicate vertices |
| `buildPairedTabAndMortise({ malePartId, femalePartId, config, maleCenter, femaleCenter, maleAxis, femaleAxis, nominalWidth, ... })` | ONE call emits the male tab rect/polygon AND the female slot rect/polygon + `JointRecord` |
| `buildCurvedPolylineJoints(polyline, config, { closed, obstacles })` | arc-length curved / kinked contour tabs + `curvedMortiseSlots(matingPolyline, tabs, config)` |
| `buildAngledAndSlopedJoints(span, tilt, dihedral, config)` | `projectedDepth = t/cos θ`, `dihedralInset = (t/2)cot(β/2)`, inclined slot |
| `buildHalfLapJoint({ length, height, config, slotPositions, slotFromTop })` | exact half-lap notches + records |
| `buildWorldMatingPair({ worldMatingPoint, malePart, femalePart, config, nominalWidth, ... })` | inverse-transforms ONE 3D world seam point into both part-local frames, then builds the pair — **preferred for tilted/mirrored parts** |
| `partLocalToWorld(part, [x,y])` / `partWorldToLocal(part, [x,y,z])` | exact viewer transform (bounds-centred local frame + Euler XYZ + position) |

## Telemetry contract

Every structural joint MUST be registered: `attachJointRecords(parts, records)`
attaches each `JointRecord` to both participating parts (`part.joints`).

```ts
interface JointRecord {
  id: string;                       // unique within one generation
  type: 'finger'|'mortise'|'half_lap'|'curved'|'angled';
  malePartId: string; femalePartId: string;   // MUST match real Part2D.id
  tabWidth: number; slotWidth: number;        // NOMINAL (clearance included in slot)
  tabDepth: number; slotDepth: number;
  maleLocalCenter: Point2D; femaleLocalCenter: Point2D; // part-local mm
  status: 'ok'|'clamped'|'warning'; warningReason?: string;
  maleRect?: JointRect; femaleRect?: JointRect;          // keep-out source
}
```

Rules:
- centres are in the panel's own local millimetres (same frame as contour points).
- with `kerf = clearance = 0`, `tabWidth === slotWidth` exactly.
- `malePartId`/`femalePartId` must be existing part ids and describe the SAME
  physical interface (world-space centres coincide after `partLocalToWorld`).
- decorative-cutout safety: `getJoineryKeepOutZones(part)` derives padded
  polygons from `maleRect`/`femaleRect`.

## Integration rules for generators

1. Add `joinery?: Partial<JoineryConfig>` to the generator's options interface
   (and forward `params.joinery` from `src/generators/index.ts` — the root agent
   owns that file's five complex entries).
2. Resolve: `const config = resolveJoineryConfig({ joinery, thickness, fingerWidth, fingerCount, clearance })`.
3. Replace hardcoded tab widths/counts with `planEdgeIntervals` /
   `distributeTabs` / `SmartJoineryEngine` solvers.
4. Do NOT change geometry when `joinery` is absent (legacy byte-identical).
5. Attach `JointRecord`s for every paired tab/slot.
6. Never touch file scope outside your assignment.

## Verification

```bash
npx tsc --noEmit
node scripts/verify-geometry.mjs --<your-suite>
```
