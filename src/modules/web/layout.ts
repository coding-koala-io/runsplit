import type { AppContext } from '../../server.ts';
import type { Config } from '../config/index.ts';
import { say } from '../copy/messages.ts';
import { escapeHtml, trademarkNames } from './html.ts';
import { fontHrefs } from './static.ts';

const fontPreloads = fontHrefs.map((href) =>
  `<link rel="preload" href="${href}" as="font" type="font/woff2" crossorigin>`
).join('\n');

const textBreaks = [
  'address, article, aside, blockquote, br, details, dialog, div, dl, dt, dd',
  'fieldset, figure, figcaption, footer, form, h1, h2, h3, h4, h5, h6, header, hr',
  'li, main, menu, nav, ol, p, pre, search, section, summary, ul',
  'caption, table, tr, td, th',
].join(', ');

function productText(html: string): string {
  const publicHtml = new HTMLRewriter()
    .on('[data-trace], script, style, template', { element(element) { element.replace(' '); } })
    .on(textBreaks, {
      element(element) {
        element.before('\n');
        element.after('\n');
      },
    })
    .transform(html);
  const text: string[] = [];
  new HTMLRewriter().onDocument({ text(chunk) { text.push(chunk.text); } }).transform(publicHtml);
  return text.join('').replace(/&(?:nbsp|#(\d{1,7})|#x([\da-f]{1,6}));/gi, (entity, decimal, hex) => {
    if (!decimal && !hex) return ' ';
    const code = decimal ? Number(decimal) : parseInt(hex, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
}

function trademarkFooter(title: string, description: string, main: string): string {
  const names = trademarkNames(`${title} ${description} ${productText(main)}`);
  if (names.length === 0) return '';
  const last = names.pop()!;
  const joined = names.length ? `${names.join(', ')} and ${last}` : last;
  return `<p>${escapeHtml(say('trademark-footer', { names: joined }))}</p>`;
}

export function contactLink(config: Config, options: { subject?: string; text?: string } = {}): string {
  const address = encodeURIComponent(config.contactEmail).replaceAll('%40', '@');
  const subject = options.subject ? `?subject=${encodeURIComponent(options.subject)}` : '';
  return `<a href="mailto:${escapeHtml(address)}${subject}">${escapeHtml(options.text ?? config.contactEmail)}</a>`;
}

export function renderPage(
  _ctx: AppContext,
  { title, description, main, status = 200 }: {
    title: string;
    description: string;
    main: string;
    status?: number;
  },
): Response {
  const product = say('product-name');
  return new Response(`<!doctype html>
<html lang="en-AU">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}">
  ${fontPreloads}
  <link rel="stylesheet" href="/static/tokens.css">
  <link rel="stylesheet" href="/static/app.css">
  <script src="/static/app.js"></script>
</head>
<body>
  <a class="skip-link" href="#main-content">${say('skip-to-content')}</a>
  <header class="site-header">
    <div class="container">
      <a class="site-brand" href="/">${product}</a>
    </div>
  </header>
  <main class="container" id="main-content" tabindex="-1">${main}</main>
  <footer class="site-footer">
    <div class="container">
      <p>${say('product-footer')}</p>
      ${trademarkFooter(title, description, main)}
      <div class="footer-controls">
        <a href="/privacy">${say('privacy-title')}</a>
        <a href="/terms">${say('terms-title')}</a>
        <button type="button" class="btn-secondary" data-theme-switch
          data-system="${say('theme-system')}" data-light="${say('theme-light')}"
          data-dark="${say('theme-dark')}" hidden>${say('theme-system')}</button>
      </div>
    </div>
  </footer>
</body>
</html>`, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}
