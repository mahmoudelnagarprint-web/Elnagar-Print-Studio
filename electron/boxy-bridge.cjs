/**
 * Elnagar Print Laser Studio - Phase 5
 * Boxy Native Bridge (Node.js / Electron Main Process)
 *
 * Provides native access to the Boxes.py engine.
 *
 * Performance model:
 *   • A single persistent Python worker (`electron/boxy-worker.py`) imports
 *     `boxes` once and then serves `generate` / `schema` requests over
 *     stdin/stdout JSON lines. Cold Python start-up is paid once per session.
 *   • If the worker cannot start, crashes or times out, every call transparently
 *     falls back to the original `boxes.exe` CLI path (slower but identical).
 *   • Successful SVG/LBRN2 payloads are memoised in a bounded LRU cache keyed by
 *     generator + normalised parameters + format.
 *
 * NO web server — pure IPC via Electron contextBridge (or the Vite HTTP bridge).
 */

const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const readline = require('readline');

// ─── Configuration ───────────────────────────────────────────────────────────

// Boxy installation path — can be overridden via BOXY_PATH env variable
const BOXY_ROOT = process.env.BOXY_PATH || 'G:\\ai\\Boxy';
const BOXY_EXE = path.join(BOXY_ROOT, '.venv', 'Scripts', 'boxes.exe');
const BOXY_PYTHON = path.join(BOXY_ROOT, '.venv', 'Scripts', 'python.exe');
const BOXY_BAT = path.join(BOXY_ROOT, 'boxes-cli.bat');
const GENERATORS_DIR = path.join(BOXY_ROOT, 'boxes', 'generators');
const WORKER_SCRIPT = path.join(__dirname, 'boxy-worker.py');
const SAMPLES_DIR = path.join(BOXY_ROOT, 'static', 'samples');

// Ghostscript path for DXF/PDF export support
const GS_BIN = 'C:\\Program Files\\gs\\gs10.08.0\\bin';

// Worker lifecycle tuning
const WORKER_REQUEST_TIMEOUT_MS = 180000;
const WORKER_SCHEMA_TIMEOUT_MS = 60000;
const WORKER_COOLDOWN_MS = 15000;

// Cache for parsed generator metadata (avoids re-running CLI)
const generatorCache = new Map();
let generatorListCache = null;

// ─── ANSI / encoding helpers ─────────────────────────────────────────────────

