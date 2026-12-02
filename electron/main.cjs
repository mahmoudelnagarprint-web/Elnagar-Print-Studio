/**
 * Elnagar Print Laser Studio - Electron Main Process
 *
 * Creates the application window, registers IPC handlers for the Boxy bridge,
 * and manages a hard, fast lifecycle: closing the window tears down the Python
 * worker tree and exits immediately — no zombie node/python processes, no port
 * lockups on the next launch.
 */

const { app, BrowserWindow, ipcMain, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const boxyBridge = require('./boxy-bridge.cjs');

// ─── Configuration ───────────────────────────────────────────────────────────

const IS_DEV = process.env.ELECTRON_DEV === 'true';
// 127.0.0.1 (not `localhost`) and an explicit port: on this machine 5173
// belongs to another project on ::1, so `localhost` could load the wrong app.
const DEV_SERVER_URL =
  process.env.STUDIO_SERVER_URL ||
  `http://127.0.0.1:${process.env.STUDIO_PORT || 5173}`;
const PROD_INDEX = path.join(__dirname, '..', 'dist', 'index.html');
const ICON_PATH = path.join(__dirname, 'elnagar-studio.ico');

let mainWindow = null;
let shuttingDown = false;

// One studio per machine: a second launch focuses the existing window instead
// of racing for the same worker/ports.
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
}

/** Kill the worker tree, destroy windows and exit — synchronously and fast. */
function shutdownAndExit(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    boxyBridge.shutdown?.();
  } catch (_) {
    /* ignore */
  }
  try {
    for (const win of BrowserWindow.getAllWindows()) win.destroy();
  } catch (_) {
    /* ignore */
  }
  app.exit(code);
}

// ─── Window Creation ─────────────────────────────────────────────────────────

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: 'Elnagar Print Laser Studio — استوديو النجار برنت لليزر',
    backgroundColor: '#090d13',
    show: false, // Show after content loads to prevent flash
    autoHideMenuBar: true,
    ...(fs.existsSync(ICON_PATH)
      ? { icon: nativeImage.createFromPath(ICON_PATH) }
      : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false, // Needed for child_process in preload
    },
  });

  // Load the appropriate URL
  if (IS_DEV) {
    mainWindow.loadURL(DEV_SERVER_URL);
    // Open DevTools in development
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    mainWindow.loadFile(PROD_INDEX);
  }

  // Show window when ready
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    mainWindow.focus();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ─── IPC Handlers (Boxy Bridge) ─────────────────────────────────────────────

function registerIpcHandlers() {
  // List all generators grouped by category (always resolves to an array —
  // the renderer does cats.reduce(...) and expects BoxyCategory[])
  ipcMain.handle('boxy:list-generators', async () => {
    try {
      return boxyBridge.listGenerators();
    } catch (err) {
      return [];
    }
  });

  // Get parameters for a specific generator
  ipcMain.handle('boxy:get-params', async (_event, generatorName) => {
    try {
      return boxyBridge.getGeneratorParams(generatorName);
    } catch (err) {
      return { error: err.message, params: [] };
    }
  });

  // Generate SVG/DXF output
  ipcMain.handle('boxy:generate', async (_event, generatorName, params, format) => {
    try {
      return boxyBridge.generateOutput(generatorName, params, format || 'svg');
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // Health check
  ipcMain.handle('boxy:health-check', async () => {
    try {
      return boxyBridge.healthCheck();
    } catch (err) {
      return { error: err.message };
    }
  });

  // Assembled preview thumbnail (Boxes.py static/samples) as a data URL so it
  // also works for file:// pages in production Electron.
  ipcMain.handle('boxy:sample', async (_event, generatorName, thumb) => {
    try {
      return boxyBridge.getSampleDataUrl(generatorName, thumb !== false);
    } catch (err) {
      return null;
    }
  });
}

// ─── App Lifecycle ───────────────────────────────────────────────────────────

app.whenReady().then(() => {
  registerIpcHandlers();
  createMainWindow();

  app.on('activate', () => {
    // macOS dock click re-creates window
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

// Closing the last window terminates the app immediately. The Python worker is
// killed as a tree, so Task Manager is clean before the window disappears.
app.on('window-all-closed', () => {
  shutdownAndExit(0);
});

// Stop the persistent Python worker cleanly on any quit path.
app.on('before-quit', () => {
  try {
    boxyBridge.shutdown?.();
  } catch (_) {
    /* ignore */
  }
});

process.on('exit', () => {
  try {
    boxyBridge.shutdown?.();
  } catch (_) {
    /* ignore */
  }
});
