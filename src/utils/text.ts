/**
 * Text hygiene helpers.
 *
 * Project files are UTF-8, but names can still arrive from legacy IndexedDB
 * records, old caches or the Windows ANSI code page (the classic "Ø§Ù„..." /
 * "Ã..." mojibake). Repair is applied only when the string actually looks
 * like UTF-8 bytes decoded as Latin-1/CP1252, so valid Arabic is untouched.
 */

const MOJIBAKE_HINT = /[ÃÂÐÑØÙ][\u0080-\u00FF\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u0192\u02C6\u02DC\u2013\u2014\u2018\u2019\u201A\u201C\u201D\u201E\u2020\u2021\u2022\u2026\u2030\u2039\u203A\u20AC\u2122]/;

function looksLikeMojibake(value: string): boolean {
  if (!value) return false;
  if (!MOJIBAKE_HINT.test(value)) return false;
  // A genuine Arabic string contains Arabic letters; mojibake contains the
  // Latin-1 "Ø/Ù/Ã" lead bytes instead.
  return !/[\u0600-\u06FF]/.test(value);
}

/**
 * Reverse the common UTF-8 → Latin-1 mojibake. Returns the input unchanged
 * when it does not look corrupted or cannot be decoded losslessly.
 */
export function repairMojibake(value: string | undefined | null): string {
  if (!value) return '';
  if (!looksLikeMojibake(value)) return value;
  try {
    const bytes = new Uint8Array(value.length);
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      if (code > 0xff) return value;
      bytes[i] = code;
    }
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    // Only accept a repair that actually yields non-Latin text.
    return decoded === value ? value : decoded;
  } catch {
    return value;
  }
}