// Strip ANSI escape sequences (boxes.exe --list emits underlined category
// headers like \x1b[4mBoxes\x1b[0m which would otherwise leak into the UI).
function stripAnsi(s) {
  return String(s).replace(/\x1b\[[0-9;]*m/g, '');
}

// Disk cache: `boxes.exe --list` takes ~4 minutes on a cold start, so the
// parsed list is persisted and reloaded instantly on subsequent launches.
const LIST_CACHE_FILE = path.join(os.tmpdir(), 'elnagar-boxy-generators-cache.json');

function getGeneratorsDirMtime() {
  try {
    return fs.statSync(GENERATORS_DIR).mtimeMs;
  } catch (_) {
    return 0;
  }
}

function loadListDiskCache() {
  try {
    if (!fs.existsSync(LIST_CACHE_FILE)) return null;
    const cached = JSON.parse(fs.readFileSync(LIST_CACHE_FILE, 'utf-8'));
    if (
      cached &&
      cached.dirMtime === getGeneratorsDirMtime() &&
      Array.isArray(cached.categories) &&
      cached.categories.length > 0
    ) {
      // Sanitize legacy caches that stored raw ANSI-decorated category names
      return cached.categories.map((c) => ({
        category: stripAnsi(c.category),
        generators: (c.generators || []).map((g) => ({
          name: stripAnsi(g.name),
          description: stripAnsi(g.description || ''),
        })),
      }));
    }
  } catch (_) {
    /* corrupted cache — ignore and rebuild */
  }
  return null;
}

function saveListDiskCache(categories) {
  try {
    fs.writeFileSync(
      LIST_CACHE_FILE,
      JSON.stringify({ dirMtime: getGeneratorsDirMtime(), categories })
    );
  } catch (_) {
    /* cache write is best-effort */
  }
}

/**
 * Instant fallback: scan the generators directory when the CLI is
 * unavailable or too slow. Always leaves the library non-empty.
 */
function scanGeneratorsDir() {
  try {
    const files = fs
      .readdirSync(GENERATORS_DIR)
      .filter((f) => f.endsWith('.py') && !f.startsWith('_'));
    return [
      {
        category: 'All Generators',
        generators: files.map((f) => ({
          name: f.replace(/\.py$/, ''),
          description: '',
        })),
      },
    ];
  } catch (_) {
    return [];
  }
}

// ─── Persistent Python worker ────────────────────────────────────────────────

/** @type {null | {proc: import('child_process').ChildProcess, rl: any, pending: Map<number, any>, seq: number, stderr: string}} */
let worker = null;
let workerCooldownUntil = 0;

function workerEnv() {
  return {
    ...process.env,
    PATH: `${GS_BIN};${process.env.PATH}`,
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
    BOXY_PATH: BOXY_ROOT,
  };
}

function startWorker() {
  if (worker) return worker;
  if (Date.now() < workerCooldownUntil) return null;
  if (!fs.existsSync(BOXY_PYTHON) || !fs.existsSync(WORKER_SCRIPT)) return null;

  let proc;
  try {
    proc = spawn(BOXY_PYTHON, [WORKER_SCRIPT], {
      cwd: BOXY_ROOT,
      env: workerEnv(),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (_) {
    return null;
  }

  const state = { proc, rl: null, pending: new Map(), seq: 0, stderr: '', closed: false };
  worker = state;

  state.rl = readline.createInterface({ input: proc.stdout });
  state.rl.on('line', (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch (_) {
      return; // generators occasionally print non-protocol noise
    }
    const entry = state.pending.get(msg.id);
    if (!entry) return;
    state.pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.ok) {
      entry.resolve(msg);
    } else {
      const err = new Error(msg.error || 'Worker generation failed');
      err.workerError = true;
      err.trace = msg.trace;
      entry.reject(err);
    }
  });

  const fail = (err) => {
    if (state.closed) return;
    state.closed = true;
    for (const entry of state.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    state.pending.clear();
    if (worker === state) worker = null;
    workerCooldownUntil = Date.now() + WORKER_COOLDOWN_MS;
  };

  proc.on('error', fail);
  proc.on('exit', (code) => fail(new Error(`Boxy worker exited (${code})`)));
  proc.stderr.on('data', (chunk) => {
    state.stderr = (state.stderr + chunk.toString()).slice(-4000);
  });

  return state;
}

function requestWorker(payload, timeoutMs) {
  let state;
  try {
    state = startWorker();
  } catch (_) {
    state = null;
  }
  if (!state) return Promise.reject(new Error('Boxy worker unavailable'));

  const id = ++state.seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      state.pending.delete(id);
      const err = new Error('Boxy worker request timed out');
      err.workerTimeout = true;
      reject(err);
    }, timeoutMs);
    state.pending.set(id, { resolve, reject, timer });
    try {
      state.proc.stdin.write(`${JSON.stringify({ id, ...payload })}\n`);
    } catch (err) {
      clearTimeout(timer);
      state.pending.delete(id);
      reject(err);
    }
  });
}

/** Called after an infrastructure failure: kill the process and cool down. */
function resetWorker() {
  const state = worker;
  worker = null;
  workerCooldownUntil = Date.now() + WORKER_COOLDOWN_MS;
  if (!state) return;
  state.closed = true;
  for (const entry of state.pending.values()) {
    clearTimeout(entry.timer);
    entry.reject(new Error('Boxy worker reset'));
  }
  state.pending.clear();
  try {
    state.rl?.close();
  } catch (_) {
    /* ignore */
  }
  try {
    state.proc.kill();
  } catch (_) {
    /* ignore */
  }
}

/** Kill a process and every child it spawned (Windows taskkill /T /F). */
function killProcessTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 3000,
      });
    } catch (_) {
      /* already gone */
    }
    return;
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch (_) {
    /* already gone */
  }
}

