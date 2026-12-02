// CLI harness for the favourites store — verifies migration/restore/reorder
// logic in Node with a stubbed localStorage (no browser, no screenshots).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ENTRY = `
export {
  FAVORITES_STORAGE_KEY,
  DEFAULT_FAVORITE_GENERATOR_TYPES,
  readFavorites,
  writeFavorites,
  toggleFavoriteId,
  removeFavoriteId,
  moveFavorite,
  migrateFavorites,
  hydrateFavoritesFromIdb,
  resetFavoritesMigrationMarkers,
} from './src/services/favorites-store';
`;

const res = await build({
  stdin: { contents: ENTRY, resolveDir: process.cwd(), sourcefile: 'fav.ts', loader: 'ts' },
  bundle: true, platform: 'node', format: 'esm', target: 'node20', write: false, logLevel: 'silent',
});
const tmp = path.join(os.tmpdir(), `fav-${process.pid}.mjs`);
fs.writeFileSync(tmp, res.outputFiles[0].text, 'utf8');
const mod = await import(pathToFileURL(tmp).href);

// ── localStorage / window stub ──────────────────────────────────────────────
const store = new Map();
const localStorageStub = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
  clear: () => store.clear(),
};
let events = 0;
globalThis.window = {
  localStorage: localStorageStub,
  dispatchEvent: () => { events++; return true; },
  addEventListener: () => {},
  removeEventListener: () => {},
};

const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass, detail });
  if (!pass) console.log(`FAIL  ${name} ${detail}`);
};

const KEY = mod.FAVORITES_STORAGE_KEY;
const reset = () => { store.clear(); events = 0; };
const write = (k, v) => store.set(k, JSON.stringify(v));

// Catalog the live sidebar would offer (native + one python engine generator).
const CATALOG = [
  'native:box', 'native:dividers', 'native:letters', 'native:rounded',
  'native:trapezoidal', 'native:sliding', 'native:eye_hinge', 'native:cajonera',
  'native:hexagonal', 'native:integrated_hinge', 'native:flex_box',
  'native:shape2box', 'native:quad-lantern', 'native:collage-frame',
  'native:serving-tray', 'native:desk-organizer',
  'python:NotesHolder', 'python:WallTray', 'python:Gear',
];

// ── 1. Fresh install seeds the confirmed production favourites ──────────────
reset();
let r = mod.migrateFavorites(CATALOG, { pythonCatalogReady: true });
check('fresh seed ran', r.seeded === true, JSON.stringify(r));
check(
  'fresh seed = expected ids',
  JSON.stringify(r.favorites) === JSON.stringify([
    'native:serving-tray', 'native:desk-organizer', 'native:quad-lantern',
    'native:shape2box', 'native:collage-frame', 'python:NotesHolder',
  ]),
  JSON.stringify(r.favorites)
);
check('canonical key written', store.has(KEY), KEY);
check('seeded list readable', mod.readFavorites().length === 6);
check('prefs event emitted', events > 0, String(events));

// ── 2. Re-running migration must NOT re-add anything the user removed ───────
mod.removeFavoriteId('native:quad-lantern');
const afterRemove = mod.readFavorites();
check('removal persisted', !afterRemove.includes('native:quad-lantern'), JSON.stringify(afterRemove));
r = mod.migrateFavorites(CATALOG, { pythonCatalogReady: true });
check('removal survives re-migration', !r.favorites.includes('native:quad-lantern'), JSON.stringify(r.favorites));
check('re-migration did not rewrite', r.changed === false);

// ── 3. Legacy key merge on a brand-new origin ───────────────────────────────
reset();
write('elnagar.catalog.favorites.v1', ['native:hexagonal', 'native:box']);
r = mod.migrateFavorites(CATALOG, { pythonCatalogReady: true });
check('legacy ids kept first', r.favorites[0] === 'native:hexagonal' && r.favorites[1] === 'native:box', JSON.stringify(r.favorites));
check('defaults still merged', r.favorites.includes('native:desk-organizer'));
check('no duplicates', new Set(r.favorites).size === r.favorites.length, JSON.stringify(r.favorites));

// ── 4. Legacy bare-type ids are resolved to catalog ids ────────────────────
reset();
write('elnagar_favorites', ['serving-tray', 'quad-lantern']);
r = mod.migrateFavorites(CATALOG, { pythonCatalogReady: true });
check('bare type resolved', r.favorites.includes('native:serving-tray'), JSON.stringify(r.favorites));
check('bare type deduped with default', r.favorites.filter((x) => x === 'native:serving-tray').length === 1);

// ── 5. Non-existent ids are pruned ─────────────────────────────────────────
reset();
write('elnagar.catalog.favorites.v1', ['native:does-not-exist', 'python:Gone']);
r = mod.migrateFavorites(CATALOG, { pythonCatalogReady: true });
check('stale ids pruned', !r.favorites.some((x) => x.includes('does-not-exist') || x === 'python:Gone'), JSON.stringify(r.favorites));

// ── 6. Never seeds against an empty catalog ────────────────────────────────
reset();
r = mod.migrateFavorites([], { pythonCatalogReady: false });
check('empty catalog does not seed', r.seeded === false && store.size === 0, JSON.stringify(r));

// ── 7. toggle prepends; second toggle removes ──────────────────────────────
reset();
write(KEY, ['python:WallTray']);
mod.toggleFavoriteId('native:box');
check('toggle prepends', JSON.stringify(mod.readFavorites()) === JSON.stringify(['native:box', 'python:WallTray']), JSON.stringify(mod.readFavorites()));
mod.toggleFavoriteId('native:box');
check('toggle removes', JSON.stringify(mod.readFavorites()) === JSON.stringify(['python:WallTray']));

// ── 8. Drag-and-drop reorder persists ──────────────────────────────────────
reset();
write(KEY, ['a', 'b', 'c', 'd']);
mod.moveFavorite(3, 0);
check('move to front', JSON.stringify(mod.readFavorites()) === JSON.stringify(['d', 'a', 'b', 'c']), JSON.stringify(mod.readFavorites()));
mod.moveFavorite(0, 3);
check('move to back', JSON.stringify(mod.readFavorites()) === JSON.stringify(['a', 'b', 'c', 'd']), JSON.stringify(mod.readFavorites()));
mod.moveFavorite(99, -5);
check('out-of-range clamped', JSON.stringify(mod.readFavorites()) === JSON.stringify(['d', 'a', 'b', 'c']), JSON.stringify(mod.readFavorites()));

// ── 9. hydrate must not resurrect a deliberately emptied list ──────────────
reset();
write(KEY, []);
await mod.hydrateFavoritesFromIdb();
check('empty canonical untouched', JSON.stringify(mod.readFavorites()) === JSON.stringify([]));

// ── 10. hydrate no-ops when canonical already exists ───────────────────────
reset();
write(KEY, ['native:box']);
await mod.hydrateFavoritesFromIdb();
check('canonical preserved', JSON.stringify(mod.readFavorites()) === JSON.stringify(['native:box']));

// ── 11. Python-only second pass (engine was offline on first launch) ────────
reset();
mod.resetFavoritesMigrationMarkers();
r = mod.migrateFavorites(CATALOG.filter((i) => !i.startsWith('python:')), { pythonCatalogReady: false });
check('first pass without engine', r.seeded === true && !r.favorites.includes('python:NotesHolder'), JSON.stringify(r.favorites));
r = mod.migrateFavorites(CATALOG, { pythonCatalogReady: true });
check('NotesHolder folded in later', r.favorites.includes('python:NotesHolder'), JSON.stringify(r.favorites));
check('earlier favourites kept', r.favorites.includes('native:desk-organizer'));

const failed = results.filter((x) => !x.pass);
console.log(`\n${results.length - failed.length}/${results.length} favourites-store checks passed`);
console.log('expected default types:', mod.DEFAULT_FAVORITE_GENERATOR_TYPES.join(', '));
console.log('canonical key:', mod.FAVORITES_STORAGE_KEY);
try { fs.unlinkSync(tmp); } catch {}
process.exit(failed.length === 0 ? 0 : 1);
