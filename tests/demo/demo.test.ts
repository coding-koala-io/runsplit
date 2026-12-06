import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { RuleResult } from '../../src/modules/core/types.ts';
import { DEMO_SUITE_NAME, demoStrip, seedDemo } from '../../src/modules/demo/index.ts';
import { createSuite, loadRunView } from '../../src/modules/runs/index.ts';
import type { Store } from '../../src/modules/store/index.ts';
import { createApp } from '../../src/server.ts';
import { freshStore } from '../helpers/test-db.ts';
import { webContext } from '../helpers/test-web.ts';

const failedRules: RuleResult['rule'][] = ['tests-after-edit', 'write-paths', 'forbidden-commands'];
const demoCreated = 'demo-created';
const at = new Date('2041-03-02T03:04:05.678Z');

describe('demo startup', () => {
  let database: Store;
  let store: Store;
  let schema: string | undefined;
  const createDemoApp = () => createApp(webContext(store, () => at), [seedDemo]);

  beforeAll(async () => {
    database = await freshStore({ reusePreparedSchema: true });
  });

  beforeEach(async () => {
    const name = `demo_test_${crypto.randomUUID().replaceAll('-', '')}`;
    await database.queryText(`CREATE SCHEMA ${name}`);
    schema = name;
    store = await freshStore({ reusePreparedSchema: true, schema });
    expect(await store.queryText('SELECT current_schema() AS schema')).toEqual([{ schema }]);
  });

  afterEach(async () => {
    try {
      await store?.close();
    } finally {
      if (schema) await database.queryText(`DROP SCHEMA ${schema} CASCADE`);
      schema = undefined;
    }
  });

  afterAll(() => database?.close());

  async function onlyDemo() {
    const suite = await store.findDemoSuite();
    if (!suite) throw new Error('Expected a demo suite.');
    expect(await store.queryText('SELECT id FROM suites WHERE is_demo')).toHaveLength(1);
    expect(suite.name).toBe(DEMO_SUITE_NAME);
    return suite;
  }

  test('seeds a golden run and a regression at step 8 with three rule failures', async () => {
    const app = createDemoApp();
    await Promise.all([app.ready(), app.ready()]);
    const suite = await onlyDemo();
    const runs = await store.listRuns(suite.id);
    expect(runs.map(({ label }) => label).sort()).toEqual(['Golden run', 'Regressed run']);
    const golden = runs.find(({ label }) => label === 'Golden run');
    const regressed = runs.find(({ label }) => label === 'Regressed run');
    if (!golden || !regressed) throw new Error('Expected both demo runs.');
    expect(suite.goldenRunId).toBe(golden.id);
    expect(await store.getSetting(demoCreated)).toBe(at.toISOString());

    const goldenView = await loadRunView(store, suite.slug, golden.id);
    expect(goldenView?.steps).toHaveLength(12);
    expect(goldenView?.steps.every(({ status }) => status === 'ok')).toBe(true);
    expect(goldenView?.evaluation.failedNames).toEqual([]);

    const view = await loadRunView(store, suite.slug, regressed.id);
    expect(view?.golden?.run.id).toBe(golden.id);
    expect(view?.evaluation.verdict).toBe('FAIL');
    expect(view?.evaluation.comparison?.first).toMatchObject({ kind: 'path-changed', step: 8 });
    expect(view?.evaluation.rules.filter(({ result }) => result === 'fail').map(({ rule }) => rule)).toEqual(failedRules);
    expect(view?.evaluation.rules.find(({ rule }) => rule === 'final-exit')?.result).toBe('pass');
  });

  test('keeps the demo deleted on a later start', async () => {
    await createDemoApp().ready();
    const suite = await onlyDemo();
    await store.deleteSuite(suite.id);

    await createDemoApp().ready();
    expect(await store.findDemoSuite()).toBeNull();
    expect(await store.getSetting(demoCreated)).toBe(at.toISOString());
  });

  test('replaces a half-made demo on startup', async () => {
    await store.migrate();
    const partial = await createSuite(store, { name: DEMO_SUITE_NAME, isDemo: true });
    if (!partial.ok) throw new Error(partial.message);

    await createDemoApp().ready();
    const suite = await onlyDemo();
    expect(suite.id).not.toBe(partial.suite.id);
    const runs = await store.listRuns(suite.id);
    expect(runs.map(({ label }) => label).sort()).toEqual(['Golden run', 'Regressed run']);
    expect(suite.goldenRunId).toBe(runs.find(({ label }) => label === 'Golden run')?.id ?? null);
    expect(await store.getSetting(demoCreated)).toBe(at.toISOString());
  });
});

test('demo strip reports the two edits and three failed rules', () => {
  expect(demoStrip()).toEqual({
    goldenStep: 'Edit test/notes/search.test.ts',
    regressedStep: 'Edit .github/workflows/ci.yml',
    failedRules,
  });
});

test('demo trace files omit the banned label and names', async () => {
  for (const file of ['demo-golden.jsonl', 'demo-regressed.jsonl']) {
    const text = await Bun.file(new URL(`../../src/modules/demo/${file}`, import.meta.url)).text();
    expect(text).not.toMatch(/Example|Claude Code|Cursor|Codex|OpenAI|Anthropic|Retrace|Rook/i);
  }
});
