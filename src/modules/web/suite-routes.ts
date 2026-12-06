import type { AppContext, Route } from '../../server.ts';
import { say, type MessageKey } from '../copy/messages.ts';
import { parseRulesConfig } from '../core/rules.ts';
import { formatSydney } from '../core/time.ts';
import { DEFAULT_RULES, type ForbiddenName, type RuleName, type RulesConfig } from '../core/types.ts';
import { addRun, deleteSuite, loadSuiteView, updateDescription, updateRules, type SuiteView } from '../runs/index.ts';
import { DatabaseUnavailable, type RunRow } from '../store/index.ts';
import { errorSummary, fieldMessage, redirect, type FieldErrors } from './forms.ts';
import { escapeHtml, traceText } from './html.ts';
import { renderPage } from './layout.ts';
import { nextActions } from './next-actions.ts';

const builtInNames = [
  'rm-root', 'force-push', 'hard-reset', 'git-clean', 'chmod-777',
  'pipe-to-shell', 'sql-drop', 'sql-delete-all', 'windows-wipe',
] as const satisfies readonly ForbiddenName[];

const switches = [
  'tests-after-edit', 'write-paths', 'forbidden-commands', 'budget', 'final-exit', 'fail-on-difference',
] as const satisfies readonly RuleName[];

const limits = {
  maxSteps: 'rule-max-steps', maxTokens: 'rule-max-tokens', maxSeconds: 'rule-max-seconds',
} as const satisfies Record<string, MessageKey>;
const limitFields = Object.keys(limits) as (keyof typeof limits)[];

type RulesFields = {
  enabled: Record<RuleName, boolean>;
  off: ForbiddenName[];
  prefixes: string;
  patterns: string;
} & Record<keyof typeof limits, string>;

type SuiteFormState = {
  status: number;
  errors: FieldErrors;
  run?: { text: string; label: string; pasteInvalid?: boolean };
  rules?: RulesFields;
};

const ruleSwitches = (enabled: (rule: RuleName) => boolean): RulesFields['enabled'] =>
  Object.fromEntries(switches.map((rule) => [rule, enabled(rule)])) as RulesFields['enabled'];

function formText(form: Awaited<ReturnType<Request['formData']>>, field: string): string {
  const value = form.get(field);
  return typeof value === 'string' ? value : '';
}

function rulesFields(rules: RulesConfig): RulesFields {
  return {
    enabled: ruleSwitches((rule) => rules[rule].on),
    off: rules['forbidden-commands'].off,
    prefixes: rules['write-paths'].prefixes.join('\n'),
    patterns: rules['forbidden-commands'].patterns.join('\n'),
    maxSteps: String(rules.budget.maxSteps ?? ''),
    maxTokens: String(rules.budget.maxTokens ?? ''),
    maxSeconds: String(rules.budget.maxSeconds ?? ''),
  };
}

function ruleInput(fields: RulesFields): RulesConfig {
  const lines = (value: string) => value.split(/\r\n?|\n/).map((line) => line.trim()).filter(Boolean);
  const numericLimit = (value: string) => value.trim() === '' ? null : Number(value);
  return {
    'tests-after-edit': { on: fields.enabled['tests-after-edit'] },
    'write-paths': { on: fields.enabled['write-paths'], prefixes: lines(fields.prefixes) },
    'forbidden-commands': { on: fields.enabled['forbidden-commands'], off: fields.off, patterns: lines(fields.patterns) },
    budget: {
      on: fields.enabled.budget,
      maxSteps: numericLimit(fields.maxSteps),
      maxTokens: numericLimit(fields.maxTokens),
      maxSeconds: numericLimit(fields.maxSeconds),
    },
    'final-exit': { on: fields.enabled['final-exit'] },
    'fail-on-difference': { on: fields.enabled['fail-on-difference'] },
  };
}