function shutdownWorker() {
  const state = worker;
  worker = null;
  if (!state) return;
  state.closed = true;
  for (const entry of state.pending.values()) {
    clearTimeout(entry.timer);
    entry.reject(new Error('Boxy worker shut down'));
  }
  state.pending.clear();
  try {
    state.rl?.close();
  } catch (_) {
    /* ignore */
  }
  try {
    state.proc.stdin.end();
  } catch (_) {
    /* ignore */
  }
  try {
    const pid = state.proc.pid;
    // Give the worker a moment to honour the stdin EOF (its own watchdog),
    // then make absolutely sure nothing survives in Task Manager.
    if (pid) {
      try {
        state.proc.kill();
      } catch (_) {
        /* ignore */
      }
      killProcessTree(pid);
    }
  } catch (_) {
    /* ignore */
  }
}

/**
 * Generate through the worker.
 * @returns {Promise<null | {success: boolean, svg?: string, format?: string, error?: string}>}
 *          `null` means "infrastructure unavailable, use the CLI fallback".
 */
async function workerGenerate(name, params, format) {
  try {
    const msg = await requestWorker(
      { cmd: 'generate', name, params, format },
      WORKER_REQUEST_TIMEOUT_MS
    );
    if (typeof msg.data !== 'string') return null;
    return { success: true, svg: msg.data, format: msg.format || format };
  } catch (err) {
    if (err && err.workerError) {
      // The box itself failed (bad parameter, unsupported format, ...):
      // the CLI would fail identically, so report the error immediately.
      return { success: false, error: err.message };
    }
    resetWorker();
    return null;
  }
}

async function workerSchema(name) {
  try {
    const msg = await requestWorker(
      { cmd: 'schema', name },
      WORKER_SCHEMA_TIMEOUT_MS
    );
    return {
      help: typeof msg.help === 'string' ? msg.help : '',
      description: msg.description || '',
      // Exact argparse introspection (BoolArg flags, store_true, real defaults)
      types: msg.types && typeof msg.types === 'object' ? msg.types : null,
      defaults: msg.defaults && typeof msg.defaults === 'object' ? msg.defaults : null,
    };
  } catch (err) {
    if (err && err.workerError) return null; // unknown generator → CLI fallback
    resetWorker();
    return null;
  }
}

// ─── Helper: Execute Boxy CLI (fallback) ─────────────────────────────────────

/**
 * Run the boxes.exe CLI with given arguments.
 * Sets PATH to include Ghostscript for format conversions.
 */
function runBoxyCli(args, options = {}) {
  const env = workerEnv();

  try {
    const result = execFileSync(BOXY_EXE, args, {
      cwd: BOXY_ROOT,
      env,
      encoding: 'utf-8',
      maxBuffer: 10 * 1024 * 1024, // 10MB for large SVGs
      timeout: 30000,
      windowsHide: true,
      ...options,
    });
    return { success: true, output: result };
  } catch (err) {
    // boxes.exe returns exit code 1 even for --help and --list
    const stderr = err.stderr ? err.stderr.toString() : '';
    const stdout = err.stdout ? err.stdout.toString() : '';
    // If we got stdout content, it's likely a successful --help/--list
    if (stdout.length > 0) {
      return { success: true, output: stdout };
    }
    return { success: false, error: stderr || err.message, output: stdout };
  }
}

// ─── Generator Discovery ─────────────────────────────────────────────────────

/**
 * Parse the output of `boxes.exe --list` into structured generator categories.
 * Returns: { category: string, generators: { name: string, description: string }[] }[]
 */
function parseGeneratorList(listOutput) {
  const categories = [];
  let currentCategory = null;

  const lines = listOutput.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = stripAnsi(line).trim();

    // Skip empty lines and header
    if (!trimmed || trimmed === 'Available generators:') continue;

    // Category header (line without leading *)
    if (!trimmed.startsWith('*') && !trimmed.startsWith('-') && trimmed.length > 0) {
      // Check if it's a category name (not a continuation of description)
      if (!trimmed.startsWith('Generators are')) {
        currentCategory = { category: trimmed, generators: [] };
        categories.push(currentCategory);
      }
      continue;
    }

    // Generator entry: " *  Name            - Description"
    const match = trimmed.match(/^\*\s+(\S+)\s+-\s+(.*)/);
    if (match && currentCategory) {
      currentCategory.generators.push({
        name: match[1].trim(),
        description: match[2].trim(),
      });
    }
  }

  return categories;
}

