import type { AppContext, Route } from '../../server.ts';
import { fill, say, type MessageKey } from '../copy/messages.ts';
import { escapeHtml } from './html.ts';
import { contactLink, renderPage } from './layout.ts';

function paragraph(key: MessageKey, { heading, contact }: { heading?: MessageKey; contact?: string } = {}): string {
  const lead = heading ? `<strong>${escapeHtml(say(heading))}</strong> ` : '';
  const body = fill(key, contact === undefined ? {} : { contact }, html => html, escapeHtml);
  return `<p>${lead}${body}</p>`;
}

function legalPage(ctx: AppContext, page: 'privacy' | 'terms', body: string): Response {
  const title = say(`${page}-title`);
  const date = escapeHtml(ctx.config.legalUpdated);
  const updated = fill('legal-updated', { date: `<time datetime="${date}">${date}</time>` }, html => html, escapeHtml);
  return renderPage(ctx, {
    title,
    description: say(`${page}-description`),
    main: `<article class="prose">
      <h1>${escapeHtml(title)}</h1>
      <p class="legal-updated">${updated}</p>
      ${body}
    </article>`,
  });
}

export const routes: Route[] = [
  {
    method: 'GET',
    pattern: '/privacy',
    async handle(_req, ctx) {
      const contact = contactLink(ctx.config);
      return legalPage(ctx, 'privacy', `
        ${paragraph('privacy-intro')}
        ${paragraph('privacy-machine', { heading: 'privacy-machine-heading' })}
        ${paragraph('privacy-keys', { heading: 'privacy-keys-heading' })}
        ${paragraph('privacy-usage-counts', { heading: 'privacy-usage-heading' })}
        ${paragraph('privacy-email', { heading: 'privacy-email-heading', contact })}
        ${paragraph('privacy-complaints', { heading: 'privacy-complaints-heading', contact })}
        ${paragraph('privacy-changes', { heading: 'privacy-changes-heading' })}
      `);
    },
  },
  {
    method: 'GET',
    pattern: '/terms',
    async handle(_req, ctx) {
      return legalPage(ctx, 'terms', `
        ${paragraph('terms-intro')}
        ${paragraph('terms-licence', { heading: 'terms-licence-heading' })}
        <ul>
          <li>${escapeHtml(say('terms-licence-use'))}</li>
          <li>${escapeHtml(say('terms-licence-future'))}</li>
        </ul>
        ${paragraph('terms-licence-file')}
        ${paragraph('terms-checks', { heading: 'terms-checks-heading' })}
        ${paragraph('terms-script', { heading: 'terms-script-heading' })}
        ${paragraph('terms-traces', { heading: 'terms-traces-heading' })}
        ${paragraph('terms-responsibility', { heading: 'terms-responsibility-heading' })}
        ${paragraph('terms-law', { heading: 'terms-law-heading' })}
        ${paragraph('terms-questions', { contact: contactLink(ctx.config) })}
      `);
    },
  },
];
