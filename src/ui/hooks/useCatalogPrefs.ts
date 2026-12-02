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

export function useCatalogPrefs(): CatalogPrefs {
  const [prefs, setPrefs] = useState<CatalogPrefs>(() => loadCatalogPrefs());
  useEffect(() => subscribeCatalogPrefs(() => setPrefs(loadCatalogPrefs())), []);
  return prefs;
}