/**
 * List all available generators grouped by category.
 * Cached after first call.
 */
function listGenerators() {
  if (generatorListCache) return generatorListCache;

  // 1) Instant: disk cache from a previous successful run
  const cached = loadListDiskCache();
  if (cached) {
    generatorListCache = cached;
    return generatorListCache;
  }

  // 2) Slow path: run the CLI (can take minutes on a cold start)
  const result = runBoxyCli(['--list'], { timeout: 400000 });
  if (result.success && result.output) {
    const categories = parseGeneratorList(result.output);
    if (categories.length > 0) {
      generatorListCache = categories;
      saveListDiskCache(categories);
      return generatorListCache;
    }
  }

  // 3) Fallback: instant directory scan so the library is never empty
  generatorListCache = scanGeneratorsDir();
  return generatorListCache;
}

// ─── Parameter Extraction ────────────────────────────────────────────────────

/**
 * boxes.py `store_true` flags. argparse prints no metavar and no braces for
 * these, and every one of them defaults to False — the parser now detects
 * them generically; this set is the belt-and-braces fallback.
 */
const KNOWN_BOOLEAN_PARAMS = new Set([
  'outside',
  'labels',
  'debug',
  'symmetric',
  'move_to_origin',
  'us_screws',
]);

/**
 * Parse the --help output of a specific generator into structured parameter definitions.
 * Extracts: name, type (number | string | boolean | choice), default, choices, help text, group.
 */
function parseHelpOutput(helpText, generatorName) {
  const params = [];
  const lines = helpText.split(/\r?\n/);

  let currentGroup = 'Default Settings';
  let currentParamLines = [];

  // Track already-seen param names to avoid duplicates
  const seenNames = new Set();

  // Flush accumulated param lines
  function flushParam() {
    if (currentParamLines.length === 0) return;
    const fullLine = currentParamLines.join(' ').trim();
    currentParamLines = [];

    // Parse argument definition
    // Pattern: --name {choices}  or  --name METAVAR  or  --name (bare flag)
    // The metavar is always ALL-UPPERCASE (argparse default), so a lowercase
    // word after the name is the START OF THE HELP TEXT (bare store_true
    // flags) and must not be swallowed into a metavar capture.
    const argMatch = fullLine.match(
      /^--([^\s{]+)(?:\s+\{([^}]*)\})?(?:\s+([A-Z][A-Z_0-9]{0,30}))?\s*(.*)$/
    );
    if (!argMatch) return;

    const rawName = argMatch[1];
    const metavar = argMatch[3] || null;
    const choices = argMatch[2] ? argMatch[2].split(',').map(c => c.trim()) : null;
    const helpText = argMatch[4] || '';

    // Skip meta-params
    if (['help', 'output', 'debug', 'format', 'qr_code'].includes(rawName)) return;
    if (seenNames.has(rawName)) return;
    seenNames.add(rawName);

    // Determine type.
    //  • braces            → choice dropdown
    //  • (default: True/False) or a known store_true key → boolean toggle
    //  • a metavar or dimension keywords / numeric default → number
    //  • anything else     → plain text
    // NOTE: `outside` and `labels` are store_true flags in boxes.py — forcing
    // them to 'number' used to render them as broken sliders.
    let paramType = 'string';
    const lowerHelp = helpText.toLowerCase();
    if (choices) {
      paramType = 'choice';
    } else if (
      KNOWN_BOOLEAN_PARAMS.has(rawName) ||
      /\(default:\s*(true|false)\)/i.test(helpText)
    ) {
      paramType = 'boolean';
    } else if (
      metavar !== null ||
      lowerHelp.includes('(in mm)') ||
      lowerHelp.includes('width') ||
      lowerHelp.includes('height') ||
      lowerHelp.includes('depth') ||
      lowerHelp.includes('length') ||
      lowerHelp.includes('angle') ||
      lowerHelp.includes('radius') ||
      lowerHelp.includes('diameter') ||
      lowerHelp.includes('spacing') ||
      lowerHelp.includes('correction') ||
      lowerHelp.includes('multiple') ||
      /\(default:\s*[-\d.]/.test(helpText)
    ) {
      paramType = 'number';
    }

    // Extract default value from help text: (default: X) or just numeric hints
    let defaultValue = null;
    const defaultMatch = helpText.match(/\(default:\s*([^)]+)\)/i);
    if (defaultMatch) {
      defaultValue = defaultMatch[1].trim();
    }

    // Determine if this is a primary dimension param (x, y, h, thickness, burn)
    const isPrimary = ['x', 'y', 'h', 'thickness', 'burn'].includes(rawName);

    params.push({
      name: rawName,
      type: paramType,
      default: defaultValue,
      choices: choices,
      help: helpText.replace(/\[🛈\]\([^)]*\)/g, '').trim(), // Remove wiki links
      group: currentGroup,
      isPrimary,
    });
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    // Detect group headers like "ABox Settings:", "Default Settings:", "Settings for Finger Joints:"
    const groupMatch = trimmed.match(/^(.+?)(?:\s+Settings)?:$/);
    if (groupMatch && !trimmed.startsWith('--') && !trimmed.startsWith('-h')) {
      flushParam();
      const gName = groupMatch[1].replace(/^Settings for\s+/, '').trim();
      if (gName !== 'usage' && gName.length > 2) {
        currentGroup = gName;
      }
      continue;
    }

    // Detect argument lines (start with --)
    if (trimmed.startsWith('--')) {
      flushParam();
      currentParamLines.push(trimmed);
    } else if (trimmed.startsWith('-h,')) {
      // Skip help flag
      continue;
    } else if (currentParamLines.length > 0 && trimmed.length > 0 && !trimmed.startsWith('usage:')) {
      // Continuation line
      currentParamLines.push(trimmed);
    }
  }
  flushParam();

  return params;
}

