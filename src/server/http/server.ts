// src/server/http/server.ts
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { buildApiRouter } from './routes.ts';
import { handleOtlp } from './otlp-handler.ts';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export type StartServerOpts = {
  db: DatabaseSync;
  uiDir: string;
  port?: number;
  host?: string;
};

export type ServerHandle = {
  port: number;
  close(): Promise<void>;
};

export async function startServer(opts: StartServerOpts): Promise<ServerHandle> {
  const router = buildApiRouter(opts.db);
  const host = opts.host ?? '127.0.0.1';
  const port = opts.port ?? 8765;

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = req.url ?? '/';
    const method = req.method ?? 'GET';
    const path = url.split('?')[0] ?? '/';

    if (method === 'POST' && (path === '/v1/logs' || path === '/v1/metrics')) {
      const kind = path === '/v1/logs' ? 'logs' : 'metrics';
      try {
        await handleOtlp(opts.db, kind, req, res);
      } catch (err) {
        console.error('[otlp] handler error:', err);
        respondJson(res, 200, { accepted: 0, deadlettered: 1, rejected_reason: 'internal_error' });
      }
      return;
    }

    if (path.startsWith('/api/')) {
      const match = router.match(method, path);
      if (!match) {
        respondJson(res, 404, { error: 'not_found' });
        return;
      }
      try {
        const body = match.handler(match.params);
        const status = (body as { error?: string }).error === 'not_found' ? 404 : 200;
        respondJson(res, status, body);
      } catch (err) {
        console.error('[api] handler error:', err);
        respondJson(res, 500, { error: 'internal_error' });
      }
      return;
    }

    await serveStatic(opts.uiDir, path, res);
  });

  await new Promise<void>((resolve) => server.listen(port, host, () => resolve()));
  const addr = server.address();
  const boundPort = typeof addr === 'object' && addr ? addr.port : port;

  return {
    port: boundPort,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    }),
  };
}

function respondJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function serveStatic(uiDir: string, urlPath: string, res: ServerResponse): Promise<void> {
  const safePath = normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
  let filePath = join(uiDir, safePath === '/' ? 'index.html' : safePath);
  let stats;
  try {
    stats = await stat(filePath);
    if (stats.isDirectory()) {
      filePath = join(filePath, 'index.html');
      stats = await stat(filePath);
    }
  } catch {
    // SPA fallback: serve index.html for unknown paths
    filePath = join(uiDir, 'index.html');
    try {
      stats = await stat(filePath);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
      return;
    }
  }

  const mime = MIME_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': mime,
    'Content-Length': String(stats.size),
    'Cache-Control': 'no-cache',
  });
  createReadStream(filePath).pipe(res);
}
