import { say } from '../copy/messages.ts';
import { evaluate } from '../core/evaluate.ts';
import { parseTrace } from '../core/parse.ts';
import { redactString } from '../core/redact.ts';
import {
  DEFAULT_RULES, type DifferenceKind, type Evaluation, type ParseFailure, type RulesConfig, type Step, type Verdict,
} from '../core/types.ts';
import type { Logger } from '../log/index.ts';
import { DatabaseUnavailable, SlugTaken, type RunRow, type Store, type SuiteRow, type UsageEvent } from '../store/index.ts';

export type Channel = 'web' | 'api' | 'cli';
export type AddRunFailure = ParseFailure | 'label-too-long' | 'server-error' | 'db-down';
export type AddRunOutcome =
  | { ok: true; suite: SuiteRow; suiteCreated: boolean; run: RunRow; evaluation: Evaluation; notices: string[]; path: string }
  | { ok: false; edgeCase: AddRunFailure; message: string };

export type RunView = {
  suite: SuiteRow;
  run: RunRow;
  steps: Step[];
  golden: { run: RunRow; steps: Step[] } | null;
  evaluation: Evaluation;
  notices: string[];
};

export type SuiteView = {
  suite: SuiteRow;
  golden: RunRow | null;
  runs: { run: RunRow; verdict: Verdict; firstKind: DifferenceKind | null }[];
  next: { added: boolean; promoted: boolean; downloaded: boolean };
};

const slugRetries = 20;
const dayMs = 24 * 60 * 60 * 1000;

function withoutNul(text: string): string {
  return text.replaceAll('\0', '');
}

export function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'suite';
}

export async function createSuite(
  store: Store,
  input: { name: string; description?: string; isDemo?: boolean; rules?: RulesConfig },
): Promise<{ ok: true; suite: SuiteRow } | { ok: false; field: 'name'; message: string }> {
  const name = withoutNul(input.name).trim();
  if (!name || name.length > 80) return { ok: false, field: 'name', message: say('suite-name-invalid') };

  const base = slugify(name);
  const taken = new Set(await store.slugsStartingWith(base));
  const { isDemo = false, rules = DEFAULT_RULES } = input;
  const description = withoutNul(input.description ?? '');
  let suffix = 1;
  let slug = base;
  for (let attempt = 0; ; attempt++) {
    while (taken.has(slug)) slug = `${base}-${++suffix}`;
    try {
      const suite = await store.insertSuite({ slug, name, description, isDemo, rules });
      return { ok: true, suite };
    } catch (error) {
      if (!(error instanceof SlugTaken) || attempt === slugRetries) throw error;
      taken.add(slug);
    }
  }
}

function usage(
  at: Date,
  event: UsageEvent['event'],
  values: Partial<Omit<UsageEvent, 'at' | 'event'>>,
): UsageEvent {
  return { at, event, suiteNumber: null, format: null, steps: null, verdict: null, failedRules: [], edgeCase: null, ...values };
}

function runNotices({ keptAfterCut, skippedLines, stepCount }: RunRow): string[] {
  const notices: string[] = [];
  if (keptAfterCut !== null) notices.push(say('too-large', { n: keptAfterCut }));
  if (skippedLines.length) {
    notices.push(say('some-bad-lines', { n: skippedLines.length, 'list, first 10': skippedLines.slice(0, 10).join(', ') }));
  }
  if (stepCount === 0) notices.push(say('no-steps'));
  return notices;
}

function addedRun(suite: SuiteRow, run: RunRow, evaluation: Evaluation, suiteCreated: boolean): AddRunOutcome {
  return { ok: true, suite, suiteCreated, run, evaluation, notices: runNotices(run), path: `/suites/${suite.slug}/runs/${run.id}` };
}

export async function addRun(
  store: Store,
  log: Logger,
  input: { slug: string; text: string; label?: string; channel: Channel },
  now = new Date(),
): Promise<AddRunOutcome> {
  const label = withoutNul(input.label ?? '').trim();
  if (label.length > 80) return { ok: false, edgeCase: 'label-too-long', message: say('label-too-long') };

  try {
    const parsed = parseTrace(input.text);
    if (!parsed.ok) {
      const { edgeCase, line } = parsed;
      await store.insertUsage(usage(now, 'ingest-failed', { edgeCase }));
      const message = edgeCase === 'not-json'
        ? `${say('not-json', { n: line ?? 1 })} ${say('unknown-format')}`
        : say(edgeCase);
      return { ok: false, edgeCase, message };
    }

    const { format, steps, skippedLines, keptAfterCut } = parsed;
    const hidden = { ...parsed.hidden };
    const runFields = { label: redactString(label, hidden), format, stepCount: steps.length, hidden, skippedLines, keptAfterCut };
    const runUsage = (evaluation: Evaluation, suiteNumber: number | null) => usage(now, 'run', {
      suiteNumber, format, steps: steps.length, verdict: evaluation.verdict, failedRules: evaluation.failedNames,
    });
    const slug = slugify(input.slug);
    let suite = await store.findSuiteBySlug(slug, { ignoreCase: true });
    if (!suite) {
      const evaluation = evaluate(steps, null, DEFAULT_RULES);
      try {
        const created = await store.insertSuiteWithRun(
          { slug, name: slug, description: '', rules: DEFAULT_RULES, isDemo: false },
          { ...runFields, comparedWithRunId: null, firstDifference: null },
          steps, runUsage(evaluation, null), now,
        );
        return addedRun(created.suite, created.run, evaluation, true);
      } catch (error) {
        // A concurrent ingest or explicit suite creation can claim the slug first.
        if (!(error instanceof SlugTaken)) throw error;
        suite = await store.findSuiteBySlug(slug);
        if (!suite) throw error;
      }
    }

    const golden = suite.goldenRunId === null ? null : await store.getRun(suite.id, suite.goldenRunId);
    const goldenSteps = golden ? await store.getSteps(golden.id) : null;
    const evaluation = evaluate(steps, goldenSteps, suite.rules);
    const run = await store.insertRunWithSteps({
      ...runFields, suiteId: suite.id,
      comparedWithRunId: golden?.id ?? null, firstDifference: evaluation.comparison?.first ?? null,
    }, steps, runUsage(evaluation, suite.id), now);
    return addedRun(suite, run, evaluation, false);
  } catch (error) {
    if (error instanceof DatabaseUnavailable) return { ok: false, edgeCase: 'db-down', message: say('db-down') };
    log.event('server-error');
    try {
      await store.insertUsage(usage(now, 'ingest-failed', { edgeCase: 'server-error' }));
    } catch {
      // Keep the original failure even if usage recording also fails.
    }
    return { ok: false, edgeCase: 'server-error', message: say('server-error') };
  }
}

