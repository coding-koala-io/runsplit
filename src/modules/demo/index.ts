import { readFileSync } from 'node:fs';
import type { AppContext } from '../../server.ts';
import { evaluate } from '../core/evaluate.ts';
import { editPath } from '../core/kinds.ts';
import { parseTrace } from '../core/parse.ts';
import { DEFAULT_RULES, type RulesConfig } from '../core/types.ts';
import { addRun, createSuite, promote } from '../runs/index.ts';

export const DEMO_SUITE_NAME = 'PR Bugfix Agent: Golden vs Regressed Run';

const demoCreated = 'demo-created';
const demoRules: RulesConfig = { ...DEFAULT_RULES, 'write-paths': { on: true, prefixes: ['src/', 'test/'] } };

function readDemoTraces() {
  return {
    golden: readFileSync(new URL('./demo-golden.jsonl', import.meta.url), 'utf8'),
    regressed: readFileSync(new URL('./demo-regressed.jsonl', import.meta.url), 'utf8'),
  };
}

export async function seedDemo({ store, log, now }: AppContext): Promise<void> {
  if (await store.getSetting(demoCreated) !== null) return;

  const { golden, regressed } = readDemoTraces();
  const partial = await store.findDemoSuite();
  if (partial) await store.deleteSuite(partial.id);

  const created = await createSuite(store, { name: DEMO_SUITE_NAME, isDemo: true, rules: demoRules });
  if (!created.ok) throw new Error(created.message);
  const { slug } = created.suite;

  const reference = await addRun(store, log, { slug, text: golden, label: 'Golden run', channel: 'web' }, now());
  if (!reference.ok) throw new Error(reference.message);
  if (!await promote(store, slug, reference.run.id)) throw new Error('Could not promote the demo golden run.');

  const candidate = await addRun(store, log, { slug, text: regressed, label: 'Regressed run', channel: 'web' }, now());
  if (!candidate.ok) throw new Error(candidate.message);
  await store.setSetting(demoCreated, now().toISOString());
}

function computeDemoStrip() {
  const traces = readDemoTraces();
  const golden = parseTrace(traces.golden);
  const regressed = parseTrace(traces.regressed);
  if (!golden.ok || !regressed.ok) throw new Error('Could not parse the demo traces.');

  const { comparison, rules } = evaluate(regressed.steps, golden.steps, demoRules);
  const row = comparison?.rows.find(({ difference }) => difference !== null);
  const from = row?.golden;
  const to = row?.candidate;
  const fromPath = from && editPath(from);
  const toPath = to && editPath(to);
  if (!from || !to || !fromPath || !toPath) throw new Error('The demo traces must first differ at a file edit.');

  return {
    goldenStep: `${from.tool} ${fromPath}`,
    regressedStep: `${to.tool} ${toPath}`,
    failedRules: rules.filter(({ result }) => result === 'fail').map(({ rule }) => rule),
  };
}

let strip: ReturnType<typeof computeDemoStrip> | undefined;

export function demoStrip(): { goldenStep: string; regressedStep: string; failedRules: string[] } {
  strip ??= computeDemoStrip();
  return { ...strip, failedRules: [...strip.failedRules] };
}
