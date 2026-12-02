/**
 * Elnagar Print Laser Studio - Complex 3D Shape & Letter Generator
 * Uses OpenType.js to convert text/vector characters into manufacturing parts with finger joints.
 * 
 * Manufacturing Architecture:
 * 1. Vector Extraction:
 *    - Decomposes font glyph bezier curves (Cubic & Quadratic) into discrete CNC polylines.
 *    - Segregates outer boundary contours from interior hole islands (e.g. inner triangle of 'A').
 * 2. Finger-Jointed Perimeter Slots (Mortises):
 *    - Traces along each edge segment of the letter perimeter.
 *    - Cuts rectangular slot mortises of size (tabWidth x materialThickness) into the front/back face.
 * 3. Side Return Walls (Tenon Strips):
 *    - Generates corresponding side wall panels of height (boxDepth).
 *    - Bottom edge has male tenons inserting into the front face slots.
 *    - Top edge has male tenons inserting into the back face slots.
 *    - Seams between adjacent wall strips interlock with finger joints.
 */

import opentype from 'opentype.js';
import { areaD, PointD } from 'clipper2-ts';
import type { Point2D, Contour2D, Part2D, BoundingBox2D } from './types';
import { FingerJointSolver } from './joint-solver';

/** Even-odd ray-cast containment test. */
function pointInPolygon2D(point: Point2D, polygon: Point2D[]): boolean {
  const [px, py] = point;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Signed shoelace area (positive = CCW). */
function polygonArea(points: Point2D[]): number {
  let a = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

export interface LetterBoxOptions {
  text: string;
  font?: opentype.Font;
  fontSizeMm?: number;
  boxDepthMm?: number;
  materialThicknessMm?: number;
  tabWidthMm?: number;
  clearanceMm?: number;
}

export class ComplexLetterGenerator {
  /**
   * Converts an opentype.js Path into closed 2D polygon contours.
   */
  public static pathCommandsToContours(
    commands: opentype.PathCommand[],
    bezierSteps: number = 8
  ): Contour2D[] {
    const contours: Contour2D[] = [];
    let currentPoints: Point2D[] = [];
    let startX = 0;
    let startY = 0;
    let curX = 0;
    let curY = 0;

    for (const cmd of commands) {
      switch (cmd.type) {
        case 'M':
          if (currentPoints.length >= 3) {
            contours.push(this.createContour(currentPoints, `c-${contours.length}`));
          }
          currentPoints = [[cmd.x, cmd.y]];
          startX = cmd.x;
          startY = cmd.y;
          curX = cmd.x;
          curY = cmd.y;
          break;

        case 'L':
          currentPoints.push([cmd.x, cmd.y]);
          curX = cmd.x;
          curY = cmd.y;
          break;

        case 'C': {
          // Cubic Bezier curve
          const { x1, y1, x2, y2, x, y } = cmd;
          for (let step = 1; step <= bezierSteps; step++) {
            const t = step / bezierSteps;
            const mt = 1 - t;
            const px =
              mt * mt * mt * curX +
              3 * mt * mt * t * x1 +
              3 * mt * t * t * x2 +
              t * t * t * x;
            const py =
              mt * mt * mt * curY +
              3 * mt * mt * t * y1 +
              3 * mt * t * t * y2 +
              t * t * t * y;
            currentPoints.push([px, py]);
          }
          curX = x;
          curY = y;
          break;
        }

        case 'Q': {
          // Quadratic Bezier curve
          const { x1, y1, x, y } = cmd;
          for (let step = 1; step <= bezierSteps; step++) {
            const t = step / bezierSteps;
            const mt = 1 - t;
            const px = mt * mt * curX + 2 * mt * t * x1 + t * t * x;
            const py = mt * mt * curY + 2 * mt * t * y1 + t * t * y;
            currentPoints.push([px, py]);
          }
          curX = x;
          curY = y;
          break;
        }

        case 'Z':
          if (
            currentPoints.length > 0 &&
            (curX !== startX || curY !== startY)
          ) {
            currentPoints.push([startX, startY]);
          }
          if (currentPoints.length >= 3) {
            contours.push(this.createContour(currentPoints, `c-${contours.length}`));
          }
          currentPoints = [];
          break;
      }
    }

    if (currentPoints.length >= 3) {
      contours.push(this.createContour(currentPoints, `c-${contours.length}`));
    }

    return contours;
  }

  private static createContour(points: Point2D[], id: string): Contour2D {
    // Determine if it's an outer contour or hole using signed area:
    const pathD: PointD[] = points.map(([x, y]) => ({ x, y }));
    const area = areaD(pathD);
    // In OpenType / SVG: outer curves usually have opposite winding from hole cutouts
    const isHole = area < 0;

    return {
      id,
      points,
      isHole,
      closed: true,
      layer: 'cut'
    };
  }

  /**
   * Generates a fallback polygonal representation of the letter "A" if no font is loaded yet.
   */
  public static getFallbackLetterA(size: number = 150): Contour2D[] {
    const scale = size / 100;
    // Outer triangle of 'A':
    const outer: Point2D[] = [
      [10 * scale, 0 * scale],
      [40 * scale, 100 * scale],
      [60 * scale, 100 * scale],
      [90 * scale, 0 * scale],
      [70 * scale, 0 * scale],
      [58 * scale, 35 * scale],
      [42 * scale, 35 * scale],
      [30 * scale, 0 * scale]
    ];

    // Inner triangle hole of 'A':
    const innerHole: Point2D[] = [
      [50 * scale, 75 * scale],
      [44 * scale, 50 * scale],
      [56 * scale, 50 * scale]
    ];

    return [
      { id: 'outer-A', points: outer, isHole: false, closed: true, layer: 'cut' },
      { id: 'hole-A', points: innerHole, isHole: true, closed: true, layer: 'cut' }
    ];
  }

  /**
   * Rebuilds the entire createLetterBox with correct assembly geometry.
   * Key fixes vs. original:
   *  - Multi-tab distribution: place slots every ~tabWidthMm along long segments.
   *  - Wall strip assemblyTransform: perimeter tracking with 3D rotation so viewer-3d
   *    places each strip along the letter outline instead of stacking at origin.
   *  - isHole: use winding-number / area sign on the RAW font contour BEFORE
   *    normalization so multi-path glyphs ('A', 'B', '8') are classified correctly.
   *  - Letter text: supports multi-character strings (each glyph laid out left-to-right).
   */
  public static createLetterBox(options: LetterBoxOptions): Part2D[] {
    const {
      text = 'A',
      font,
      fontSizeMm = 120,
      boxDepthMm = 40,
      materialThicknessMm = 3.0,
      tabWidthMm = 8.0,
      clearanceMm = 0 // STRICT 1:1 CAD MODE — zero clearance
    } = options;

    let baseContours: Contour2D[] = [];

    if (font) {
      const numChars = text.length;
      const glyphAdvances: number[] = [];

      let cursorX = 0;
      for (let ci = 0; ci < numChars; ci++) {
        const char = text[ci];
        const glyphIndex = font.charToGlyphIndex(char);
        const glyph = font.glyphs.get(glyphIndex);
        if (!glyph) { cursorX += fontSizeMm * 0.6; continue; }

        const advanceWidth = glyph.advanceWidth ?? fontSizeMm * 0.6;
        glyphAdvances.push(advanceWidth);

        const path = font.getPath(char, 0, fontSizeMm, fontSizeMm);

        // Translate x by cursorX, flip Y (opentype Y↓ → CAD Y↑)
        for (const cmd of path.commands) {
          if ('x' in cmd && typeof cmd.x === 'number') cmd.x = cmd.x + cursorX;
          if ('y' in cmd && typeof cmd.y === 'number') cmd.y = fontSizeMm - cmd.y;
          if ('x1' in cmd && typeof (cmd as any).x1 === 'number') (cmd as any).x1 = (cmd as any).x1 + cursorX;
          if ('y1' in cmd && typeof (cmd as any).y1 === 'number') (cmd as any).y1 = fontSizeMm - (cmd as any).y1;
          if ('x2' in cmd && typeof (cmd as any).x2 === 'number') (cmd as any).x2 = (cmd as any).x2 + cursorX;
          if ('y2' in cmd && typeof (cmd as any).y2 === 'number') (cmd as any).y2 = fontSizeMm - (cmd as any).y2;
        }

        const contours = this.pathCommandsToContours(path.commands, 10);
        for (const c of contours) {
          baseContours.push({ ...c, id: `g${ci}-${c.id}` });
        }

        cursorX += (advanceWidth / (font.unitsPerEm || 1000)) * fontSizeMm;
      }
    }

    if (!baseContours || baseContours.length === 0) {
      baseContours = this.getFallbackLetterA(fontSizeMm);
    }

    // Compute bounding box of entire layout
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const c of baseContours) {
      for (const [x, y] of c.points) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }

    // Normalize to origin, then classify outer vs. hole by CONTAINMENT.
    // Font outline windings are not standardised (the fallback 'A' outline is
    // CW), so an area sign alone misclassifies glyphs. Processing contours from
    // the largest area down, a contour is a hole iff it lies inside an odd
    // number of already-classified contours. Winding is then canonicalised:
    // CCW outers, CW holes — the form every downstream consumer assumes
    // (Three.js extrusion, the material-outward normal law, hole assignment).
    const shifted: Point2D[][] = baseContours.map((c) =>
      c.points.map(([x, y]) => [x - minX, y - minY] as Point2D)
    );
    const areas = shifted.map((pts) => polygonArea(pts));
    const byArea = shifted
      .map((_, i) => i)
      .sort((a, b) => Math.abs(areas[b]) - Math.abs(areas[a]));
    const isHoleFlag: boolean[] = new Array(shifted.length).fill(false);
    const decided: number[] = [];
    for (const i of byArea) {
      let crossings = 0;
      for (const j of decided) {
        if (pointInPolygon2D(shifted[i][0], shifted[j])) crossings++;
      }
      isHoleFlag[i] = crossings % 2 === 1;
      decided.push(i);
    }
    const normalizedContours: Contour2D[] = baseContours.map((c, i) => {
      const isHole = isHoleFlag[i];
      const wrongWay = isHole ? areas[i] > 0 : areas[i] < 0;
      return { ...c, points: wrongWay ? [...shifted[i]].reverse() : shifted[i], isHole };
    });

    const W = maxX - minX;
    const H = maxY - minY;
    const t = materialThicknessMm;

    // ── Perimeter walls ──────────────────────────────────────────────────────
    // The two letter faces sit on the planes z = ±D/2. Each wall body fills the
    // inner gap (length D − t) and its two tenon tabs exactly fill the face
    // thickness t, so one strip spans [−(D+t)/2, +(D+t)/2] about z = 0.
    // Exactly ONE strip is built per perimeter segment.
    const D = Math.max(boxDepthMm, t * 2 + 1e-6);
    const bodyLen = Math.max(D - t, t * 0.5);
    const slotContours: Contour2D[] = [];
    const wallParts: Part2D[] = [];

    let wallIndex = 0;

    for (const contour of normalizedContours) {
      const pts = contour.points;
      const numPts = pts.length;

      for (let i = 0; i < numPts; i++) {
        const p1 = pts[i];
        const p2 = pts[(i + 1) % numPts];

        const dx = p2[0] - p1[0];
        const dy = p2[1] - p1[1];
        const segLen = Math.hypot(dx, dy);
        if (segLen < 2) continue;

        const tx = dx / segLen;
        const ty = dy / segLen;
        const nx = -ty;   // left normal (in-plane, right-handed with t)
        const ny = tx;

        if (segLen < tabWidthMm * 1.5) continue;

        // Material-outward normal (right of the traversal for a CCW outer, and
        // equally out of the solid for a CW hole boundary).
        const outX = ty;
        const outY = -tx;

        // The wall body sits INSIDE the silhouette: its outer face is flush
        // with the cut edge, its centre plane t/2 inward.
        const midX = (p1[0] + p2[0]) / 2;
        const midY = (p1[1] + p2[1]) / 2;
        const wallX = midX - (t / 2) * outX;
        const wallY = midY - (t / 2) * outY;

        // One mortise per wall, centred on the tenon: tabWidth+clearance along
        // the tangent and exactly t across it, hence fully inside the plate.
        // The point order is clockwise so the contour is a true hole.
        const halfW = (tabWidthMm + clearanceMm) / 2;
        const halfT = t / 2;

        slotContours.push({
          id: `slot-${wallIndex}`,
          points: [
            [wallX - halfW * tx - halfT * nx, wallY - halfW * ty - halfT * ny],
            [wallX - halfW * tx + halfT * nx, wallY - halfW * ty + halfT * ny],
            [wallX + halfW * tx + halfT * nx, wallY + halfW * ty + halfT * ny],
            [wallX + halfW * tx - halfT * nx, wallY + halfW * ty - halfT * ny]
          ],
          isHole: true,
          closed: true,
          layer: 'cut'
        });

        // ── Wall strip with exact 3D assembly transform ─────────────────────
        // Local +X → perimeter tangent, local +Y → world +Z (extrusion axis).
        // Rz(rotZ)·Rx(π/2) decomposes in Three.js XYZ order as [π/2, rotZ, 0].
        const rotZ = Math.atan2(ty, tx);

        // Positions are relative to the letter bounding-box centre because
        // part2DToMesh() re-centres every mesh on its own bounds.
        const strip = this._buildWallStrip(segLen, bodyLen, t, tabWidthMm, clearanceMm);
        wallParts.push({
          ...strip,
          id: `wall-strip-${wallIndex}`,
          name: `Wall Strip ${wallIndex + 1} (${Math.round(segLen)}mm)`,
          nameAr: `شريط جدار ${wallIndex + 1} (${Math.round(segLen)} مم)`,
          materialThickness: t,
          assemblyTransform: {
            position: [wallX - W / 2, wallY - H / 2, 0] as [number, number, number],
            rotation: [Math.PI / 2, rotZ, 0] as [number, number, number],
            normal: [outX, outY, 0] as [number, number, number]
          }
        });

        wallIndex++;
      }
    }

    // Assemble the Front Face (plane z = +D/2)
    const frontFace: Part2D = {
      id: 'part-letter-front',
      name: `Letter Face '${text}' (Front)`,
      nameAr: `واجهة الحرف '${text}' (أمامية)`,
      materialThickness: t,
      contours: [...normalizedContours, ...slotContours],
      bounds: { minX: 0, minY: 0, maxX: W, maxY: H, width: W, height: H },
      assemblyTransform: {
        position: [0, 0, D / 2],
        rotation: [0, 0, 0],
        normal: [0, 0, 1]
      }
    };

    // Assemble the Back Face (plane z = −D/2)
    const backFace: Part2D = {
      id: 'part-letter-back',
      name: `Letter Face '${text}' (Back/Lid)`,
      nameAr: `واجهة الحرف '${text}' (خلفية/غطاء)`,
      materialThickness: t,
      contours: [...normalizedContours, ...slotContours],
      bounds: { minX: 0, minY: 0, maxX: W, maxY: H, width: W, height: H },
      assemblyTransform: {
        position: [0, 0, -D / 2],
        rotation: [0, 0, 0],
        normal: [0, 0, -1]
      }
    };

    return [frontFace, backFace, ...wallParts];
  }

  /**
   * Constructs the shared wall-strip polygon (no assembly transform — caller sets it).
   * The body is `bodyLength` tall; the two tenon tabs add `t` beyond each end.
   */
  private static _buildWallStrip(
    segLen: number,
    bodyLength: number,
    t: number,
    tabWidthMm: number,
    clearanceMm: number
  ): Part2D {
    const tabW = Math.max((segLen - tabWidthMm) / 2, 0);
    const body = Math.max(bodyLength, t * 0.5);
    const wallStrip: Point2D[] = [
      [0, 0],               // bottom-left
      [tabW, 0],            // tab starts
      [tabW, -t],           // bottom tab
      [tabW + tabWidthMm, -t],
      [tabW + tabWidthMm, 0], // tab ends
      [segLen, 0],
      [segLen, body],
      [tabW + tabWidthMm, body],
      [tabW + tabWidthMm, body + t], // top tab
      [tabW, body + t],
      [tabW, body],
      [0, body]
    ];

    return {
      id: 'wall-strip',
      name: 'Wall Strip',
      materialThickness: t,
      contours: [{ id: 'contour-wall', points: wallStrip, isHole: false, closed: true, layer: 'cut' }],
      bounds: { minX: 0, minY: -t, maxX: segLen, maxY: body + t, width: segLen, height: body + 2 * t }
    };
  }
}
