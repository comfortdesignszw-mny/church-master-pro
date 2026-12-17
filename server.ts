import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  ensureSchema,
  handleApiRequest,
  verifyRequestAuth,
  type D1DatabaseLike,
  type D1PreparedStatementLike
} from './server/core.ts';
import { buildSecurityHeaders } from './server/securityHeaders.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const D1_DATABASE_ID =
  process.env.CLOUDFLARE_D1_DATABASE_ID || '14261a7e-4fab-4853-8dc9-68708d34ce18';

function createLocalSqliteAdapter(dbFilePath: string): D1DatabaseLike {
  const dir = path.dirname(dbFilePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const sqlite = new DatabaseSync(dbFilePath);
  sqlite.exec('PRAGMA journal_mode = WAL;');
  sqlite.exec('PRAGMA busy_timeout = 5000;');
  sqlite.exec('PRAGMA synchronous = NORMAL;');

  const buildStatement = (query: string, boundValues: unknown[]): D1PreparedStatementLike => ({
    bind(...values: unknown[]) {
      return buildStatement(query, values);
    },
    async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
      const stmt = sqlite.prepare(query);
      const row = stmt.get(...(boundValues as any[])) as Record<string, unknown> | undefined;
      if (!row) return null;
      if (colName) {
        return (row[colName] as T) ?? null;
      }
      return row as T;
    },
    async all<T = Record<string, unknown>>(): Promise<{ results: T[] }> {
      const stmt = sqlite.prepare(query);
      const rows = stmt.all(...(boundValues as any[])) as T[];
      return { results: rows };
    },
    async run(): Promise<{ success: boolean; meta?: Record<string, unknown> }> {
      const stmt = sqlite.prepare(query);
      const info = stmt.run(...(boundValues as any[]));
      return {
        success: true,
        meta: {
          changes: Number(info.changes),
          last_row_id: Number(info.lastInsertRowid)
        }
      };
    }
  });

  return {
    prepare(query: string) {
      return buildStatement(query, []);
    }
  };
}

