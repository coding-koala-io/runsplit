import type { AppContext } from '../../src/server.ts';
import type { Store } from '../../src/modules/store/index.ts';

export const origin = 'http://127.0.0.1:5250';

export function webContext(store: Store, now: () => Date): AppContext {
  return {
    store, now,
    config: {
      port: 5250, databaseUrl: '', contactEmail: 'contact@example.test', hostingCountries: '', legalUpdated: '2026-12-06',
    },
    log: { event() {} },
  };
}

export function webRequest(path: string, body?: RequestInit['body'], headers?: RequestInit['headers']): Request {
  return new Request(origin + path, body === undefined ? undefined : { method: 'POST', body, headers });
}
