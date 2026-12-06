import { afterAll, beforeAll, expect, test } from 'bun:test';
import { runGateCli } from '../../src/gate.ts';
import { loadRunView, loadSuiteView, type SuiteView } from '../../src/modules/runs/index.ts';
import type { Store } from '../../src/modules/store/index.ts';
import { createApp } from '../../src/server.ts';
import { freshStore } from '../helpers/test-db.ts';
import { webContext, webRequest } from '../helpers/test-web.ts';
import { fixtureText } from '../helpers/trace-fixtures.ts';

const prefix = `web-three-ways-${crypto.randomUUID()}`;
let store: Store;
let ctx: ReturnType<typeof webContext>;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  store = await freshStore({ reusePreparedSchema: true });
  ctx = webContext(store, () => new Date());
  app = createApp(ctx);
  await app.ready();
});
afterAll(async () => {
  if (!store) return;
  try {
    for (const slug of await store.slugsStartingWith(prefix)) {
      const suite = await store.findSuiteBySlug(slug);
      if (!suite) continue;
      await store.deleteSuite(suite.id);
      await store.queryText('DELETE FROM usage WHERE suite_number = $1', [suite.id]);
    }
  } finally {
    await store.close();
  }
});

async function cli(slug: string, file: string, label: string) {
  const lines: string[] = [];
  const exit = await runGateCli([slug, file, '--label', label], {
    store, log: ctx.log, out: (line) => lines.push(line), readFile: async (path) => fixtureText(path),
  });
  return { lines, exit };
}

async function storedRun(entry: SuiteView['runs'][number]) {
  return { steps: await store.getSteps(entry.run.id), hidden: entry.run.hidden, verdict: entry.verdict };
}

test('the web form, API and CLI store the same steps, hidden counts and verdict', async () => {
  const create = await app.fetch(webRequest('/api/suites', JSON.stringify({ name: prefix })));
  expect(create.status).toBe(201);

  const file = 'marker-tracegate.jsonl';
  const trace = fixtureText(file);
  const form = new FormData();
  form.set('trace_text', trace);
  form.set('label', 'Web');
  const web = await app.fetch(webRequest(`/suites/${prefix}/runs`, form));
  expect(web.status).toBe(303);
  const api = await app.fetch(webRequest(`/api/suites/${prefix}/runs?label=API`, trace));
  expect(api.status).toBe(201);
  const body = await api.json() as { run_id: number; hidden: unknown; verdict: unknown };
  const gate = await cli(prefix, file, 'CLI');

  const view = await loadSuiteView(store, prefix);
  expect(view?.runs).toHaveLength(3);
  const byLabel = new Map(view!.runs.map((entry) => [entry.run.label, entry]));
  const webRun = byLabel.get('Web')!;
  const apiRun = byLabel.get('API')!;
  const cliRun = byLabel.get('CLI')!;
  expect(web.headers.get('location')).toBe(`/suites/${prefix}/runs/${webRun.run.id}`);
  expect(body.run_id).toBe(apiRun.run.id);
  const expected = await storedRun(webRun);
  expect(expected.steps.length).toBeGreaterThan(0);
  expect(expected.hidden).toEqual({ secrets: 1, emails: 1, phones: 1 });
  expect(await storedRun(apiRun)).toEqual(expected);
  expect(await storedRun(cliRun)).toEqual(expected);
  expect(body.hidden).toEqual(expected.hidden);
  expect(body.verdict).toBe(expected.verdict);
  expect(gate.lines[0]).toBe(expected.verdict);
  expect(gate.exit).toBe(expected.verdict === 'FAIL' ? 1 : 0);
});

test('big.jsonl is stored with 5,000 steps and reports the exact cut notice', async () => {
  const slug = `${prefix}-big`;
  const gate = await cli(slug, 'big.jsonl', 'Large run');
  const notice = 'This trace was too large to keep whole. We kept the first 5000 steps.';
  expect(gate.lines).toContain(notice);
  const suite = await store.findSuiteBySlug(slug);
  const [run] = await store.listRuns(suite!.id);
  expect(run.stepCount).toBe(5000);
  expect(run.keptAfterCut).toBe(5000);
  const view = await loadRunView(store, slug, run.id);
  expect(view?.steps).toHaveLength(5000);
  expect(view?.notices).toContain(notice);
});
