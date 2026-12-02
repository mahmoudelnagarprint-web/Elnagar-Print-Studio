/**
 * Live catalog-preferences state shared by the Catalog Manager page and the
 * working sidebar. Reads localStorage once and re-reads on every
 * catalog-prefs write (names, favourites, enable/disable, order), so both
 * surfaces always show the exact same workshop configuration.
 */

import { useEffect, useState } from 'react';
import {
  loadCatalogPrefs,
  subscribeCatalogPrefs,
  type CatalogPrefs,
} from '../../services/catalog-prefs';
import { hydrateFavoritesFromIdb } from '../../services/favorites-store';

export function useCatalogPrefs(): CatalogPrefs {
  const [prefs, setPrefs] = useState<CatalogPrefs>(() => loadCatalogPrefs());
  useEffect(() => {
    const unsubscribe = subscribeCatalogPrefs(() => setPrefs(loadCatalogPrefs()));
    // Self-healing: when this origin's localStorage has no favourites at all
    // (cache clear, `localhost` → `127.0.0.1`, Electron file:// origin), pull
    // the mirrored list back out of IndexedDB. Emits a prefs event on success,
    // so the state above refreshes through the normal subscription.
    void hydrateFavoritesFromIdb();
    return unsubscribe;
  }, []);
  return prefs;
}