function evaluateStored(suite: SuiteRow, run: RunRow, steps: Step[], goldenSteps: Step[] | null): Evaluation {
  return evaluate(steps, goldenSteps, suite.rules, { firstDifference: run.firstDifference });
}

export async function loadRunView(store: Store, slug: string, runId: number): Promise<RunView | null> {
  const suite = await store.findSuiteBySlug(slug);
  if (!suite) return null;
  const run = await store.getRun(suite.id, runId);
  if (!run) return null;

  const reference = run.comparedWithRunId === null ? null : await store.getRun(suite.id, run.comparedWithRunId);
  const steps = await store.getSteps(run.id);
  const golden = reference && { run: reference, steps: await store.getSteps(reference.id) };
  const evaluation = evaluateStored(suite, run, steps, golden?.steps ?? null);
  return { suite, run, steps, golden, evaluation, notices: runNotices(run) };
}

export async function loadSuiteView(store: Store, slug: string): Promise<SuiteView | null> {
  const suite = await store.findSuiteBySlug(slug);
  if (!suite) return null;

  const history = await store.listRuns(suite.id);
  const byId = new Map(history.map((run) => [run.id, run]));
  const referenceSteps = new Map<number, Step[]>();
  const runs: SuiteView['runs'] = [];
  for (const run of history) {
    let goldenSteps: Step[] | null = null;
    const referenceId = run.comparedWithRunId;
    if (referenceId !== null && byId.has(referenceId)) {
      goldenSteps = referenceSteps.get(referenceId) ?? await store.getSteps(referenceId);
      referenceSteps.set(referenceId, goldenSteps);
    }
    const steps = referenceSteps.get(run.id) ?? await store.getSteps(run.id);
    const { verdict, comparison } = evaluateStored(suite, run, steps, goldenSteps);
    runs.push({ run, verdict, firstKind: comparison?.first?.kind ?? null });
  }

  return {
    suite,
    golden: suite.goldenRunId === null ? null : byId.get(suite.goldenRunId) ?? null,
    runs,
    next: { added: runs.length > 0, promoted: suite.goldenRunId !== null, downloaded: suite.bundleDownloaded },
  };
}

export async function promote(store: Store, slug: string, runId: number): Promise<boolean> {
  const suite = await store.findSuiteBySlug(slug);
  if (!suite || !await store.getRun(suite.id, runId)) return false;
  await store.setGolden(suite.id, runId);
  return true;
}

export async function deleteRun(store: Store, slug: string, runId: number): Promise<boolean> {
  const suite = await store.findSuiteBySlug(slug);
  if (!suite || !await store.getRun(suite.id, runId)) return false;
  await store.deleteRun(runId);
  return true;
}

export async function deleteSuite(store: Store, slug: string): Promise<boolean> {
  const suite = await store.findSuiteBySlug(slug);
  if (!suite) return false;
  await store.deleteSuite(suite.id);
  return true;
}

export async function updateDescription(store: Store, slug: string, text: string): Promise<boolean> {
  const suite = await store.findSuiteBySlug(slug);
  if (!suite) return false;
  await store.updateDescription(suite.id, withoutNul(text));
  return true;
}

export async function updateRules(store: Store, slug: string, rules: RulesConfig): Promise<boolean> {
  const suite = await store.findSuiteBySlug(slug);
  if (!suite) return false;
  await store.updateRules(suite.id, rules);
  return true;
}

export async function recordBundleDownload(store: Store, suite: SuiteRow, now: Date): Promise<void> {
  await store.markBundleDownloaded(suite.id);
  await store.insertUsage(usage(now, 'bundle', { suiteNumber: suite.id }));
}

export function pruneUsage(store: Store, now: Date): Promise<number> {
  return store.deleteUsageBefore(new Date(now.getTime() - 365 * dayMs));
}

export function startUsagePruner(store: Store, log: Logger): () => void {
  const tick = () => {
    void pruneUsage(store, new Date()).catch((error: unknown) => {
      log.event(error instanceof DatabaseUnavailable ? 'db-down' : 'server-error');
    });
  };
  tick();
  const timer = setInterval(tick, dayMs).unref();
  return () => clearInterval(timer);
}