function createCloudflareD1HttpAdapter(accountId: string, apiToken: string, databaseId: string): D1DatabaseLike {
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/d1/database/${encodeURIComponent(databaseId)}/query`;

  const executeQuery = async <T = Record<string, unknown>>(sql: string, params: unknown[]) => {
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ sql, params })
        });
        const rawText = await res.text();
        let json: {
          success?: boolean;
          errors?: Array<{ message: string }>;
          result?: Array<{ results: T[]; success: boolean; meta?: Record<string, unknown> }>;
        } | null = null;
        try {
          json = JSON.parse(rawText);
        } catch {
          json = null;
        }

        if (res.ok && json?.success) {
          return json.result?.[0] || { results: [], success: true, meta: {} };
        }

        const errMsg = json?.errors?.map(e => e.message).join('; ') || `D1 HTTP error ${res.status}`;
        lastError = new Error(errMsg);
        if (res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) {
          await new Promise((r) => setTimeout(r, 450 * (attempt + 1)));
          continue;
        }
        throw lastError;
      } catch (err: unknown) {
        lastError = err instanceof Error ? err : new Error(String(err));
        if (attempt < 3) {
          await new Promise((r) => setTimeout(r, 450 * (attempt + 1)));
          continue;
        }
        throw lastError;
      }
    }
    throw lastError || new Error('Cloudflare D1 request failed');
  };

  const buildStatement = (query: string, boundValues: unknown[]): D1PreparedStatementLike => ({
    bind(...values: unknown[]) {
      return buildStatement(query, values);
    },
    async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
      const res = await executeQuery<Record<string, unknown>>(query, boundValues);
      const row = res.results?.[0];
      if (!row) return null;
      if (colName) return (row[colName] as T) ?? null;
      return row as T;
    },
    async all<T = Record<string, unknown>>(): Promise<{ results: T[] }> {
      const res = await executeQuery<T>(query, boundValues);
      return { results: res.results || [] };
    },
    async run(): Promise<{ success: boolean; meta?: Record<string, unknown> }> {
      const res = await executeQuery(query, boundValues);
      return { success: res.success, meta: res.meta };
    }
  });

  return {
    prepare(query: string) {
      return buildStatement(query, []);
    }
  };
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  const securityHeaders = buildSecurityHeaders({ cspMode: process.env.CSP_MODE });
  app.use((_req, res, next) => {
    for (const [headerName, headerValue] of Object.entries(securityHeaders)) {
      res.setHeader(headerName, headerValue);
    }
    next();
  });

  app.use(express.raw({ type: '*/*', limit: '50mb' }));

  const cfAccountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const cfApiToken = process.env.CLOUDFLARE_API_TOKEN?.trim();

  const useCloudflareHttp = Boolean(cfAccountId && cfApiToken);
  const dbAdapter = useCloudflareHttp
    ? createCloudflareD1HttpAdapter(cfAccountId!, cfApiToken!, D1_DATABASE_ID)
    : createLocalSqliteAdapter(path.resolve(__dirname, 'data', 'church-master-pro.sqlite'));

  const engine = useCloudflareHttp ? 'cloudflare-d1-http' : 'sqlite-local';
  console.log(`[Church Master Pro Server] Database engine: ${engine} (D1 ID: ${D1_DATABASE_ID})`);

  try {
    await ensureSchema(dbAdapter);
  } catch (err) {
    console.warn('[Church Master Pro Server] Initial schema warm-up warning:', err);
  }

  // Route all /api/* requests through the unified Cloudflare D1-compatible API core
  const HOP_BY_HOP_HEADERS = new Set([
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
    'content-length',
    'expect'
  ]);

  const tenantSseClients = new Map<string, Set<express.Response>>();
  const broadcastTenantChange = (tenantId: string, kind: string) => {
    const clients = tenantSseClients.get(tenantId);
    if (!clients || clients.size === 0) return;
    const payload = `event: sync\ndata: ${JSON.stringify({ kind, ts: new Date().toISOString() })}\n\n`;
    for (const client of clients) {
      try {
        client.write(payload);
      } catch {
        clients.delete(client);
      }
    }
    if (clients.size === 0) {
      tenantSseClients.delete(tenantId);
    }
  };

  const buildWebRequest = (req: express.Request): Request => {
    const forwardedProto = req.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
    const cfVisitor = req.get('cf-visitor') || '';
    const originHeader = req.get('origin') || req.get('referer') || '';
    const inferredHttps =
      forwardedProto === 'https' ||
      cfVisitor.includes('"https"') ||
      originHeader.startsWith('https://');
    const protocol = forwardedProto === 'https' || forwardedProto === 'http'
      ? forwardedProto
      : (inferredHttps ? 'https' : (req.protocol || 'http'));
    const host = req.get('x-forwarded-host')?.split(',')[0]?.trim() || req.get('host') || 'localhost:3000';
    let fullUrl = `http://localhost:3000${req.originalUrl}`;
    try {
      fullUrl = new URL(`${protocol}://${host}${req.originalUrl}`).toString();
    } catch {
      fullUrl = `http://localhost:3000${req.originalUrl}`;
    }

    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (HOP_BY_HOP_HEADERS.has(key.toLowerCase())) continue;
      if (typeof value === 'string') {
        headers.set(key, value);
      } else if (Array.isArray(value)) {
        headers.set(key, value.join(', '));
      }
    }
    if (!headers.has('x-forwarded-for') && !headers.has('cf-connecting-ip') && req.ip) {
      headers.set('x-forwarded-for', req.ip);
    }

    const hasBody = !['GET', 'HEAD'].includes(req.method.toUpperCase());
    const bodyBuffer =
      hasBody && Buffer.isBuffer(req.body) && req.body.length > 0
        ? new Uint8Array(req.body)
        : undefined;

    return new Request(fullUrl, {
      method: req.method,
      headers,
      body: bodyBuffer
    });
  };

  // Authenticated tenant-scoped SSE feed so connected devices pull changes immediately
  app.get('/api/sync/stream', async (req, res) => {
    try {
      const webRequest = buildWebRequest(req);
      const auth = await verifyRequestAuth(webRequest, {
        db: dbAdapter,
        engine,
        sessionSecret: process.env.SESSION_SECRET
      });
      if (!auth) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      const tenantId = auth.claims.tenantId;
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-store, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();
      res.write(`event: connected\ndata: ${JSON.stringify({ tenantId, ts: new Date().toISOString() })}\n\n`);

      let clients = tenantSseClients.get(tenantId);
      if (!clients) {
        clients = new Set();
        tenantSseClients.set(tenantId, clients);
      }
      clients.add(res);

      const heartbeat = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          clearInterval(heartbeat);
          clients?.delete(res);
        }
      }, 25000);

      req.on('close', () => {
        clearInterval(heartbeat);
        const set = tenantSseClients.get(tenantId);
        if (set) {
          set.delete(res);
          if (set.size === 0) {
            tenantSseClients.delete(tenantId);
          }
        }
      });
    } catch (err) {
      console.error('[SSE /api/sync/stream error]', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Internal server error' });
      }
    }
  });

  app.all('/api/*', async (req, res) => {
    try {
      const webRequest = buildWebRequest(req);

      const webResponse = await handleApiRequest(webRequest, {
        db: dbAdapter,
        engine,
        sessionSecret: process.env.SESSION_SECRET,
        cspMode: process.env.CSP_MODE,
        onTenantDataChanged: broadcastTenantChange
      });

      res.status(webResponse.status);
      const setCookies =
        typeof (webResponse.headers as any).getSetCookie === 'function'
          ? ((webResponse.headers as any).getSetCookie() as string[])
          : [];
      webResponse.headers.forEach((val, key) => {
        if (key.toLowerCase() === 'set-cookie') return;
        res.setHeader(key, val);
      });
      if (setCookies.length > 0) {
        res.setHeader('Set-Cookie', setCookies);
      } else {
        const singleCookie = webResponse.headers.get('set-cookie');
        if (singleCookie) res.setHeader('Set-Cookie', singleCookie);
      }
      const respBuf = Buffer.from(await webResponse.arrayBuffer());
      res.send(respBuf);
    } catch (err) {
      console.error('[Express /api error]', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vitePromise = import('vite').then(({ createServer: createViteServer }) =>
      createViteServer({
        server: { middlewareMode: true },
        appType: 'spa'
      })
    );
    app.use(async (req, res, next) => {
      try {
        const vite = await vitePromise;
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir, { maxAge: '1d' }));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`[Church Master Pro Server] Listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Church Master Pro server:', err);
  process.exit(1);
});
