import { handleApiRequest, type D1DatabaseLike } from '../../server/core.ts';

interface CloudflareEnv {
  DB: D1DatabaseLike;
  SESSION_SECRET?: string;
}

export async function onRequest(context: {
  request: Request;
  env: CloudflareEnv;
}): Promise<Response> {
  return handleApiRequest(context.request, {
    db: context.env.DB,
    engine: 'cloudflare-d1',
    sessionSecret: context.env.SESSION_SECRET
  });
}
