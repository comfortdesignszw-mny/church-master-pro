import { handleApiRequest, type D1DatabaseLike } from '../server/core.ts';

interface CloudflareEnv {
  DB: D1DatabaseLike;
  ASSETS: { fetch(request: Request): Promise<Response> };
  SESSION_SECRET?: string;
}

export default {
  async fetch(request: Request, env: CloudflareEnv) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      return handleApiRequest(request, {
        db: env.DB,
        engine: 'cloudflare-d1',
        sessionSecret: env.SESSION_SECRET
      });
    }
    return env.ASSETS.fetch(request);
  },
};
