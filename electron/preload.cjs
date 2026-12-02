/**
 * Elnagar Print Laser Studio - Electron Preload Script
 *
 * Exposes the Boxy bridge API to the renderer process via contextBridge.
 * This is the ONLY authorized channel between the React frontend and Node.js.
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('boxyBridge', {
  /**
   * List all available generators grouped by category.
   * @returns {Promise<Array<{ category: string, generators: { name: string, description: string }[] }>>}
   */
  listGenerators: () => ipcRenderer.invoke('boxy:list-generators'),

  /**
   * Get parameter definitions for a specific generator.
   * @param {string} name - Generator name (e.g., "ABox", "FlexBox")
   * @returns {Promise<{ name: string, description: string, params: Array }>}
   */
  getGeneratorParams: (name) => ipcRenderer.invoke('boxy:get-params', name),

  /**
   * Generate SVG output for a generator with given parameters.
   * @param {string} name - Generator name
   * @param {Object} params - Key-value parameter pairs
   * @param {string} [format='svg'] - Output format
   * @returns {Promise<{ success: boolean, svg?: string, error?: string }>}
   */
  generateSvg: (name, params, format) =>
    ipcRenderer.invoke('boxy:generate', name, params, format),

  /**
   * Health check for the Boxy CLI installation.
   * @returns {Promise<Object>}
   */
  healthCheck: () => ipcRenderer.invoke('boxy:health-check'),

  /**
   * Assembled preview thumbnail for a generator as a data URL, or null when
   * Boxes.py has no sample image for it.
   * @param {string} name - Generator name
   * @param {boolean} [thumb=true] - Prefer the small thumbnail
   * @returns {Promise<string | null>}
   */
  getSample: (name, thumb = true) => ipcRenderer.invoke('boxy:sample', name, thumb),
});

// Also expose Electron platform info
contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,
  platform: process.platform,
  arch: process.arch,
});