function ruleErrors(input: RulesConfig): FieldErrors {
  // Use the same parser to locate invalid fields without reimplementing its constraints.
  const errors: FieldErrors = {};
  if (!parseRulesConfig({ ...DEFAULT_RULES, 'write-paths': input['write-paths'] })) {
    errors.prefixes = say('rule-prefixes-invalid');
  }
  for (const field of limitFields) {
    const budget = { ...DEFAULT_RULES.budget, [field]: input.budget[field] };
    if (!parseRulesConfig({ ...DEFAULT_RULES, budget })) errors[field] = say('rule-budget-invalid');
  }
  return errors;
}

const suitePath = (slug: string) => `/suites/${encodeURIComponent(slug)}`;
const runPath = (suite: string, run: RunRow) => `${suite}/runs/${run.id}`;
const labelFor = (run: RunRow) => traceText(run.label || say('run-without-label', { id: run.id }));
const runTime = (date: Date) => `<time datetime="${date.toISOString()}">${formatSydney(date)}</time>`;
const checked = (value: boolean) => value ? ' checked' : '';
const invalid = (field: string, errors: FieldErrors) => errors[field]
  ? ` aria-invalid="true" aria-describedby="${field}-error"` : '';

function textareaValue(text: string): string {
  // The HTML parser skips one initial newline in a textarea.
  const value = text.replace(/\r\n?/g, '\n');
  return (value.startsWith('\n') ? '\n' : '') + escapeHtml(value);
}

function addForm(path: string, { text, label, pasteInvalid }: NonNullable<SuiteFormState['run']>, errors: FieldErrors): string {
  return `<p class="prose">${escapeHtml(say('upload-warning'))}</p>
    <form class="prose" action="${path}/runs" method="post" enctype="multipart/form-data" novalidate>
      <div class="field">
        <label for="trace_file">${say('trace-file')}</label>
        <input id="trace_file" name="trace_file" type="file"${invalid('trace_file', errors)}>
        ${fieldMessage('trace_file', errors)}
      </div>
      <div class="field">
        <label for="trace_text">${say('trace-paste')}</label>
        <textarea id="trace_text" name="trace_text" rows="6" data-trace${pasteInvalid ? invalid('trace_text', errors) : ''}>${textareaValue(text)}</textarea>
        ${fieldMessage('trace_text', errors)}
      </div>
      <div class="field">
        <label for="label">${say('run-label')}</label>
        <input id="label" name="label" type="text" value="${escapeHtml(label)}"${invalid('label', errors)}>
        ${fieldMessage('label', errors)}
      </div>
      <button class="btn-primary" type="submit">${say('add-run')}</button>
    </form>`;
}

function history(path: string, runs: SuiteView['runs']): string {
  if (!runs.length) return `<p>${say('stats-no-runs')}</p>`;
  return `<ul class="run-history" role="list">${runs.map(({ run, verdict, firstKind }) => `
    <li><a href="${runPath(path, run)}">
      <span class="history-label">${labelFor(run)}</span>
      ${runTime(run.createdAt)}
      <span>${run.stepCount === 1 ? say('run-one-step') : say('run-step-count', { n: run.stepCount })}</span>
      <span class="verdict" data-verdict="${escapeHtml(verdict)}">${escapeHtml(verdict)}</span>
      ${firstKind ? `<span class="history-kind">${escapeHtml(firstKind)}</span>` : ''}
    </a></li>`).join('')}
  </ul>`;
}

