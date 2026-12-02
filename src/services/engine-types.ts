/**
 * Elnagar Print Laser Studio - Engine Bridge Type Definitions
 *
 * Type-safe interfaces for the Electron IPC bridge to the Python
 * laser-generation engine (Boxes.py). The IPC channel itself keeps its
 * internal `boxyBridge` name (see electron/preload.cjs); all UI-facing
 * types are engine-neutral.
 */

/** A single generator entry from the Python engine catalog */
export interface EngineGenerator {
  name: string;
  description: string;
}

/** A category of generators (e.g., "Boxes", "Boxes with flex") */
export interface EngineCategory {
  category: string;
  generators: EngineGenerator[];
}

/** A parsed parameter definition for an engine generator */
export interface EngineParam {
  name: string;
  type: 'number' | 'string' | 'boolean' | 'choice';
  default: string | null;
  choices: string[] | null;
  help: string;
  group: string;
  isPrimary: boolean;
}

/** Full metadata for a specific generator (name + description + params) */
export interface EngineGeneratorDetail {
  name: string;
  description: string;
  params: EngineParam[];
  error?: string;
}

/** Result from an SVG/DXF generation call */
export interface EngineGenerateResult {
  success: boolean;
  svg?: string;
  format?: string;
  error?: string;
}

/** Health check result (field names mirror the IPC payload) */
export interface EngineHealthCheck {
  boxyRoot: boolean;
  boxyExe: boolean;
  generatorsDir: boolean;
  ghostscript: boolean;
  boxyVersion: string | null;
  error?: string;
}

/** The engine bridge API exposed by Electron's preload script */
export interface EngineBridgeAPI {
  listGenerators: () => Promise<EngineCategory[]>;
  getGeneratorParams: (name: string) => Promise<EngineGeneratorDetail>;
  generateSvg: (
    name: string,
    params: Record<string, string | number>,
    format?: string
  ) => Promise<EngineGenerateResult>;
  healthCheck: () => Promise<EngineHealthCheck>;
  /** Assembled preview thumbnail as a data URL (null when unavailable). */
  getSample?: (name: string, thumb?: boolean) => Promise<string | null>;
}

/** Electron platform info exposed by preload */
export interface ElectronAPI {
  isElectron: boolean;
  platform: string;
  arch: string;
}

/** Augment the global Window to include our bridge APIs */
declare global {
  interface Window {
    /** Internal IPC channel name — kept for compatibility with preload.cjs */
    boxyBridge?: EngineBridgeAPI;
    electronAPI?: ElectronAPI;
  }
}