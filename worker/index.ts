export default {
  async fetch(request: Request, env: { DB: D1Database; ASSETS: Fetcher }) {
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler;
