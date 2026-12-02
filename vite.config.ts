import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire(import.meta.url);

/**
 * ─── Python Engine HTTP Bridge (browser mode) ────────────────────────────────
 *
 * In Electron the renderer talks to `electron/boxy-bridge.cjs` over IPC. In a
 * plain browser (Vite dev / preview) there is no preload, so we expose the very
 * same bridge functions as HTTP endpoints. Both paths end up calling the exact
 * same Node module — one source of truth, zero duplicated parsing logic.
 *
 *   GET  /api/engine/list                  → EngineCategory[]
 *   GET  /api/engine/schema?name=<gen>     → EngineGeneratorDetail
 *   POST /api/engine/generate              → EngineGenerateResult
 *   POST /api/engine/export                → EngineGenerateResult
 *   GET  /api/engine/health                → EngineHealthCheck
 */

type Bridge = {
  listGenerators: () => unknown;
  getGeneratorParams: (name: string) => unknown;
  generateOutput: (
    name: string,
    params: Record<string, string | number>,
    format: string
  ) =>
    | { success: boolean; svg?: string; error?: string; format?: string }
    | Promise<{ success: boolean; svg?: string; error?: string; format?: string }>;
  healthCheck: () => unknown;
  getSamplePath?: (name: string, thumb?: boolean) => string | null;
  shutdown?: () => void;
};

let bridge: Bridge | null = null;
let bridgeError: string | null = null;

function getBridge(): Bridge | null {
  if (bridge) return bridge;
  try {
    // The bridge is CommonJS; vite.config.ts is ESM → load it explicitly.
    bridge = require('./electron/boxy-bridge.cjs') as Bridge;
    return bridge;
  } catch (err) {
    bridgeError = err instanceof Error ? err.message : String(err);
    return null;
  }
}

const MAX_BODY_BYTES = 4 * 1024 * 1024;

function readJsonBody(req: import('node:http').IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8');
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw) as Record<string, unknown>);
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(
  res: import('node:http').ServerResponse,
  status: number,
  payload: unknown
) {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
}

function engineMiddleware(): Plugin {
  let mounted = false;

  const handler = async (
    req: import('node:http').IncomingMessage,
    res: import('node:http').ServerResponse,
    next: () => void
  ) => {
    const url = new URL(req.url || '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/engine/')) return next();

    const api = getBridge();
    if (!api) {
      sendJson(res, 503, {
        success: false,
        error: `Python engine bridge failed to load: ${bridgeError ?? 'unknown error'}`,
      });
      return;
    }

    const route = url.pathname.slice('/api/engine/'.length);

    try {
      if (route === 'health' && req.method === 'GET') {
        sendJson(res, 200, { ...(api.healthCheck() as object), transport: 'http' });
        return;
      }

      if (route === 'list' && req.method === 'GET') {
        const categories = await Promise.resolve(api.listGenerators());
        sendJson(res, 200, categories);
        return;
      }

      if (route === 'schema' && req.method === 'GET') {
        const name = url.searchParams.get('name') || url.searchParams.get('generator');
        if (!name) {
          sendJson(res, 400, { error: 'Missing ?name= generator name' });
          return;
        }
        const detail = await Promise.resolve(api.getGeneratorParams(name));
        sendJson(res, 200, detail);
        return;
      }

      // Assembled preview sample (Boxes.py static/samples) — the same image
      // card the Electron IPC path serves as a data URL.
      if (route.startsWith('sample/') && req.method === 'GET') {
        const name = decodeURIComponent(route.slice('sample/'.length));
        const thumb = url.searchParams.get('thumb') !== '0';
        const file = api.getSamplePath?.(name, thumb);
        if (!file) {
          res.statusCode = 404;
          res.setHeader('Cache-Control', 'no-store');
          res.end('No preview sample for this generator');
          return;
        }
        res.statusCode = 200;
        res.setHeader(
          'Content-Type',
          file.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg'
        );
        res.setHeader('Cache-Control', 'public, max-age=86400');
        fs.createReadStream(file).pipe(res);
        return;
      }

      if ((route === 'generate' || route === 'export') && req.method === 'POST') {
        const body = await readJsonBody(req);
        const name = typeof body.name === 'string' ? body.name : '';
        const format =
          typeof body.format === 'string' && body.format ? body.format : 'svg';
        const params =
          body.params && typeof body.params === 'object'
            ? (body.params as Record<string, string | number>)
            : {};
        if (!name) {
          sendJson(res, 400, { success: false, error: 'Missing generator name' });
          return;
        }
        const result = await Promise.resolve(api.generateOutput(name, params, format));
        sendJson(res, 200, result);
        return;
      }

      sendJson(res, 404, { error: `Unknown engine endpoint: ${route}` });
    } catch (err) {
      sendJson(res, 500, {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  return {
    name: 'elnagar-engine-http-bridge',
    configureServer(server) {
      if (mounted) return;
      mounted = true;
      server.middlewares.use(handler);
      server.httpServer?.once('close', () => {
        try {
          getBridge()?.shutdown?.();
        } catch {
          /* ignore */
        }
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler);
    },
  };
}

// The launcher resolves a verified free port and hands it over through the
// environment, so Vite and the browser probe can never disagree about where
// the studio lives (5173 is commonly taken by other local dev servers).
const envPort = Number(process.env.STUDIO_PORT);

export default defineConfig({
  // Relative asset URLs so the packaged Electron app can load dist/index.html
  // directly from the filesystem (file://).
  base: './',
  plugins: [react(), tailwindcss(), engineMiddleware()],
  server: {
    port: envPort || 5173,
    strictPort: Boolean(envPort),
    host: true
  }
});
