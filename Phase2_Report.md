# Phase 2 Technical Report: Core Geometry Engine & Integrated Vector Editor
**Project:** Elnagar Print Laser Studio (استوديو النجار برنت لليزر)  
**Location:** `G:\ai\Elnagar-Print-Studio`  
**Status:** Phase 2 Complete (Core Modules & Vector Editor verified with zero TypeScript errors)

---

## 1. Mathematical Formulation of Laser Kerf Compensation

### The Physical Problem
In laser cutting, a focused laser beam has a finite physical diameter at the focal point, known as the **Kerf** ($K$), typically ranging between $0.08\text{ mm}$ and $0.25\text{ mm}$ depending on lens focal length, nozzle caliber, air assist pressure, and material thickness.

Because CNC controllers navigate along the mathematical centerline of the vector, the laser beam vaporizes material symmetrically on both sides of the path ($\frac{K}{2}$ to the left and $\frac{K}{2}$ to the right).
- **Without compensation:**
  - An outer part of nominal width $W$ ends up smaller: $W_{\text{actual}} = W - K$.
  - An inner slot/hole of nominal width $S$ ends up larger: $S_{\text{actual}} = S + K$.
  - Consequently, interlocking finger joints become loose, wobble, or fail to friction-fit.

### The Algorithmic Solution (`kerf-compensator.ts`)
Our engine uses Angus Johnson's **Clipper2** (`clipper2-ts`) polygon offset engine with double-precision floating point (`inflatePathsD`):

$$\Delta_{\text{offset}} = 
\begin{cases} 
+\frac{K}{2} & \text{for Outer Boundaries (Expansion)} \\
-\frac{K}{2} & \text{for Inner Holes and Mortise Slots (Shrinkage)}
\end{cases}$$

1. **Topological Classification**:
   The signed polygon area is computed via the Shoelace Formula:
   $$A = \frac{1}{2} \sum_{i=0}^{n-1} (x_i y_{i+1} - x_{i+1} y_i)$$
   - If $A > 0$ (Counter-Clockwise in Cartesian space), the contour is an **Outer Boundary**, and is dilated outwards by $+\frac{K}{2}$.
   - If $A < 0$ (Clockwise in Cartesian space), the contour is an **Inner Hole**, and is eroded inwards by $-\frac{K}{2}$.
2. **Corner Sharpness Preservation**:
   Standard CNC square joints must not be chamfered or filleted during offset. We configure `JoinType.Miter` with a `MiterLimit = 3.0` and `EndType.Polygon` to preserve razor-sharp $90^\circ$ corners.

---

## 2. Mathematical Formulation of Finger & Box Joints

### Symmetrical Odd Division (`joint-solver.ts`)
To achieve symmetrical, aesthetically balanced box joints that interlock naturally without directionality bias:
1. Given edge length $L$, material thickness $t$, and target finger width $w_{\text{target}}$:
   $$\text{Estimated Teeth } k = \max\left(1, \text{round}\left(\frac{L / w_{\text{target}} - 1}{2}\right)\right)$$
2. The edge is divided into an **odd number of total segments** $M = 2k + 1$:
   $$w_{\text{tooth}} = \frac{L}{2k + 1}$$
3. **Male Edge Profile:**
   - Alternates as: $[\text{Tab}_0, \text{Notch}_1, \text{Tab}_2, \dots, \text{Tab}_{2k}]$.
   - Starts with a Tab at $x = 0$ and ends with a Tab at $x = L$.
   - Protrudes perpendicularly outward by vector $\vec{n} \cdot t$.
4. **Female Edge Profile:**
   - Alternates as: $[\text{Notch}_0, \text{Tab}_1, \text{Notch}_2, \dots, \text{Notch}_{2k}]$.
   - Starts with a Notch at $x = 0$ and ends with a Notch at $x = L$.
5. **Clearance Tolerancing ($\delta$):**
   - For press-fit (wood glue or friction assembly): $\delta = 0.00\text{ mm}$ (kerf compensation alone provides the ideal interference fit).
   - For smooth slip-fit: $\delta = 0.05\text{ mm} \sim 0.15\text{ mm}$, widening the female notch width to $w_{\text{tooth}} + \delta$.

---

## 3. Half-Lap Divider Algorithm (Internal Compartments)

For grid organizers and internal compartments, dividers cross at $90^\circ$ angles without glue:
1. For two intersecting dividers of height $H$ and material thickness $t$:
   - **Divider A (Top-Slotted):** Slots are cut from top edge $y = H$ down to $y = \frac{H}{2} - \delta$.
   - **Divider B (Bottom-Slotted):** Slots are cut from bottom edge $y = 0$ up to $y = \frac{H}{2} + \delta$.
2. **Slot Dimensions:**
   $$\text{Slot Width} = t + \delta, \quad \text{Slot Depth} = \frac{H}{2} + \delta$$
3. When Divider A is pressed over Divider B, their top and bottom edges lock perfectly coplanar.

---

## 4. Complex Letter & Vector Generator (`complex-generator.ts`)

Converts any TrueType font vector character into a 3D channel box:
1. **Bezier Decomposition:**
   Approximates Quadratic ($Q$) and Cubic ($C$) Bezier curves into discrete polyline vertices with adaptive stepping ($N_{\text{steps}} = 10$).
2. **Face Generation with Mortises:**
   Traverses outer perimeters and inner islands (e.g. the central triangle in 'A'). At every segment exceeding $1.5 \times \text{tabWidth}$, a rectangular slot of $(w_{\text{tab}} + \delta) \times (t + \delta)$ is milled into the front and back face.
3. **Wall Strip Generation with Tenons:**
   Produces rectangular return wall strips of height equal to the box depth, with bottom and top tenon teeth projecting by $t$ to plug directly into the face slots.

---

## 5. Smart 2D Vector Editor (`VectorEditor.tsx`)

A React component wrapping **Fabric.js** tailored specifically for CNC laser preparation:
- **Direct Part Ingestion:** Automatically converts `Part2D[]` contours into grouped Fabric objects.
- **Decomposition (Ungrouping):** Allows breaking assemblies into individual contours and modifying/moving nodes.
- **Color-Coded Laser Layers:**
  - `CUT`: Red (`#FF2222`), $0.15\text{ mm}$ vector cut line.
  - `SCORE`: Blue (`#0099FF`), high-speed surface vector marking.
  - `ENGRAVE`: Dark Gray / Black, raster surface engraving for logos/text.
- **AutoCAD DXF R12 Exporter (`dxf-exporter.ts`):**
  - Generates strict AutoCAD Release 12 ASCII format (`AC1009`).
  - Converts all geometry exclusively into `LINE` and `ARC` entities.
  - Zero Spline or NURBS entities, eliminating compatibility errors on Ruida (RDWorks), Leetro, and Trocen DSP controllers.
- **1:1 Scale SVG Exporter:**
  - Outputs SVG with millimeter physical dimensions (`width="...mm"`, `height="...mm"`) and matching layer groupings.

---

## 6. Verification Status
- `npm run build` and `npx tsc --noEmit` executed: **0 errors**.
- All modules are modular, strictly typed, and completely offline-capable.
