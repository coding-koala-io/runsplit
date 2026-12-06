import type { AppContext, Route } from '../../server.ts';
import { makeBundle } from '../bundle/index.ts';
import { fill, hiddenLine, say } from '../copy/messages.ts';
import { editPath, shellCommand, stepKind } from '../core/kinds.ts';
import type { AlignedRow, Difference, Evaluation, MessageRef, Step } from '../core/types.ts';
import { deleteRun, loadRunView, promote, recordBundleDownload, type RunView } from '../runs/index.ts';
import { redirect } from './forms.ts';
import { escapeHtml, traceText } from './html.ts';
import { renderPage } from './layout.ts';
import { nextActions } from './next-actions.ts';

const runRoute = '/suites/:slug/runs/:runId';
const suitePath = (slug: string) => `/suites/${encodeURIComponent(slug)}`;
const runPath = (slug: string, id: number) => `${suitePath(slug)}/runs/${id}`;
function parseId(value: string): number | null {
  const id = Number(value);
  return /^\d+$/.test(value) && id > 0 && id <= 2_147_483_647 ? id : null;
}
const verdictCopy = { PASS: 'run-pass', FAIL: 'run-fail', NO_GOLDEN: 'run-no-comparison' } as const;

type Side = Difference['side'];
const stepId = (side: Side, index: number) => `step-${side === 'golden' ? 'g' : 'c'}-${index}`;
const differenceKind = (difference: Difference) => say(`run-kind-${difference.kind}`);
const reasonHtml = ({ key, params }: MessageRef) => fill(key, params, (value) => traceText(value), escapeHtml);

function notFound(ctx: AppContext): Response {
  const title = say('not-found-title');
  const description = say('not-found-message');
  return renderPage(ctx, {
    title, description, status: 404,
    main: `<div class="prose"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(description)}</p></div>`,
  });
}

function ruleFindings(evaluation: Evaluation) {
  const summary: string[] = [];
  const byStep = new Map<number, string[]>();
  for (const { rule, result, findings, notRecorded } of evaluation.rules) {
    const label = `<code class="callout-label">${escapeHtml(rule)}</code>`;
    if (result === 'fail') {
      for (const { step, message } of findings) {
        const finding = `${label} ${reasonHtml(message)}`;
        if (step === null) {
          summary.push(`<span>${finding}</span>`);
        } else {
          const callout = `<p class="callout run-rule-finding">${finding}</p>`;
          const existing = byStep.get(step);
          if (existing) existing.push(callout);
          else byStep.set(step, [callout]);
        }
      }
    }
    for (const unit of notRecorded) {
      summary.push(`<span>${escapeHtml(say('report-not-recorded', { unit, note: say('not-recorded') }))}</span>`);
    }
  }
  return { summary, byStep };
}

function firstDifference(first: Difference, crossTrackPath: string): string {
  const kind = differenceKind(first);
  const label = first.side === 'golden'
    ? say('run-first-golden-difference', { step: say('run-golden-step', { n: first.step }), kind })
    : say('first-difference', { n: first.step, kind });
  const target = `#${stepId(first.side, first.step)}`;
  const reason = reasonHtml(first.message);
  return `<section class="sheet first-difference" data-side="${first.side}">
    <h2>${escapeHtml(label)}</h2>
    <p><a class="run-step-link" href="${target}">${reason}</a>
      <a class="run-cross-track-link" href="${crossTrackPath}${target}">${reason}</a></p>
  </section>`;
}

const changedLabel = `<span class="run-changed-label">${say('run-changed')}</span>`;

function argumentSummary(step: Step, difference: Difference | null): string {
  const path = editPath(step);
  const command = shellCommand(step);
  const isEdit = stepKind(step) === 'edit';
  let entries: [string, unknown][];
  if (path !== undefined && (difference?.kind === 'path-changed' || isEdit)) {
    entries = [['path', path]];
  } else if (!isEdit && command !== undefined) {
    entries = [['command', typeof step.args.command === 'string' ? step.args.command : step.args.cmd]];
  } else {
    entries = Object.entries(step.args);
  }

  const changed = new Set(difference?.fields);
  if (difference?.kind === 'path-changed') changed.add('path');
  for (const field of changed) {
    if (!entries.some(([key]) => key === field)) entries.push([field, undefined]);
  }

  return entries.map(([key, value]) => {
    const isChanged = changed.has(key);
    const text = typeof value === 'string' && !isChanged ? value : JSON.stringify(value);
    const content = `${traceText(key)}: ${text === undefined ? escapeHtml(say('not-recorded')) : traceText(text)}`;
    return isChanged ? `<span><span class="run-changed-value">${content}</span> ${changedLabel}</span>` : `<span>${content}</span>`;
  }).join(' ');
}

