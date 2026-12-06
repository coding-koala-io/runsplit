import { expect } from 'bun:test';
import { parseHTML } from 'linkedom';
import { DEMO_SUITE_NAME, seedDemo } from '../../src/modules/demo/index.ts';
import type { Store } from '../../src/modules/store/index.ts';
import { createApp } from '../../src/server.ts';
import { freshStore } from '../helpers/test-db.ts';
import { webContext, webRequest } from '../helpers/test-web.ts';

export const proofDate = new Date('2041-03-02T03:04:05Z');
export type App = ReturnType<typeof createApp>;

export function demoApp(store: Store, contactEmail?: string): App {
  const context = webContext(store, () => proofDate);
  if (contactEmail !== undefined) context.config.contactEmail = contactEmail;
  return createApp(context, [seedDemo]);
}

// Isolate the demo settings and deletion from the prepared public schema and other proofs.
export async function withIsolatedStore(proof: (store: Store) => Promise<void>): Promise<void> {
  const database = await freshStore({ reusePreparedSchema: true });
  const schema = `proof_${crypto.randomUUID().replaceAll('-', '')}`;
  try {
    await database.queryText(`CREATE SCHEMA ${schema}`);
    try {
      const store = await freshStore({ reusePreparedSchema: true, schema });
      try {
        expect(await store.queryText('SELECT current_schema() AS schema')).toEqual([{ schema }]);
        await proof(store);
      } finally {
        await store.close();
      }
    } finally {
      await database.queryText(`DROP SCHEMA ${schema} CASCADE`);
    }
  } finally {
    await database.close();
  }
}

export async function demoPaths(store: Store) {
  const suite = await store.findDemoSuite();
  expect(suite?.name).toBe(DEMO_SUITE_NAME);
  if (!suite) throw new Error('The demo suite was not seeded.');
  const run = (await store.listRuns(suite.id)).find(({ label }) => label === 'Regressed run');
  if (!run) throw new Error('The demo regression was not seeded.');
  const suitePath = `/suites/${suite.slug}`;
  return { suitePath, runPath: `${suitePath}/runs/${run.id}` };
}

export async function request(app: App, path: string, status: number, body?: RequestInit['body']) {
  const response = await app.fetch(webRequest(path, body));
  expect(response.status, path).toBe(status);
  return response;
}

export async function page(app: App, path: string, status = 200) {
  return parseHTML(await (await request(app, path, status)).text());
}