/**
 * Get the parameters for a specific generator.
 * Uses the worker's in-process argparse formatter when available, else the CLI.
 * Cached per generator name.
 */
async function getGeneratorParams(generatorName) {
  if (generatorCache.has(generatorName)) {
    return generatorCache.get(generatorName);
  }

  let helpText = '';
  let description = '';
  let engineTypes = null;
  let engineDefaults = null;

  const fromWorker = await workerSchema(generatorName);
  if (fromWorker && fromWorker.help) {
    helpText = stripAnsi(fromWorker.help);
    description = fromWorker.description || '';
    engineTypes = fromWorker.types;
    engineDefaults = fromWorker.defaults;
  }

  if (!helpText) {
    const result = runBoxyCli([generatorName, '--help'], { timeout: 60000 });
    if (!result.success && !result.output) {
      return { error: result.error, params: [] };
    }
    helpText = stripAnsi(result.output || '');
  }

  let params = parseHelpOutput(helpText, generatorName);

  // Cold-start flakiness: the first invocation can return an empty body.
  // Retry once via the CLI before giving up (and never cache an empty result).
  if (params.length === 0) {
    const result = runBoxyCli([generatorName, '--help'], { timeout: 60000 });
    if (result.output) {
      helpText = stripAnsi(result.output);
      params = parseHelpOutput(helpText, generatorName);
    }
  }

  // Exact types + defaults from the engine's own argparse introspection beat
  // the help-text heuristics: BoolArg converters, store_true flags and real
  // argparse defaults are unambiguous there.
  if (params.length > 0 && engineTypes) {
    for (const p of params) {
      if (typeof engineTypes[p.name] === 'string') p.type = engineTypes[p.name];
      if (p.default === null && engineDefaults && engineDefaults[p.name] !== undefined) {
        p.default = engineDefaults[p.name];
      }
    }
  }

  // Extract description from the first paragraph after the usage block.
  if (!description) {
    const descMatch = helpText.match(/\n\n([^-\n].*?)(?:\n\n|\n-)/s);
    if (descMatch) {
      description = descMatch[1].replace(/\s+/g, ' ').trim();
    }
  }

  const parsed = { name: generatorName, description, params };

  if (params.length > 0) {
    generatorCache.set(generatorName, parsed);
  }
  return parsed;
}

// ─── Parameter defaults ──────────────────────────────────────────────────────

