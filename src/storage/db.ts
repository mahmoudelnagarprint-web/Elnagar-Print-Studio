/**
 * Elnagar Print Laser Studio - Offline Storage System (IndexedDB)
 * 100% offline project persistence powered by the `idb` library.
 */

import { openDB, DBSchema, IDBPDatabase } from 'idb';

export type GeneratorType = 'box' | 'dividers' | 'letters' | 'sliding' | 'eye_hinge' | 'rounded' | 'cajonera' | 'trapezoidal' | 'hexagonal' | 'integrated_hinge' | 'flex_box' | 'shape2box' | 'quad-lantern' | 'collage-frame' | 'serving-tray' | 'desk-organizer' | 'gift-box' | 'ramadan-crescent' | 'kitchen-towel' | 'perpetual-calendar' | 'house-box';

export interface SavedProject {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  generatorType: GeneratorType;
  dimensions: {
    width: number;
    depth: number;
    height: number;
  };
  parameters: {
    thickness: number;
    kerf: number;
    fingerWidth: number;
    /** 0 / undefined = automatic count derived from the tab width. */
    fingerCount?: number;
    clearance: number;
    hasLid: boolean;
    /** 0 (closed) to 1 (lid pivoted 90° about its back hinge edge). */
    lidOpening?: number;
    rows?: number;
    cols?: number;
    letterText?: string;
    /** Python-engine generator name (when the project uses the engine pipeline) */
    engineGenerator?: string;
    /** Saved Python-engine parameter values */
    engineParams?: Record<string, string>;
  };
  notes?: string;
}

/**
 * One durable workshop preference (favourites order, custom names…). Stored in
 * IndexedDB as a mirror of the matching `localStorage` key so preferences
 * survive a localStorage wipe, a cache clear, or a dev-server host switch
 * (`localhost` vs `127.0.0.1` are different origins — and therefore different
 * localStorage stores — while pointing at the same IndexedDB-capable app).
 */
export interface StoredPref {
  /** The localStorage key this row mirrors (e.g. `elnagar_studio_favorites_v1`). */
  key: string;
  value: unknown;
  updatedAt: number;
}

interface ElnagarDB extends DBSchema {
  projects: {
    key: string;
    value: SavedProject;
    indexes: {
      'by-date': number;
      'by-type': string;
    };
  };
  prefs: {
    key: string;
    value: StoredPref;
  };
}

const DB_NAME = 'elnagar-print-studio-db';
/** v2 adds the `prefs` mirror store; v1 databases upgrade in place. */
const DB_VERSION = 2;

let dbPromise: Promise<IDBPDatabase<ElnagarDB>> | null = null;

function getDb(): Promise<IDBPDatabase<ElnagarDB>> {
  if (!dbPromise) {
    dbPromise = openDB<ElnagarDB>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('projects')) {
          const store = db.createObjectStore('projects', { keyPath: 'id' });
          store.createIndex('by-date', 'updatedAt');
          store.createIndex('by-type', 'generatorType');
        }
        if (!db.objectStoreNames.contains('prefs')) {
          db.createObjectStore('prefs', { keyPath: 'key' });
        }
      }
    });
  }
  return dbPromise;
}

export class ProjectStorage {
  /**
   * Saves or updates a project in IndexedDB.
   */
  public static async saveProject(project: SavedProject): Promise<void> {
    const db = await getDb();
    await db.put('projects', {
      ...project,
      updatedAt: Date.now()
    });
  }

  /**
   * Retrieves all saved projects ordered by latest updated.
   */
  public static async getAllProjects(): Promise<SavedProject[]> {
    const db = await getDb();
    const all = await db.getAllFromIndex('projects', 'by-date');
    return all.reverse(); // Newest first
  }

  /**
   * Retrieves a single project by ID.
   */
  public static async getProject(id: string): Promise<SavedProject | undefined> {
    const db = await getDb();
    return await db.get('projects', id);
  }

  /**
   * Deletes a project by ID.
   */
  public static async deleteProject(id: string): Promise<void> {
    const db = await getDb();
    await db.delete('projects', id);
  }

  /**
   * Clears all stored projects (factory reset).
   */
  public static async clearAll(): Promise<void> {
    const db = await getDb();
    await db.clear('projects');
  }
}

/**
 * Generic workshop-preference mirror on top of IndexedDB.
 *
 * Every method swallows storage errors: a browser with IndexedDB disabled (or a
 * private window) must still run the app — the `localStorage` copy simply stays
 * authoritative. Nothing here is ever destructive: only the exact key it is
 * given is written or removed.
 */
export class PrefsStorage {
  /** Read one mirrored preference, or `undefined` when absent / unavailable. */
  public static async get<T>(key: string): Promise<T | undefined> {
    try {
      const db = await getDb();
      const row = await db.get('prefs', key);
      return row ? (row.value as T) : undefined;
    } catch {
      return undefined;
    }
  }

  /** Write (or overwrite) one mirrored preference. */
  public static async set(key: string, value: unknown): Promise<void> {
    try {
      const db = await getDb();
      await db.put('prefs', { key, value, updatedAt: Date.now() });
    } catch {
      /* IndexedDB unavailable — the localStorage copy stays authoritative. */
    }
  }

  /** Delete one mirrored preference (never touches other keys). */
  public static async remove(key: string): Promise<void> {
    try {
      const db = await getDb();
      await db.delete('prefs', key);
    } catch {
      /* IndexedDB unavailable — nothing to do. */
    }
  }

  /** Every mirrored preference, newest write last. */
  public static async getAll(): Promise<StoredPref[]> {
    try {
      const db = await getDb();
      return await db.getAll('prefs');
    } catch {
      return [];
    }
  }
}
