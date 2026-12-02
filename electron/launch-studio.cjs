/**
 * Elnagar Print Laser Studio — silent launcher (browser mode).
 *
 * Runs completely hidden (started by `electron/launch-studio.vbs` through
 * wscript, with `windowsHide` on every child), so double-clicking the Desktop
 * shortcut never flashes a CMD/PowerShell window.
 *
 * Behaviour:
 *   1. If a studio is already answering on 5183 → just open it.
 *   2. Otherwise pick the first free port in 5183–5220 and start Vite with
 *      STUDIO_PORT so the URL we open is guaranteed to be ours (strictPort).
 *   3. Wait until that exact port accepts connections, then open the browser.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const HOST = '127.0.0.1';
const PORT_FIRST = 5183;
const PORT_LAST = 5220;
const HEALTH_PATH = '/api/engine/health';
const VITE_BIN = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const PORT_FILE = path.join(os.tmpdir(), 'elnagar-studio-port.txt');

function readSavedPort() {
  try {
    const value = Number(fs.readFileSync(PORT_FILE, 'utf8').trim());
    return Number.isInteger(value) && value >= PORT_FIRST && value <= PORT_LAST
      ? value
      : null;
  } catch (_) {
    return null;
  }
}

function savePort(port) {
  try {
    fs.writeFileSync(PORT_FILE, String(port));
  } catch (_) {
    /* non-fatal */
  }
}

/** Resolves true when `port` answers the engine health endpoint. */
function healthCheck(port) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: HOST, port, path: HEALTH_PATH, timeout: 4000 },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

/** Resolves true when nothing is listening on `port`. */
function portIsFree(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: HOST, port });
    let settled = false;
    const finish = (free) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(free);
    };
    socket.setTimeout(350);
    socket.once('connect', () => finish(false));
    socket.once('timeout', () => finish(true));
    socket.once('error', () => finish(true));
  });
}

function openBrowser(url) {
  try {
    // rundll32 hands the URL to the default browser through ShellExecute and
    // never spawns a console (unlike `cmd /c start` or `explorer.exe`).
    spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    }).unref();
  } catch (_) {
    /* the user can still paste the URL */
  }
}

function startVite(port) {
  if (!fs.existsSync(VITE_BIN)) {
    // Dependencies were never installed — fail silently but visibly enough.
    openBrowser(`http://${HOST}:${port}`);
    return null;
  }
  const child = spawn(process.execPath, [VITE_BIN], {
    cwd: ROOT,
    env: { ...process.env, STUDIO_PORT: String(port) },
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
  });
  child.unref();
  return child;
}

async function waitForPort(port, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const free = await portIsFree(port);
    if (!free) return true;
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

/**
 * True when this port is our studio. A busy Vite can take a moment to answer
 * while it compiles, so retry once before declaring the port foreign.
 */
async function isStudio(port) {
  if (await healthCheck(port)) return true;
  await new Promise((r) => setTimeout(r, 800));
  return healthCheck(port);
}

async function main() {
  // Fast path: the port we used last time is still serving the studio.
  const saved = readSavedPort();
  if (saved && (await isStudio(saved))) {
    openBrowser(`http://${HOST}:${saved}`);
    return;
  }

  // Otherwise find our studio in the reserved range, or the first free port.
  let firstFree = null;
  for (let p = PORT_FIRST; p <= PORT_LAST; p++) {
    if (await portIsFree(p)) {
      if (firstFree === null) firstFree = p;
      continue;
    }
    // Occupied: reuse it only if it is actually a studio (never a stranger).
    if (await isStudio(p)) {
      savePort(p);
      openBrowser(`http://${HOST}:${p}`);
      return;
    }
  }
  if (firstFree === null) return; // every port is busy: do nothing rather than open a stranger

  const port = firstFree;
  savePort(port);
  startVite(port);
  if (!(await waitForPort(port))) return;
  openBrowser(`http://${HOST}:${port}`);
}

main().catch(() => {
  /* silent launcher: never surface a console error dialog */
});
