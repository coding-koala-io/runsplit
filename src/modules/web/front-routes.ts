import type { AppContext, Route } from '../../server.ts';
import { say } from '../copy/messages.ts';
import { DEMO_SUITE_NAME, demoStrip } from '../demo/index.ts';
import { createSuite } from '../runs/index.ts';
import { errorSummary, fieldMessage, redirect, type FieldErrors } from './forms.ts';
import { escapeHtml, traceText } from './html.ts';
import { contactLink, renderPage } from './layout.ts';

type FrontState = {
  status?: number;
  errors?: FieldErrors;
  name?: string;
};

const suitePath = (slug: string) => `/suites/${encodeURIComponent(slug)}`;

function formText(form: Awaited<ReturnType<Request['formData']>>, field: string): string {
  const value = form.get(field);
  return typeof value === 'string' ? value : '';
}

function demoPreview(): string {
  const { goldenStep, regressedStep, failedRules } = demoStrip();
  const stepNumber = `<span class="step-number">${traceText(8)}</span>`;
  return `<div class="front-demo">
    <div class="sheet">
      <p class="front-demo-caption">${say('front-golden')}</p>
      <div class="step-row front-demo-step">${stepNumber}${traceText(goldenStep, 'code')}</div>
    </div>
    <div class="sheet">
      <p class="front-demo-caption">${say('run-this')} <span class="callout-label">${say('front-path-changed')}</span></p>
      <div class="step-row front-demo-step front-demo-changed">${stepNumber}${traceText(regressedStep, 'code')}</div>
    </div>
    <div class="sheet">
      <p class="front-demo-caption callout-label">${say('front-failed-rules', { n: failedRules.length })}</p>
      <ul class="front-demo-rules">${failedRules.map((rule) => `<li>${traceText(rule, 'code')}</li>`).join('')}</ul>
    </div>
  </div>`;
}

async function frontPage(ctx: AppContext, state: FrontState = {}): Promise<Response> {
  const { config } = ctx;
  const { status, errors = {}, name = '' } = state;
  const demo = await ctx.store.findDemoSuite();
  const demoLink = demo
    ? `<a class="front-demo-link" href="${escapeHtml(suitePath(demo.slug))}" title="${escapeHtml(DEMO_SUITE_NAME)}">${say('front-open-demo')}</a>`
    : '';
  const subLine = say('front-sub-line');
  return renderPage(ctx, {
    title: say('front-title'),
    description: subLine,
    status,
    main: `${errorSummary(errors)}
      <h1>${say('front-headline')}</h1>
      <p class="front-sub-line prose">${escapeHtml(subLine)}</p>
      ${demoPreview()}
      <div class="front-main-action">
        <form class="front-create" method="post" action="/suites" novalidate>
          <div class="field">
            <label for="name">${say('front-suite-name')}</label>
            <input id="name" name="name" value="${escapeHtml(name)}"${errors.name ? ' aria-invalid="true" aria-describedby="name-error"' : ''}>
            ${fieldMessage('name', errors)}
          </div>
          <button class="btn-primary" type="submit">${say('front-create-suite')}</button>
        </form>
        ${demoLink}
      </div>
      <div class="front-pricing prose">
        <p>${say('front-price-free')}</p>
        <p>${say('front-price-pro')}</p>
        <p>${escapeHtml(say('front-pro-plan'))}</p>
        <p class="front-waitlist">${contactLink(config, {
          subject: say('waitlist-subject'),
          text: say('waitlist-link', { contact: config.contactEmail }),
        })}</p>
      </div>
      <p class="front-story">${say('front-story')}</p>`,
  });
}

export const routes: Route[] = [
  { method: 'GET', pattern: '/', handle: (_req, ctx) => frontPage(ctx) },
  {
    method: 'POST',
    pattern: '/suites',
    async handle(req, ctx) {
      const name = formText(await req.formData(), 'name');
      const result = await createSuite(ctx.store, { name });
      if (result.ok) return redirect(suitePath(result.suite.slug));
      return frontPage(ctx, { status: 422, name, errors: { [result.field]: result.message } });
    },
  },
];
