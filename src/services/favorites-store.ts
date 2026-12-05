/**
 * Workshop favourites — ONE version-safe, self-healing source of truth.
 *
 * Why this module exists
 * ----------------------
 * The old favourites list lived in a single `localStorage` key
 * (`elnagar.catalog.favorites.v1`) with no mirror and no migration. That key is
 * siloed per *origin*, so all of these silently produced an empty list:
 *
 *   • opening the app on `127.0.0.1:5173` after starring on `localhost:5173`
 *     (different origin → different localStorage),
 *   • the Electron `file://` origin vs. the dev server,
 *   • clearing site data / "clear cache",
 *   • a `hideCatalogEntry()` call, which stripped the star with the removal.
 *
 * And because the sidebar rendered the block behind
 * `{favorites.length > 0 && …}`, an empty store made the whole «المفضلة» list
 * vanish instead of showing an empty state.
 *
 * This module fixes the storage half of that:
 *   1. A single stable key — `elnagar_studio_favorites_v1` — that is never
 *      renamed or wiped by the app.
 *   2. A live mirror into IndexedDB (`PrefsStorage`, see `src/storage/db.ts`),
 *      hydrated back into localStorage on startup when localStorage is empty.
 *   3. A one-time migration that merges every legacy key, an IndexedDB copy, the
 *      user's confirmed production favourites and any `NotesHolder` entry, then
 *      keeps ONLY ids that exist in the live catalog (deduplicated, in order).
 *
 * After the one-time seed the list is entirely user-owned: removals are never
 * undone, and new stars are always prepended.
 */

import { PrefsStorage } from '../storage/db';

/** The canonical, version-safe favourites key. Never renamed. */
export const FAVORITES_STORAGE_KEY = 'elnagar_studio_favorites_v1';

/** Written once the initial merge finished, so removals are never undone. */
const SEEDED_KEY = 'elnagar_studio_favorites_seeded_v1';

/**
 * Written once the Python-engine catalog has been folded in. The engine list is
 * asynchronous (and absent entirely in a browser without Electron), so its
 * `NotesHolder` generator can only be validated on a later pass.
 */
const PY_SEEDED_KEY = 'elnagar_studio_favorites_py_seeded_v1';

/** Every legacy favourites key older builds may have written. */
const LEGACY_KEYS = [
  'elnagar.catalog.favorites.v1',
  'elnagar.favorites.v1',
  'elnagar.favorites',
  'elnagar_favorites',
  'elnagar_starred_generators',
  'favorites',
] as const;

/**
 * The user's confirmed production favourites, expressed as generator *types*.
 * `native:<type>` is the catalog id; the resolver also accepts a bare type.
 */
export const DEFAULT_FAVORITE_GENERATOR_TYPES = [
  'kitchen-towel',
  'gift-box',
  'ramadan-crescent',
  'serving-tray',
  'desk-organizer',
  'quad-lantern',
  'shape2box',
  'collage-frame',
  'perpetual-calendar',
  'house-box',
] as const;

/**
 * One-time marker: existing profiles seeded before the house-box generator was
 * added still get it in «المفضلة ★» on the next launch, without resurrecting
 * any star the user removed afterwards.
 */
const HOUSE_BOX_SEEDED_KEY = 'elnagar_studio_favorites_house_box_seeded_v1';

/** Matches the Boxes.py `NotesHolder` generator (and `NoteHolder` variants). */
export const NOTES_HOLDER_PATTERN = /notes?holder/i;

/** Fired on every favourites write so all consumers stay in live sync. */
export const FAVORITES_EVENT = 'elnagar:catalog-prefs';

// ─────────────────────────────────────────────────────────────────────────────
//  Low-level helpers
// ─────────────────────────────────────────────────────────────────────────────