function stepCell(
  side: Side, step: Step | null, difference: Difference | null, findings: Map<number, string[]>,
): string {
  const cellClass = `run-cell run-cell--${side}`;
  if (!step) return `<div class="${cellClass} run-gap"><p>${say('run-no-step')}</p></div>`;

  const number = { n: step.index };
  const label = say(side === 'golden' ? 'run-golden-step' : 'run-candidate-step', number);
  const tool = traceText(step.tool, 'code');
  const toolChanged = difference?.kind === 'tool-changed';
  const outputRedactions = step.output?.match(/\[(?:secret|email|phone) hidden\]/g);
  return `<div class="${cellClass}" id="${stepId(side, step.index)}" tabindex="-1" role="group" aria-label="${escapeHtml(label)}">
    <div class="step-row">
      <span class="run-step-number" aria-hidden="true">${traceText(step.index)}</span>
      <div>
        <span class="step-tool${toolChanged ? ' run-changed-value' : ''}">${tool}</span>${toolChanged ? ` ${changedLabel}` : ''}
        <div class="run-arguments">${argumentSummary(step, difference)}</div>
        ${outputRedactions ? `<div class="run-arguments">${traceText(outputRedactions.join(' '))}</div>` : ''}
        ${difference?.side === side ? `<p class="callout run-row-difference"><code class="callout-label">${escapeHtml(differenceKind(difference))}</code> ${reasonHtml(difference.message)}</p>` : ''}
        ${side === 'candidate' ? findings.get(step.index)?.join('') ?? '' : ''}
      </div>
    </div>
  </div>`;
}

function runTracks(view: RunView, byStep: Map<number, string[]>): string {
  const { comparison } = view.evaluation;
  const first = comparison?.first ?? null;
  const rows: AlignedRow[] = comparison?.rows ?? view.steps.map((candidate) => ({ golden: null, candidate, difference: null }));
  const paired = view.golden !== null;
  const fork = first ? rows.findIndex((row) => row.difference === first || row[first.side]?.index === first.step) : -1;
  const markup = rows.map((row, index) => {
    const difference = row.difference ?? (index === fork ? first : null);
    return `<div class="run-row${index === fork ? ' run-fork' : ''}">
      ${paired ? stepCell('golden', row.golden, difference, byStep) : ''}
      ${stepCell('candidate', row.candidate, difference, byStep)}
    </div>`;
  });

  const start = fork < 0 ? (view.golden ? rows.length : 0) : fork;
  const joined = start ? `<div class="run-together${fork >= 0 ? ' run-draw' : ''}">${markup.slice(0, start).join('')}</div>` : '';
  const noReference = first?.side === 'golden' && fork < 0;
  return `<div class="run-tracks${paired ? ' run-paired' : ''}">
    ${paired ? `<fieldset class="run-tabs">
      <legend class="visually-hidden">${say('run-show-trace')}</legend>
      <label><input id="run-tab-golden" type="radio" name="run-track" autocomplete="off"${first?.side === 'golden' ? ' checked' : ''}> ${say('suite-golden')}</label>
      <label><input id="run-tab-candidate" type="radio" name="run-track" autocomplete="off"${first?.side !== 'golden' ? ' checked' : ''}> ${say('run-this')}</label>
    </fieldset>` : ''}
    <div class="run-track-headings">
      ${paired ? `<h2>${say('suite-golden')}</h2>` : ''}
      <h2>${say('run-this')}</h2>
    </div>
    ${first && !view.golden ? `<p class="notice"${noReference ? ` id="${stepId('golden', first.step)}" tabindex="-1"` : ''}>${say('run-reference-removed')}</p>` : ''}
    ${joined}${markup.slice(start).join('')}
  </div>`;
}

