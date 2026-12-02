/**
 * Workshop catalog preferences — custom generator names, favourites,
 * enable/disable state and drag-and-drop ordering.
 *
 * Stored in localStorage so they survive reloads without touching the Python
 * engine or the project database. One source of truth for the working sidebar
 * (UnifiedCatalog), the search and the full-page Catalog Manager: every write
 * dispatches a `elnagar:catalog-prefs` window event so every mounted consumer
 * re-reads the same storage instantly.
 *
 * "Hidden" generators are operators' removals: they disappear from the catalog
 * (and from favourites) but stay on disk and can be restored at any time.
 * "Disabled" generators are switched off (مغلق): hidden from the working
 * sidebar but fully visible and re-enableable inside the Catalog Manager page.
 */

import {
  FAVORITES_EVENT,
  readFavorites as readStoredFavorites,
  toggleFavoriteId,
  removeFavoriteId,
  writeFavorites as writeStoredFavorites,
} from './favorites-store';

const NAMES_KEY = 'elnagar.catalog.names.v1';
const HIDDEN_KEY = 'elnagar_hidden_generators';
const DISABLED_KEY = 'elnagar.catalog.disabled.v1';
/** Custom drag-and-drop generator order (catalog entry ids). */
const ORDER_KEY = 'elnagar_catalog_order';

/**
 * Fired on EVERY prefs write so all consumers stay in live sync. The favourites
 * store owns the canonical value and dispatches the very same event, so a star
 * clicked anywhere repaints every consumer identically.
 */
export const CATALOG_PREFS_EVENT = FAVORITES_EVENT;

export interface CatalogPrefs {
  /** Catalog entry id (`native:<type>` | `python:<Name>`) → workshop name */
  names: Record<string, string>;
  /** Starred catalog entry ids, newest first */
  favorites: string[];
  /** Removed (hidden) catalog entry ids, most recently removed first */
  hidden: string[];
  /** Switched-off catalog entry ids (hidden from the sidebar, not deleted) */
  disabled: string[];
  /** Custom display order (catalog entry ids, dragged sequence) */
  order: string[];
}

function emitPrefsChanged(): void {
  try {
    window.dispatchEvent(new Event(CATALOG_PREFS_EVENT));
  } catch {
    /* non-browser environment — nothing to sync */
  }
}

/** Subscribe to every prefs write. Returns an unsubscribe function. */
export function subscribeCatalogPrefs(cb: () => void): () => void {
  try {
    window.addEventListener(CATALOG_PREFS_EVENT, cb);
    return () => window.removeEventListener(CATALOG_PREFS_EVENT, cb);
  } catch {
    return () => {};
  }
}

function readNames(): Record<string, string> {
  try {
    const raw = localStorage.getItem(NAMES_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string' && value.trim()) out[key] = value.trim();
    }
    return out;
  } catch {
    return {};
  }
}

function readIdList(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((id): id is string => typeof id === 'string'))];
  } catch {
    return [];
  }
}

/**
 * Current favourites, in the user's order. Delegates to `favorites-store`, which
 * owns the version-safe `elnagar_studio_favorites_v1` key, the IndexedDB mirror
 * and the legacy migration.
 */
function readFavorites(): string[] {
  return readStoredFavorites();
}

function readHidden(): string[] {
  return readIdList(HIDDEN_KEY);
}

function readDisabled(): string[] {
  return readIdList(DISABLED_KEY);
}

function readOrder(): string[] {
  return readIdList(ORDER_KEY);
}

function writeIdList(key: string, ids: string[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(ids));
  } catch {
    /* storage disabled — keep the in-memory result */
  }
}

function snapshot(
  overrides: Partial<Pick<CatalogPrefs, 'names' | 'favorites' | 'hidden' | 'disabled' | 'order'>> = {}
): CatalogPrefs {
  return {
    names: overrides.names ?? readNames(),
    favorites: overrides.favorites ?? readFavorites(),
    hidden: overrides.hidden ?? readHidden(),
    disabled: overrides.disabled ?? readDisabled(),
    order: overrides.order ?? readOrder(),
  };
}

export function loadCatalogPrefs(): CatalogPrefs {
  return snapshot();
}

export function saveCatalogName(id: string, name: string | null): CatalogPrefs {
  const names = readNames();
  const clean = (name ?? '').trim();
  if (clean) names[id] = clean;
  else delete names[id];
  try {
    localStorage.setItem(NAMES_KEY, JSON.stringify(names));
  } catch {
    /* storage disabled — keep the in-memory result */
  }
  emitPrefsChanged();
  return snapshot({ names });
}