function hasWindow(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

function emit(): void {
  try {
    window.dispatchEvent(new Event(FAVORITES_EVENT));
  } catch {
    /* non-browser environment — nothing to sync */
  }
}

/** Deduplicate + keep only non-empty strings, preserving first-seen order. */
function normalizeIdList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (typeof raw !== 'string') continue;
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** Read one raw localStorage value, or `null` when the key is absent. */
function readRaw(key: string): string | null {
  if (!hasWindow()) return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeRaw(key: string, value: string): void {
  if (!hasWindow()) return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* storage disabled — the IndexedDB mirror still holds the value */
  }
}

function readFlag(key: string): boolean {
  return readRaw(key) === '1';
}

function writeFlag(key: string): void {
  writeRaw(key, '1');
}

/** Parse a JSON array out of one legacy key (tolerates junk). */
function readLegacyList(key: string): string[] {
  const raw = readRaw(key);
  if (!raw) return [];
  try {
    return normalizeIdList(JSON.parse(raw) as unknown);
  } catch {
    return [];
  }
}

/** The canonical key's parsed value, or `null` when the key is absent. */
function readCanonical(): string[] | null {
  const raw = readRaw(FAVORITES_STORAGE_KEY);
  if (raw === null) return null;
  try {
    return normalizeIdList(JSON.parse(raw) as unknown);
  } catch {
    return [];
  }
}

/** Persist to localStorage, mirror to IndexedDB, notify every consumer. */
function persist(ids: readonly string[]): string[] {
  const clean = normalizeIdList(ids);
  writeRaw(FAVORITES_STORAGE_KEY, JSON.stringify(clean));
  void PrefsStorage.set(FAVORITES_STORAGE_KEY, clean).catch(() => {
    /* IndexedDB unavailable — localStorage already holds the value */
  });
  emit();
  return clean;
}

// ─────────────────────────────────────────────────────────────────────────────
//  Public read / write API (synchronous, localStorage-backed)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Current favourites, in the user's order.
 *
 * Reads the canonical key; before the first migration it falls back to the union
 * of every legacy key so previously-starred generators stay visible.
 */
export function readFavorites(): string[] {
  const canonical = readCanonical();
  if (canonical !== null) return canonical;
  const legacy: string[] = [];
  for (const key of LEGACY_KEYS) legacy.push(...readLegacyList(key));
  return normalizeIdList(legacy);
}

/** Replace the whole favourites list (used by drag-and-drop reordering). */
export function writeFavorites(ids: readonly string[]): string[] {
  return persist(ids);
}

/** Star / unstar one generator. New stars go to the front of the list. */
export function toggleFavoriteId(id: string): string[] {
  if (!id) return readFavorites();
  const current = readFavorites();
  const next = current.includes(id) ? current.filter((x) => x !== id) : [id, ...current];
  return persist(next);
}

/** Drop one id from favourites (no-op when it was not starred). */
export function removeFavoriteId(id: string): string[] {
  const current = readFavorites();
  if (!current.includes(id)) return current;
  return persist(current.filter((x) => x !== id));
}

/**
 * Move the favourite at `from` to `to` (drag-and-drop), clamping out-of-range
 * indices. Returns the new list; persistence is immediate.
 */
export function moveFavorite(from: number, to: number): string[] {
  const current = readFavorites();
  if (current.length < 2) return current;
  const a = Math.max(0, Math.min(current.length - 1, from));
  const b = Math.max(0, Math.min(current.length - 1, to));
  if (a === b) return current;
  const next = [...current];
  const [moved] = next.splice(a, 1);
  next.splice(b, 0, moved);
  return persist(next);
}

/**
 * Restore favourites from the IndexedDB mirror when localStorage has no
 * canonical key (fresh origin, cleared cache, or a different dev-server host).
 *
 * Deliberately a no-op once the canonical key exists — even as an empty array —
 * so a user who un-stars everything does not get their old list back.
 */
export async function hydrateFavoritesFromIdb(): Promise<void> {
  if (!hasWindow()) return;
  if (readCanonical() !== null) return;

  const mirrored = normalizeIdList(await PrefsStorage.get<unknown>(FAVORITES_STORAGE_KEY));
  if (mirrored.length > 0) {
    persist(mirrored);
    return;
  }

  // Second chance: a legacy key may itself have been mirrored.
  for (const key of LEGACY_KEYS) {
    const legacy = normalizeIdList(await PrefsStorage.get<unknown>(key));
    if (legacy.length > 0) {
      persist(legacy);
      return;
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//  One-time migration
// ─────────────────────────────────────────────────────────────────────────────

/** Resolve a raw (possibly legacy, possibly bare) id against the live catalog. */
function resolveId(raw: string, valid: ReadonlySet<string>): string | null {
  if (valid.has(raw)) return raw;
  if (!raw.includes(':')) {
    const asNative = `native:${raw}`;
    if (valid.has(asNative)) return asNative;
    const asPython = `python:${raw}`;
    if (valid.has(asPython)) return asPython;
  }
  const lower = raw.toLowerCase();
  for (const id of valid) {
    if (id.toLowerCase() === lower) return id;
  }
  return null;
}

export interface MigrateFavoritesResult {
  favorites: string[];
  /** `true` when this call actually wrote a new list. */
  changed: boolean;
  /** `true` when the one-time seed ran on this call. */
  seeded: boolean;
}

/**
 * Merge every available source into the canonical key, exactly once.
 *
 * Sources, in priority order: the canonical key → legacy localStorage keys →
 * the user's confirmed production favourites → any `NotesHolder` generator in
 * the live catalog. Everything is then resolved against `validIds` (the live
 * catalog) so a stale id can never resurrect a missing card, and duplicates are
 * removed while keeping the first occurrence's position.
 *
 * `validIds` must be the real catalog. The function refuses to seed against an
 * empty list — that would wrongly prune the whole list before the catalog (or
 * the asynchronous Python engine list) has loaded.
 */
export function migrateFavorites(
  validIds: readonly string[],
  options: { pythonCatalogReady?: boolean } = {}
): MigrateFavoritesResult {
  const valid = new Set(validIds);
  const canonical = readCanonical();

  // ── Catalog not loaded yet: never prune, never seed. ──────────────────────
  if (valid.size === 0) {
    return { favorites: canonical ?? readFavorites(), changed: false, seeded: false };
  }

  const seeded = readFlag(SEEDED_KEY);

  // ── Already migrated: only prune ids that left the catalog. ───────────────
  if (seeded && canonical !== null) {
    const pruned = canonical.filter((id) => valid.has(id));
    if (pruned.length !== canonical.length) {
      return { favorites: persist(pruned), changed: true, seeded: false };
    }
    // The house-box generator was added after the first seed: fold it in once
    // so it appears immediately in the favourites rail for existing profiles.
    if (!readFlag(HOUSE_BOX_SEEDED_KEY)) {
      writeFlag(HOUSE_BOX_SEEDED_KEY);
      if (valid.has('native:house-box') && !pruned.includes('native:house-box')) {
        return { favorites: persist(['native:house-box', ...pruned]), changed: true, seeded: false };
      }
    }
    // The Python engine may only become available on a later launch; fold its
    // `NotesHolder` in once, without ever re-adding a removed star.
    if (options.pythonCatalogReady && !readFlag(PY_SEEDED_KEY)) {
      writeFlag(PY_SEEDED_KEY);
      const extra = [...valid].filter((id) => NOTES_HOLDER_PATTERN.test(id) && !pruned.includes(id));
      if (extra.length > 0) {
        return { favorites: persist([...extra, ...pruned]), changed: true, seeded: false };
      }
    }
    return { favorites: canonical, changed: false, seeded: false };
  }

  // ── First migration: gather, resolve, dedupe. ─────────────────────────────
  const gathered: string[] = [];
  if (canonical) gathered.push(...canonical);
  for (const key of LEGACY_KEYS) gathered.push(...readLegacyList(key));
  for (const type of DEFAULT_FAVORITE_GENERATOR_TYPES) gathered.push(`native:${type}`);
  for (const id of valid) {
    if (NOTES_HOLDER_PATTERN.test(id)) gathered.push(id);
  }

  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of gathered) {
    const id = resolveId(raw, valid);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }

  writeFlag(SEEDED_KEY);
  if (options.pythonCatalogReady) writeFlag(PY_SEEDED_KEY);
  return { favorites: persist(out), changed: true, seeded: true };
}

/** Test/maintenance helper: clear the one-time seed markers (keeps the list). */
export function resetFavoritesMigrationMarkers(): void {
  if (!hasWindow()) return;
  try {
    window.localStorage.removeItem(SEEDED_KEY);
    window.localStorage.removeItem(PY_SEEDED_KEY);
  } catch {
    /* storage disabled */
  }
  emit();
}