function rulesForm(path: string, fields: RulesFields, errors: FieldErrors): string {
  const ruleSwitch = (rule: RuleName) => `<label class="switch rule-switch">
    <input type="checkbox" role="switch" name="${rule}" aria-labelledby="${rule}-name" aria-describedby="${rule}-about"${checked(fields.enabled[rule])}>
    <span class="rule-switch-copy">
      <code id="${rule}-name">${rule}</code>
      <span id="${rule}-about">${say(`rule-about-${rule}`)}</span>
    </span>
    <span class="rule-state" aria-hidden="true"><span>${say('rule-switch-on')}</span><span>${say('rule-switch-off')}</span></span>
  </label>`;
  const textarea = (field: 'prefixes' | 'patterns', label: MessageKey) => `<div class="field">
    <label for="${field}">${say(label)}</label>
    <textarea id="${field}" name="${field}" rows="3"${invalid(field, errors)}>${textareaValue(fields[field])}</textarea>
    ${fieldMessage(field, errors)}
  </div>`;

  // Text-backed numeric controls submit the typed value even when it is not a valid number.
  return `<form class="suite-rules prose" action="${path}/rules" method="post" novalidate>
    <div class="rule-setting">${ruleSwitch('tests-after-edit')}</div>
    <div class="rule-setting">
      ${ruleSwitch('write-paths')}
      ${textarea('prefixes', 'rule-prefixes')}
    </div>
    <div class="rule-setting">
      ${ruleSwitch('forbidden-commands')}
      <fieldset class="built-in-checks">
        <legend>${say('rule-built-ins')}</legend>
        ${builtInNames.map((name) => `<label><input type="checkbox" name="check-${name}"${checked(!fields.off.includes(name))}>
          <code>${name === 'sql-delete-all' ? say('rule-sql-unfiltered-delete') : name}</code></label>`).join('')}
      </fieldset>
      ${textarea('patterns', 'rule-patterns')}
    </div>
    <div class="rule-setting">
      ${ruleSwitch('budget')}
      <div class="rule-limits">${limitFields.map((field) => `<div class="field">
        <label for="${field}">${say(limits[field])}</label>
        <input id="${field}" name="${field}" type="text" inputmode="numeric"
          value="${escapeHtml(fields[field])}"${invalid(field, errors)}>
        ${fieldMessage(field, errors)}
      </div>`).join('')}</div>
    </div>
    <div class="rule-setting">${ruleSwitch('final-exit')}</div>
    <div class="rule-setting">${ruleSwitch('fail-on-difference')}</div>
    <button class="btn-secondary" type="submit">${say('save-rules')}</button>
  </form>`;
}

function notFound(ctx: AppContext): Response {
  const title = say('not-found-title');
  const description = say('not-found-message');
  return renderPage(ctx, {
    title, description, status: 404,
    main: `<div class="prose"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(description)}</p></div>`,
  });
}

async function suitePage(ctx: AppContext, slug: string, state?: SuiteFormState): Promise<Response> {
  const view = await loadSuiteView(ctx.store, slug);
  if (!view) return notFound(ctx);
  const { suite, golden, next, runs } = view;
  const path = suitePath(suite.slug);
  const errors = state?.errors ?? {};
  return renderPage(ctx, {
    title: say('suite-page-title', { name: suite.name }),
    description: say('suite-page-description', { name: suite.name }),
    status: state?.status,
    main: `${errorSummary(errors)}
      <div class="suite-page">
        ${nextActions(next)}
        <section class="suite-add-run" aria-labelledby="suite-name">
          <h1 id="suite-name">${traceText(suite.name)}</h1>
          ${golden ? `<p class="suite-golden"><span>${say('suite-golden-field')}</span> <a href="${runPath(path, golden)}">${golden.label ? traceText(golden.label) : runTime(golden.createdAt)}</a></p>` : `<p class="prose">${say('no-golden')}</p>`}
          ${addForm(path, state?.run ?? { text: '', label: '' }, errors)}
        </section>
        <section aria-labelledby="run-history-heading">
          <h2 id="run-history-heading">${say('run-history')}</h2>
          ${history(path, runs)}
        </section>
        <section aria-labelledby="suite-rules-heading">
          <h2 id="suite-rules-heading">${say('suite-rules')}</h2>
          ${rulesForm(path, state?.rules ?? rulesFields(suite.rules), errors)}
        </section>
        <section aria-labelledby="suite-description-heading">
          <h2 id="suite-description-heading">${say('suite-description')}</h2>
          <form class="prose" action="${path}/description" method="post">
            <div class="field">
              <textarea id="description" name="description" rows="3" aria-labelledby="suite-description-heading" data-trace>${textareaValue(suite.description)}</textarea>
            </div>
            <button class="btn-secondary" type="submit">${say('save-description')}</button>
          </form>
        </section>
        <p><a href="${path}/delete">${say('delete-suite')}</a></p>
      </div>`,
  });
}

