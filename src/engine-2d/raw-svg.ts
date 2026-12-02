/**
 * Raw SVG utilities for Python-engine generators.
 *
 * The Python engine (boxes.py) already emits exact, machine-ready SVG in
 * millimetre user units with correctly nested transforms. For those outputs we
 * NEVER re-parse or rewrite geometry: the raw markup is rendered verbatim and
 * exported verbatim. These helpers only read metadata (physical size) and
 * strip executable content before inline display.
 */

export interface SvgSizeMm {
  /** Physical width in millimetres */
  width: number;
  /** Physical height in millimetres */
  height: number;
  /** viewBox origin (usually 0,0) */
  minX: number;
  minY: number;
}

/** CSS reference resolution used by SVG: 96 px per inch. */
export const PX_PER_MM = 96 / 25.4;

const UNIT_TO_MM: Record<string, number> = {
  mm: 1,
  cm: 10,
  in: 25.4,
  pt: 25.4 / 72,
  pc: 25.4 / 6,
  px: 25.4 / 96,
};

function parseLengthMm(value: string | null): number | null {
  if (!value) return null;
  const m = value.trim().match(/^(-?[\d.]+(?:e[-+]?\d+)?)\s*([a-z%]*)$/i);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  const unit = (m[2] || 'px').toLowerCase();
  const factor = UNIT_TO_MM[unit];
  if (factor === undefined) return null;
  return n * factor;
}

/**
 * Read the physical size of an SVG in millimetres.
 * Prefers the viewBox (boxes.py always writes millimetre user units), then
 * falls back to width/height attributes.
 */
export function getSvgSizeMm(svgText: string): SvgSizeMm {
  const fallback: SvgSizeMm = { width: 100, height: 100, minX: 0, minY: 0 };
  if (!svgText) return fallback;

  let width: number | null = null;
  let height: number | null = null;
  let minX = 0;
  let minY = 0;
  let viewW: number | null = null;
  let viewH: number | null = null;

  const sizeRe = /<(?:svg)\b[^>]*>/i;
  const tag = svgText.match(sizeRe)?.[0] ?? svgText.slice(0, 4000);

  const vbMatch = tag.match(/viewBox\s*=\s*["']([^"']+)["']/i);
  if (vbMatch) {
    const parts = vbMatch[1]
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (parts.length === 4 && parts.every((n) => Number.isFinite(n))) {
      [minX, minY, viewW, viewH] = parts;
    }
  }

  const wMatch = tag.match(/\bwidth\s*=\s*["']([^"']+)["']/i);
  const hMatch = tag.match(/\bheight\s*=\s*["']([^"']+)["']/i);
  width = parseLengthMm(wMatch?.[1] ?? null);
  height = parseLengthMm(hMatch?.[1] ?? null);

  // boxes.py writes width/height in mm and a matching viewBox. Prefer the
  // explicit physical size; if only a viewBox exists, its units are mm.
  const finalW = width ?? viewW;
  const finalH = height ?? viewH;

  if (!finalW || !finalH || !Number.isFinite(finalW) || !Number.isFinite(finalH)) {
    return fallback;
  }
  return {
    width: finalW,
    height: finalH,
    minX: Number.isFinite(minX) ? minX : 0,
    minY: Number.isFinite(minY) ? minY : 0,
  };
}

/**
 * Strip executable content from raw SVG before inline display.
 * Geometry, attributes, styles and comments are preserved byte-for-byte
 * otherwise (no re-serialisation, no coordinate changes).
 */
export function sanitizeSvgMarkup(svgText: string): string {
  if (!svgText) return '';
  return svgText
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<foreignObject\b[\s\S]*?<\/foreignObject\s*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')
    .replace(/\s(?:href|xlink:href)\s*=\s*["']\s*javascript:[^"']*["']/gi, '');
}

/** Count physical part groups emitted by the Python engine (`<g id="p-N">`). */
export function countSvgParts(svgText: string): number {
  const matches = svgText.match(/<g\b[^>]*\bid\s*=\s*["']p-?\d+["']/gi);
  return matches ? matches.length : 0;
}

/** Human-readable millimetre value with a stable number of decimals. */
export function formatMm(value: number, decimals = 1): string {
  if (!Number.isFinite(value)) return '—';
  return value.toFixed(decimals).replace(/\.0+$/, '');
}