export function toggleCatalogFavorite(id: string): CatalogPrefs {
  const favorites = toggleFavoriteId(id);
  return snapshot({ favorites });
}

/**
 * Remove a generator from the visible catalog. Nothing on disk is touched —
 * the id is parked in localStorage and any favourite star is cleared with it.
 */
export function hideCatalogEntry(id: string): CatalogPrefs {
  const hidden = readHidden();
  if (!hidden.includes(id)) hidden.unshift(id);
  const favorites = removeFavoriteId(id);
  writeIdList(HIDDEN_KEY, hidden);
  emitPrefsChanged();
  return snapshot({ hidden, favorites });
}

/** Bring one removed generator back into the catalog. */
export function restoreCatalogEntry(id: string): CatalogPrefs {
  const hidden = readHidden().filter((h) => h !== id);
  writeIdList(HIDDEN_KEY, hidden);
  emitPrefsChanged();
  return snapshot({ hidden });
}

/** Bring every removed generator back into the catalog. */
export function restoreAllCatalogEntries(): CatalogPrefs {
  try {
    localStorage.removeItem(HIDDEN_KEY);
  } catch {
    /* storage disabled — keep the in-memory result */
  }
  emitPrefsChanged();
  return snapshot({ hidden: [] });
}

// ─── Enable / Disable (working-sidebar visibility switch) ────────────────────

/** Switch one generator on/off. Disabled = hidden from the sidebar only. */
export function setCatalogEntryEnabled(id: string, enabled: boolean): CatalogPrefs {
  const disabled = readDisabled();
  const next = enabled ? disabled.filter((d) => d !== id) : disabled.includes(id) ? disabled : [...disabled, id];
  writeIdList(DISABLED_KEY, next);
  emitPrefsChanged();
  return snapshot({ disabled: next });
}

/** Bulk: switch every non-removed generator back on. */
export function enableAllCatalogEntries(): CatalogPrefs {
  writeIdList(DISABLED_KEY, []);
  emitPrefsChanged();
  return snapshot({ disabled: [] });
}

/**
 * Bulk: switch everything off except the favourites (and except removed
 * entries, which are already gone). Pass the ids of all non-removed entries.
 */
export function disableNonFavoriteCatalogEntries(visibleIds: readonly string[]): CatalogPrefs {
  const favorites = new Set(readFavorites());
  const next = visibleIds.filter((id) => !favorites.has(id));
  writeIdList(DISABLED_KEY, next);
  emitPrefsChanged();
  return snapshot({ disabled: next });
}

// ─── Custom drag-and-drop order ─────────────────────────────────────────────

export function saveCatalogOrder(order: readonly string[]): CatalogPrefs {
  const clean = [...new Set(order)];
  writeIdList(ORDER_KEY, clean);
  emitPrefsChanged();
  return snapshot({ order: clean });
}

/** Clear the custom order → every consumer falls back to the default order. */
export function resetCatalogOrder(): CatalogPrefs {
  try {
    localStorage.removeItem(ORDER_KEY);
  } catch {
    /* storage disabled — keep the in-memory result */
  }
  emitPrefsChanged();
  return snapshot({ order: [] });
}

/**
 * Stable-sort items by the custom order array. Items missing from the array
 * keep their default relative order AFTER the ordered ones, so freshly added
 * generators never scramble the user's arrangement. An empty order array is a
 * no-op (pure default order).
 */
export function sortItemsByOrder<T extends { id: string }>(items: readonly T[], order: readonly string[]): T[] {
  if (order.length === 0) return [...items];
  const index = new Map(order.map((id, i) => [id, i]));
  return [...items]
    .map((item, i) => ({ item, key: index.get(item.id) ?? Number.MAX_SAFE_INTEGER, fallback: i }))
    .sort((a, b) => (a.key !== b.key ? a.key - b.key : a.fallback - b.fallback))
    .map((e) => e.item);
}

/**
 * Initialize a full order array from the current default display sequence the
 * first time the user drags a card — so the first drag reorders within the
 * complete list instead of yanking the dragged card to the top.
 */
export function ensureCatalogOrderInitialized(order: readonly string[], defaultIds: readonly string[]): string[] {
  if (order.length > 0) return [...order];
  return [...defaultIds];
}
