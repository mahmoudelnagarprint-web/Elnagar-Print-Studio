/**
 * Elnagar Print Laser Studio - Offline Storage System (IndexedDB)
 * 100% offline project persistence powered by the `idb` library.
 */

import { openDB, DBSchema, IDBPDatabase } from 'idb';

export type GeneratorType = 'box' | 'dividers' | 'letters' | 'sliding' | 'eye_hinge' | 'rounded' | 'cajonera' | 'trapezoidal' | 'hexagonal' | 'integrated_hinge' | 'flex_box' | 'shape2box' | 'quad-lantern' | 'collage-frame' | 'serving-tray' | 'desk-organizer';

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

interface ElnagarDB extends DBSchema {
  projects: {
    key: string;
    value: SavedProject;
    indexes: {
      'by-date': number;
      'by-type': string;
    };
  };
}

const DB_NAME = 'elnagar-print-studio-db';
const DB_VERSION = 1;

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
