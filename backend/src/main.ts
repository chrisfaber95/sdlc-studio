import { ConfigError, loadConfig } from './config.ts';
import { createPool } from './db/pool.ts';
import { Store } from './db/store.ts';
import { buildApp } from './http/app.ts';
import { HttpRouterClient } from './router/http.ts';

let config;
try {
  config = loadConfig();
} catch (err) {
  if (err instanceof ConfigError) {
    console.error(`Configuration error: ${err.message}`);
    process.exit(1);
  }
  throw err;
}
if (process.env.ANTHROPIC_API_KEY) {
  console.warn('ANTHROPIC_API_KEY is set but ignored: this app only calls the homelab LLM router.');
}

const app = buildApp({
  config,
  store: await Store.open(createPool()),
  router: new HttpRouterClient({ baseUrl: config.routerBaseUrl, token: config.routerToken }),
});
await app.listen({ host: config.host, port: config.port });
console.log(`sdlc-studio listening on http://${config.host}:${config.port}`);
