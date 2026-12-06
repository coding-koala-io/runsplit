import { readConfig } from './modules/config/index.ts';
import { say } from './modules/copy/messages.ts';
import { seedDemo } from './modules/demo/index.ts';
import { createLogger } from './modules/log/index.ts';
import { startUsagePruner } from './modules/runs/index.ts';
import { openStore } from './modules/store/index.ts';
import { createApp, type AppContext } from './server.ts';

const config = readConfig();
if (!config.databaseUrl.trim()) {
  console.error(say('database-url-required'));
  process.exit(1);
}

const startup: Array<(ctx: AppContext) => Promise<void>> = [
  seedDemo,
  async ({ store, log }) => {
    const stopUsagePruner = startUsagePruner(store, log);
    process.once('exit', stopUsagePruner);
  },
];
const app = createApp({
  config,
  store: openStore(config.databaseUrl),
  log: createLogger(),
  now: () => new Date(),
}, startup);

Bun.serve({
  hostname: '127.0.0.1',
  port: config.port,
  fetch: app.fetch,
  maxRequestBodySize: 1024 ** 3,
  idleTimeout: 120,
});

// Readiness logs its failure and retries when the next page is requested.
void app.ready().catch(() => {});