/**
 * Boxes.py prints a 100 × 10 mm calibration bar on every sheet by default.
 * Workshops never want that on production parts, so every request carries
 * `reference: 0` unless the operator typed an explicit non-zero value in the
 * generator's Advanced Settings.
 *
 * STRICT 1:1 ZERO-KERF CAD MODE: `burn` (boxes.py's beam compensation) is
 * FORCED to 0 on every call, overriding boxes.py's internal 0.1 default and
 * any caller-supplied value. This makes every Python export exact nominal
 * geometry — mating tabs and slots overlap with 0.000 mm difference — and is
 * the mirror of kerf = 0 for the native engine. The studio UI offers no burn
 * control (it is hidden), so there is no user path to a non-zero burn.
 */
function normalizeParams(params) {
  const out = { ...(params && typeof params === 'object' ? params : {}) };
  const ref = Number(out.reference);
  if (
    out.reference === undefined ||
    out.reference === null ||
    out.reference === '' ||
    !Number.isFinite(ref) ||
    ref <= 0
  ) {
    out.reference = 0;
  }
  // Strict 1:1 CAD mode — always burn = 0 (no kerf compensation).
  out.burn = 0;
  // Workshop material standard. Only touched when the caller supplied the
  // parameter at all, so generators without a thickness option stay valid.
  if ('thickness' in out) {
    const thickness = Number(out.thickness);
    if (
      out.thickness === null ||
      out.thickness === '' ||
      !Number.isFinite(thickness) ||
      thickness <= 0
    ) {
      out.thickness = 2.6;
    }
  }
  return out;
}

// ─── Assembled preview samples ───────────────────────────────────────────────

const SAMPLE_NAME_RE = /^[A-Za-z0-9_-]{1,80}$/;

/** Resolve the sample image for a generator (full render preferred). */
function getSamplePath(generatorName, thumb = false) {
  const name = String(generatorName || '').trim();
  if (!SAMPLE_NAME_RE.test(name)) return null;
  const full = [`${name}.jpg`, `${name}.png`];
  const small = [`${name}-thumb.jpg`, `${name}-thumb.png`];
  const candidates = thumb ? [...small, ...full] : [...full, ...small];
  for (const file of candidates) {
    const fullPath = path.join(SAMPLES_DIR, file);
    try {
      if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) return fullPath;
    } catch (_) {
      /* try the next candidate */
    }
  }
  return null;
}

/** Sample as a data URL — used by the Electron renderer (file:// pages). */
function getSampleDataUrl(generatorName, thumb = true) {
  const file = getSamplePath(generatorName, thumb);
  if (!file) return null;
  try {
    const mime = file.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
    return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
  } catch (_) {
    return null;
  }
}

// ─── Generation cache (bounded LRU) ──────────────────────────────────────────

const GENERATE_CACHE = new Map();
const CACHE_MAX_ENTRIES = 64;
const CACHE_MAX_CHARS = 32 * 1024 * 1024;
let cacheChars = 0;

function stableParams(params) {
  const source = params && typeof params === 'object' ? params : {};
  const keys = Object.keys(source).sort();
  return JSON.stringify(keys.map((k) => [k, source[k] === null || source[k] === undefined ? '' : String(source[k])]));
}

function cacheKey(generatorName, params, format) {
  return `${format}\u0000${String(generatorName).toLowerCase()}\u0000${stableParams(params)}`;
}

function cacheGet(key) {
  const entry = GENERATE_CACHE.get(key);
  if (!entry) return null;
  // refresh recency
  GENERATE_CACHE.delete(key);
  GENERATE_CACHE.set(key, entry);
  return entry.result;
}

function cacheSet(key, result) {
  const size = typeof result.svg === 'string' ? result.svg.length : 0;
  if (size === 0 || size > CACHE_MAX_CHARS) return;
  if (GENERATE_CACHE.has(key)) {
    const prev = GENERATE_CACHE.get(key);
    cacheChars -= prev.size;
    GENERATE_CACHE.delete(key);
  }
  while (
    GENERATE_CACHE.size >= CACHE_MAX_ENTRIES ||
    cacheChars + size > CACHE_MAX_CHARS
  ) {
    const oldestKey = GENERATE_CACHE.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = GENERATE_CACHE.get(oldestKey);
    cacheChars -= oldest ? oldest.size : 0;
    GENERATE_CACHE.delete(oldestKey);
  }
  GENERATE_CACHE.set(key, { result, size });
  cacheChars += size;
}