function renderRun(ctx: AppContext, view: RunView, firstDifferenceVisit: boolean): Response {
  const { suite, run, evaluation, notices } = view;
  const { verdict, comparison } = evaluation;
  const { summary, byStep } = ruleFindings(evaluation);
  const path = runPath(suite.slug, run.id);
  const isGolden = suite.goldenRunId === run.id;
  const hasGolden = suite.goldenRunId !== null;
  const verdictText = !hasGolden && verdict === 'NO_GOLDEN' ? say('no-golden') : say(verdictCopy[verdict]);
  const goldenGuidance = !hasGolden && verdict !== 'NO_GOLDEN' ? ` ${say('no-golden')}` : '';
  // A different URL loads the radios with the cited side selected before the browser follows the fragment.
  const crossTrackPath = firstDifferenceVisit ? path : `${path}?first-difference`;
  const params = { name: suite.name, id: run.id };
  return renderPage(ctx, {
    title: say('run-page-title', params),
    description: say('run-page-description'),
    main: `<div class="run-page">
      <h1 class="visually-hidden">${fill('run-page-heading', params, (value) => traceText(value), escapeHtml)}</h1>
      ${comparison?.first ? firstDifference(comparison.first, crossTrackPath) : ''}
      ${nextActions({ added: true, promoted: hasGolden, downloaded: suite.bundleDownloaded })}
      <div class="run-status prose">
        <p class="run-verdict"><strong class="verdict" data-verdict="${verdict}">${verdict}</strong> ${verdictText}${goldenGuidance}</p>
        ${summary.length ? `<p class="run-findings-summary">${summary.join(' ')}</p>` : ''}
        <p class="run-hidden notice"><span>${escapeHtml(hiddenLine(run.hidden))}</span> <span>${say('redaction-warning')}</span></p>
        ${notices.map((notice) => `<p class="notice">${escapeHtml(notice)}</p>`).join('')}
      </div>
      ${runTracks(view, byStep)}
      <div class="run-actions">
        ${isGolden ? `<p>${say('run-is-golden')}</p>` : `<form method="post" action="${path}/promote"><button class="btn-primary" type="submit">${say('run-promote')}</button></form>`}
        <form method="post" action="${path}/delete"><button class="btn-secondary" type="submit">${say('run-delete')}</button></form>
        ${hasGolden ? `<a class="btn-secondary" href="${path}/bundle.zip">${say('run-download-bundle')}</a>` : `<p class="notice">${say('run-bundle-needs-golden')}</p>`}
      </div>
      <div class="prose">
        <p class="notice">${say('comparison-warning')}</p>
        <details class="run-how">
          <summary>${say('run-how-title')}</summary>
          <p>${say('run-how-description')}</p>
        </details>
      </div>
    </div>`,
  });
}

const showRun: Route['handle'] = async (req, ctx, { slug, runId }) => {
  const id = parseId(runId);
  const view = id === null ? null : await loadRunView(ctx.store, slug, id);
  return view ? renderRun(ctx, view, new URL(req.url).searchParams.has('first-difference')) : notFound(ctx);
};

const downloadBundle: Route['handle'] = async (req, ctx, { slug, runId }) => {
  const id = parseId(runId);
  const { store } = ctx;
  const view = id === null ? null : await loadRunView(store, slug, id);
  if (!view) return notFound(ctx);
  const { suite, run, steps } = view;

  const goldenId = suite.goldenRunId;
  if (goldenId === null) return redirect(runPath(suite.slug, run.id));

  // The comparison on the page keeps its historical reference. The bundle uses the suite's current golden.
  const loadedGolden = goldenId === run.id ? { run, steps } : view.golden?.run.id === goldenId ? view.golden : null;
  const golden = loadedGolden?.run ?? await store.getRun(suite.id, goldenId);
  if (!golden) return redirect(runPath(suite.slug, run.id));
  const goldenSteps = loadedGolden?.steps ?? await store.getSteps(golden.id);
  const now = ctx.now();
  const { filename, bytes } = await makeBundle({
    slug: suite.slug, date: now, suiteName: suite.name, rules: suite.rules,
    golden: { label: golden.label, createdAt: golden.createdAt, steps: goldenSteps },
    candidate: { label: run.label, createdAt: run.createdAt, steps, hidden: run.hidden },
  });
  if (req.method !== 'HEAD') await recordBundleDownload(store, suite, now);
  return new Response(new Uint8Array(bytes), { headers: {
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="${filename}"`,
  } });
};

export const routes: Route[] = [
  { method: 'GET', pattern: runRoute, handle: showRun },
  { method: 'POST', pattern: `${runRoute}/promote`, handle: async (_req, ctx, { slug, runId }) => {
    const id = parseId(runId);
    return id !== null && await promote(ctx.store, slug, id) ? redirect(runPath(slug, id)) : notFound(ctx);
  } },
  { method: 'POST', pattern: `${runRoute}/delete`, handle: async (_req, ctx, { slug, runId }) => {
    const id = parseId(runId);
    return id !== null && await deleteRun(ctx.store, slug, id) ? redirect(suitePath(slug)) : notFound(ctx);
  } },
  { method: 'GET', pattern: `${runRoute}/bundle.zip`, handle: downloadBundle },
];