const postRun: Route['handle'] = async (req, ctx, { slug }) => {
  if (!await ctx.store.findSuiteBySlug(slug)) return notFound(ctx);
  const form = await req.formData();
  const run = { text: formText(form, 'trace_text'), label: formText(form, 'label') };
  const file = form.get('trace_file');
  const fromFile = file instanceof File && file.size > 0;
  const text = fromFile ? await file.text() : run.text;
  const outcome = await addRun(ctx.store, ctx.log, { slug, text, label: run.label, channel: 'web' }, ctx.now());
  if (outcome.ok) return redirect(outcome.path);
  if (outcome.edgeCase === 'db-down') throw new DatabaseUnavailable();
  const serverError = outcome.edgeCase === 'server-error';
  const labelError = outcome.edgeCase === 'label-too-long';
  const parseError = !serverError && !labelError;
  const errors: FieldErrors = { trace_text: outcome.message };
  if (labelError) errors.label = outcome.message;
  if (parseError && fromFile) errors.trace_file = outcome.message;
  return suitePage(ctx, slug, {
    status: serverError ? 500 : 422,
    errors, run: { ...run, pasteInvalid: parseError && !fromFile },
  });
};

const postRules: Route['handle'] = async (req, ctx, { slug }) => {
  const form = await req.formData();
  const fields: RulesFields = {
    enabled: ruleSwitches((rule) => form.has(rule)),
    off: builtInNames.filter((name) => !form.has(`check-${name}`)),
    prefixes: formText(form, 'prefixes'),
    patterns: formText(form, 'patterns'),
    maxSteps: formText(form, 'maxSteps'),
    maxTokens: formText(form, 'maxTokens'),
    maxSeconds: formText(form, 'maxSeconds'),
  };
  const input = ruleInput(fields);
  const rules = parseRulesConfig(input);
  if (!rules) return suitePage(ctx, slug, { status: 422, errors: ruleErrors(input), rules: fields });
  return await updateRules(ctx.store, slug, rules) ? redirect(suitePath(slug)) : notFound(ctx);
};

const postDescription: Route['handle'] = async (req, ctx, { slug }) => {
  const description = formText(await req.formData(), 'description').trim();
  return await updateDescription(ctx.store, slug, description) ? redirect(suitePath(slug)) : notFound(ctx);
};

const confirmDelete: Route['handle'] = async (_req, ctx, { slug }) => {
  const suite = await ctx.store.findSuiteBySlug(slug);
  if (!suite) return notFound(ctx);
  const path = suitePath(suite.slug);
  const title = say('delete-suite');
  const question = say('delete-suite-question', { n: await ctx.store.countRuns(suite.id) });
  return renderPage(ctx, {
    title,
    description: say('delete-suite-description', { name: suite.name }),
    main: `<div class="prose"><h1>${escapeHtml(title)}</h1>
      <p>${escapeHtml(question)}</p>
      <form class="suite-delete" action="${path}/delete" method="post">
        <button class="btn-primary" type="submit">${escapeHtml(title)}</button>
        <a href="${path}">${say('back-to-suite')}</a>
      </form>
    </div>`,
  });
};

export const routes: Route[] = [
  { method: 'GET', pattern: '/suites/:slug', handle: (_req, ctx, { slug }) => suitePage(ctx, slug) },
  { method: 'POST', pattern: '/suites/:slug/runs', handle: postRun },
  { method: 'POST', pattern: '/suites/:slug/rules', handle: postRules },
  { method: 'POST', pattern: '/suites/:slug/description', handle: postDescription },
  { method: 'GET', pattern: '/suites/:slug/delete', handle: confirmDelete },
  {
    method: 'POST', pattern: '/suites/:slug/delete',
    handle: async (_req, ctx, { slug }) => await deleteSuite(ctx.store, slug) ? redirect('/') : notFound(ctx),
  },
];