// ─── SVG Generation ──────────────────────────────────────────────────────────

/**
 * Generate through the classic `boxes.exe` CLI (synchronous fallback).
 * @returns {{ success: boolean, svg?: string, error?: string, format?: string }}
 */
function cliGenerateOutput(generatorName, params = {}, format = 'svg') {
  // Create a unique temp file for the output
  const tmpDir = os.tmpdir();
  const tmpFile = path.join(tmpDir, `boxy_${Date.now()}_${Math.random().toString(36).slice(2)}.${format}`);

  // Build CLI arguments
  const args = [generatorName, '--format', format, '--output', tmpFile];

  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined && value !== '') {
      args.push(`--${key}`, String(value));
    }
  }

  const result = runBoxyCli(args, { timeout: 300000 });

  // Read the generated file
  try {
    if (fs.existsSync(tmpFile)) {
      const content = fs.readFileSync(tmpFile, 'utf-8');
      // Clean up temp file
      try { fs.unlinkSync(tmpFile); } catch (_) { /* ignore cleanup errors */ }
      return { success: true, svg: content, format };
    } else {
      return {
        success: false,
        error: result.error || 'No output file generated. Check parameters.',
      };
    }
  } catch (readErr) {
    return { success: false, error: readErr.message };
  }
}

/**
 * Generate SVG/DXF/... output for a generator.
 *
 * SVG, SVG_Ponoko and LBRN2 are rendered in-process by the persistent worker
 * (fast). Formats that require external converters (DXF, PDF, GCODE, PLT) use
 * the CLI path, which is the only one that sets up Ghostscript/pstoedit files.
 *
 * @param {string} generatorName - The generator to use (e.g., "ABox", "FlexBox")
 * @param {Object} params - Key-value pairs of parameters (e.g., { x: 100, y: 80, h: 50 })
 * @param {string} format - Output format: "svg" (default), "dxf", "pdf", etc.
 * @returns {Promise<{ success: boolean, svg?: string, error?: string, cached?: boolean }>}
 */
async function generateOutput(generatorName, params = {}, format = 'svg') {
  params = normalizeParams(params);
  const key = cacheKey(generatorName, params, format);
  const cached = cacheGet(key);
  if (cached) return { ...cached, cached: true };

  let result = null;
  if (format === 'svg' || format === 'svg_Ponoko' || format === 'lbrn2') {
    result = await workerGenerate(generatorName, params, format);
  }
  if (!result) {
    result = cliGenerateOutput(generatorName, params, format);
  }
  if (result && result.success) cacheSet(key, result);
  return result;
}

// ─── Health Check ────────────────────────────────────────────────────────────

/**
 * Check if the Python engine is accessible and working.
 * Uses fs.existsSync only — instant, no CLI calls.
 */
function healthCheck() {
  const checks = {
    boxyRoot: fs.existsSync(BOXY_ROOT),
    boxyExe: fs.existsSync(BOXY_EXE),
    generatorsDir: fs.existsSync(GENERATORS_DIR),
    ghostscript: fs.existsSync(GS_BIN),
    boxyVersion: null,
    workerRunning: !!worker,
    workerScript: fs.existsSync(WORKER_SCRIPT),
    pythonExe: fs.existsSync(BOXY_PYTHON),
  };

  // `boxyVersion` is 'pre-cached' when generators have been discovered before,
  // otherwise null to signal "not yet warmed up".
  if (checks.generatorsDir) {
    checks.boxyVersion = 'pre-cached';
  }

  return checks;
}

// ─── Module Exports ──────────────────────────────────────────────────────────

module.exports = {
  listGenerators,
  getGeneratorParams,
  generateOutput,
  healthCheck,
  parseGeneratorList,
  getSamplePath,
  getSampleDataUrl,
  shutdown: shutdownWorker,
  BOXY_ROOT,
  // exported for diagnostics / tests
  _cacheSize: () => GENERATE_CACHE.size,
  _workerRunning: () => !!worker,
};

// Last-resort safety net: if the host process exits without a clean shutdown
// (crash, forced quit), never leave the Python worker behind.
process.once('exit', () => {
  try {
    shutdownWorker();
  } catch (_) {
    /* ignore */
  }
});
