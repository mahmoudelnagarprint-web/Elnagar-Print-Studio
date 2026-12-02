/**
 * Elnagar Print Laser Studio - Engine Client (React-side)
 *
 * Two transports, one API:
 *   • Electron  → window.boxyBridge (IPC via preload → electron/boxy-bridge.cjs)
 *   • Browser   → HTTP /api/engine/* (Vite middleware → the same bridge module)
 *
 * Both transports reach the identical Node bridge, so the 198 generators and
 * their parameter schemas behave the same in desktop and browser mode.
 */

import type {
  EngineCategory,
  EngineGeneratorDetail,
  EngineGenerateResult,
  EngineHealthCheck,
} from './engine-types';

// ─── Environment Detection ──────────────────────────────────────────────────

/** Returns true when running inside Electron (preload API is available). */
export function isElectronRuntime(): boolean {
  return !!(window.electronAPI?.isElectron);
}

/**
 * Returns true when some engine transport is reachable.
 *
 * Electron always has the IPC bridge. A browser served over http(s) has the
 * Vite `/api/engine/*` middleware. A `file://` page without Electron has none.
 */
export function isEngineAvailable(): boolean {
  if (window.boxyBridge) return true;
  const protocol = typeof window !== 'undefined' ? window.location.protocol : '';
  return protocol === 'http:' || protocol === 'https:';
}

// ─── HTTP Transport ─────────────────────────────────────────────────────────

const API_BASE = '/api/engine';

async function httpJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
  const text = await res.text();
  let payload: unknown = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  if (!res.ok) {
    const message =
      (payload && typeof payload === 'object' && 'error' in payload
        ? String((payload as { error: unknown }).error)
        : null) || `Engine request failed (HTTP ${res.status})`;
    throw new Error(message);
  }
  return payload as T;
}

// ─── Client API ─────────────────────────────────────────────────────────────

/**
 * List all available Python-engine generators grouped by category.
 */
export async function listEngineGenerators(): Promise<EngineCategory[]> {
  if (window.boxyBridge) {
    const cats = await window.boxyBridge.listGenerators();
    return Array.isArray(cats) ? cats : [];
  }
  const cats = await httpJson<EngineCategory[]>('/list');
  return Array.isArray(cats) ? cats : [];
}

/**
 * Get the parameters for a specific engine generator.
 */
export async function getEngineGeneratorParams(
  name: string
): Promise<EngineGeneratorDetail> {
  if (window.boxyBridge) {
    return window.boxyBridge.getGeneratorParams(name);
  }
  return httpJson<EngineGeneratorDetail>(`/schema?name=${encodeURIComponent(name)}`);
}

/**
 * Generate SVG/DXF/PDF output for an engine generator with given parameters.
 */
export async function generateEngineSvg(
  name: string,
  params: Record<string, string | number>,
  format = 'svg'
): Promise<EngineGenerateResult> {
  if (window.boxyBridge) {
    return window.boxyBridge.generateSvg(name, params, format);
  }
  try {
    return await httpJson<EngineGenerateResult>('/generate', {
      method: 'POST',
      body: JSON.stringify({ name, params, format }),
    });
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Assembled-preview image for a Python generator (Boxes.py static/samples).
 *
 * Electron returns a data URL (works from file://), the browser build returns
 * the `/api/engine/sample/:name` URL. `null` means the engine has no sample
 * for this generator, so the UI simply hides the preview card.
 */
export async function getEngineSample(
  name: string,
  thumb = false
): Promise<string | null> {
  if (window.boxyBridge?.getSample) {
    try {
      return await window.boxyBridge.getSample(name, thumb);
    } catch {
      return null;
    }
  }
  const protocol = typeof window !== 'undefined' ? window.location.protocol : '';
  if (protocol !== 'http:' && protocol !== 'https:') return null;
  return `${API_BASE}/sample/${encodeURIComponent(name)}${thumb ? '' : '?thumb=0'}`;
}

/**
 * Check the health of the Python engine installation.
 * Uses ONLY fs.existsSync checks — no CLI calls, instant response.
 */
export async function engineHealthCheck(): Promise<EngineHealthCheck> {
  if (window.boxyBridge) {
    return window.boxyBridge.healthCheck();
  }
  try {
    return await httpJson<EngineHealthCheck>('/health');
  } catch (err) {
    return {
      boxyRoot: false,
      boxyExe: false,
      generatorsDir: false,
      ghostscript: false,
      boxyVersion: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
