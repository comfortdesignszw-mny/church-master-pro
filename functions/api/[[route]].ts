import { handleApiRequest, type D1DatabaseLike } from '../../server/core.ts';
import { buildSecurityHeaders } from '../../server/securityHeaders.ts';

interface CloudflareEnv {
  DB: D1DatabaseLike;
  SESSION_SECRET?: string;
  CSP_MODE?: string;
}

export async function onRequest(context: {
  request: Request;
  env: CloudflareEnv;
}): Promise<Response> {
  const response = await handleApiRequest(context.request, {
    db: context.env.DB,
    engine: 'cloudflare-d1',
    sessionSecret: context.env.SESSION_SECRET,
    cspMode: context.env.CSP_MODE
  });
  const secHeaders = buildSecurityHeaders({ cspMode: context.env.CSP_MODE });
  const merged = new Headers(response.headers);
  for (const [k, v] of Object.entries(secHeaders)) {
    if (!merged.has(k)) merged.set(k, v);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: merged
  });
}
