import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import { say } from '../../src/modules/copy/messages.ts';
import { MAX_JSON_BYTES } from '../../src/modules/core/parse.ts';
import { promote } from '../../src/modules/runs/index.ts';
import { DatabaseUnavailable, type Store } from '../../src/modules/store/index.ts';
import { createApp } from '../../src/server.ts';
import { freshStore } from '../helpers/test-db.ts';
import { origin, webContext, webRequest } from '../helpers/test-web.ts';
import { fixtureText } from '../helpers/trace-fixtures.ts';

const at = new Date('2041-01-03T03:04:00Z');
const reference = fixtureText('pair-path.golden.jsonl');
type RunResponse = {
  run_id: number;
  verdict: string;
  first_difference: unknown;
  rules: unknown[];
  hidden: unknown;
  url: string;
  note?: string;
};
let store: Store;
let app: ReturnType<typeof createApp>;
let slug: string;

beforeAll(async () => {
  store = await freshStore({ reusePreparedSchema: true });
  app = createApp(webContext(store, () => at));
  await app.ready();
});
beforeEach(() => { slug = `web-api-${crypto.randomUUID()}`; });
afterEach(async () => {
  if (!store) return;
  for (const owned of await store.slugsStartingWith(slug)) {
    const suite = await store.findSuiteBySlug(owned);
    if (suite) await store.deleteSuite(suite.id);
  }
  await store.queryText('DELETE FROM usage WHERE at = $1', [at]);
});
afterAll(() => store?.close());

const create = (json: string) => webRequest('/api/suites', json, { 'Content-Type': 'application/json' });
const add = (trace: string, label = '') => webRequest(`/api/suites/${slug}/runs?label=${encodeURIComponent(label)}`, trace, {
  'Content-Type': 'application/octet-stream',
});

test('help is plain text, lists endpoints and includes the exact upload warning', async () => {
  const response = await app.fetch(webRequest('/api'));
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toStartWith('text/plain');
  const text = await response.text();
  for (const line of ['GET /api', 'POST /api/suites', 'POST /api/suites/:slug/runs', say('upload-warning')]) {
    expect(text).toContain(line);
  }
});

test('creates suites with absolute URLs and disambiguates duplicate names', async () => {
  for (const expectedSlug of [slug, `${slug}-2`]) {
    const response = await app.fetch(create(JSON.stringify({ name: slug, description: 'API suite' })));
    expect(response.status).toBe(201);
    expect(response.headers.get('content-type')).toStartWith('application/json');
    expect(await response.json()).toEqual({ slug: expectedSlug, url: `${origin}/suites/${expectedSlug}` });
    expect((await store.findSuiteBySlug(expectedSlug))?.description).toBe('API suite');
  }
});

test('returns field messages for invalid suite JSON and invalid names', async () => {
  for (const body of ['{', 'null', '[]', '{"name":"valid","description":42}']) {
    const response = await app.fetch(create(body));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid-json', message: say('api-invalid-json') });
  }
  for (const name of ['', ' ', 'x'.repeat(81), 42, undefined]) {
    const response = await app.fetch(create(JSON.stringify({ name })));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid-name', message: say('suite-name-invalid') });
  }
});

test('detects trace format from content and adds the unknown-slug note once', async () => {
  const response = await app.fetch(add(reference, 'Reference <3'));
  expect(response.status).toBe(201);
  const body = await response.json() as RunResponse;
  expect(body).toEqual({
    run_id: expect.any(Number), verdict: 'NO_GOLDEN', first_difference: null,
    rules: [
      { name: 'tests-after-edit', result: 'pass', reason: '' },
      { name: 'write-paths', result: 'off', reason: '' },
      { name: 'forbidden-commands', result: 'pass', reason: '' },
      { name: 'budget', result: 'off', reason: '' },
      { name: 'final-exit', result: 'pass', reason: '' },
    ],
    hidden: { secrets: 0, emails: 0, phones: 0 },
    url: `${origin}/suites/${slug}/runs/${body.run_id}`,
    note: `Created suite ${slug} with default rules.`,
  });
  const suite = await store.findSuiteBySlug(slug);
  expect((await store.getRun(suite!.id, body.run_id))?.label).toBe('Reference <3');
  expect(await promote(store, slug, body.run_id)).toBe(true);

  const compared = await app.fetch(add(fixtureText('pair-path.candidate.jsonl')));
  expect(compared.status).toBe(201);
  const candidate = await compared.json() as RunResponse;
  expect(candidate.verdict).toBe('FAIL');
  expect(candidate.note).toBeUndefined();
  expect(candidate.first_difference).toEqual({
    kind: 'path-changed', step: 6, side: 'candidate', fields: [],
    reason: 'Step 6: the agent worked on src/b.ts instead of src/a.ts.',
  });
  expect(candidate.url).toBe(`${origin}/suites/${slug}/runs/${candidate.run_id}`);
});

test('returns the pass reason and joins reasons for multiple findings', async () => {
  const trace = JSON.stringify({ tool: 'Bash', args: { command: 'bun test' }, status: 'error' }) + '\n' +
    JSON.stringify({ tool: 'Read', args: { path: 'notes.md' }, status: 'error' });
  const response = await app.fetch(add(trace));
  expect(response.status).toBe(201);
  const body = await response.json() as { rules: unknown[] };
  expect(body.rules).toContainEqual({ name: 'tests-after-edit', result: 'pass', reason: say('no-file-edits') });
  expect(body.rules).toContainEqual({ name: 'final-exit', result: 'fail', reason: [
    say('final-exit', { tool: 'Read', n: 2 }), say('final-exit', { tool: 'Bash', n: 1 }),
  ].join(' ') });
});

const inputErrors = [
  ['empty', () => ' \n ', ''],
  ['not-text', () => '\0', ''],
  ['not-json', () => 'bad JSON', ''],
  ['unknown-format', () => '{"different":true}', ''],
  ['too-large-json', () => `[${' '.repeat(MAX_JSON_BYTES)}]`, ''],
  ['label-too-long', () => reference, 'x'.repeat(81)],
] as const;

test.each(inputErrors)('returns 400 for %s', async (error, trace, label) => {
  const response = await app.fetch(add(trace(), label));
  expect(response.status).toBe(400);
  const message = error === 'not-json' ? `${say('not-json', { n: 1 })} ${say('unknown-format')}` : say(error);
  expect(await response.json()).toEqual({ error, message });
  expect(await store.findSuiteBySlug(slug)).toBeNull();
});

test('returns only the error code for server and database failures', async () => {
  for (const [fault, error, status] of [
    [new Error('Private detail'), 'server-error', 500],
    [new DatabaseUnavailable('Private detail'), 'db-down', 503],
  ] as const) {
    const brokenApp = createApp(webContext({ ...store, insertSuiteWithRun: async () => { throw fault; } }, () => at));
    const response = await brokenApp.fetch(add(reference));
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error });
  }
});
