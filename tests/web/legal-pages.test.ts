import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { createApp, type AppContext } from '../../src/server.ts';
import type { Store } from '../../src/modules/store/index.ts';

const record = readFileSync(new URL('../../integrity/product/legal-pages.md', import.meta.url), 'utf8');
const contactEmail = 'hello@codingkoala.io';
const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

function recordedText(path: '/privacy' | '/terms', date: string): string[] {
  const [, privacy, terms] = record.split(/^## \/(?:privacy|terms)\r?$/gm);
  const section = path === '/privacy' ? privacy : terms;
  return section.trim().split(/\r?\n\s*\r?\n/).flatMap((block) => {
    const lines = block.split(/\r?\n/);
    const paragraph = lines.filter((line) => !line.startsWith('- ')).join(' ');
    const items = lines.filter((line) => line.startsWith('- ')).map((line) => line.slice(2));
    return [paragraph, ...items].filter(Boolean).map((text) =>
      squash(text.replace(/^# /, '').replaceAll('**', '').replaceAll('{date}', date)));
  });
}

test.each(['2026-12-06', '2027-01-31'])('renders the recorded legal copy with date %s', async (legalUpdated) => {
  const ctx: AppContext = {
    store: { async migrate() {} } as Store,
    config: { port: 5250, databaseUrl: '', contactEmail, hostingCountries: '', legalUpdated },
    log: { event() {} },
    now: () => new Date(0),
  };
  const app = createApp(ctx);

  for (const [path, title, contacts] of [['/privacy', 'Privacy', 2], ['/terms', 'Terms of use', 1]] as const) {
    const response = await app.fetch(new Request(`http://127.0.0.1:5250${path}`));
    expect(response.status).toBe(200);
    const { document } = parseHTML(await response.text());
    expect(document.title).toBe(title);
    const blocks = Array.from(document.querySelectorAll('main h1, main p, main li'),
      (element: { textContent: string | null }) => squash(element.textContent ?? ''));
    expect(blocks).toEqual(recordedText(path, legalUpdated));
    const time = document.querySelector('main > article.prose > h1 + p.legal-updated > time');
    expect(time?.getAttribute('datetime')).toBe(legalUpdated);
    expect(time?.textContent).toBe(legalUpdated);
    expect(document.querySelector('main')?.textContent).not.toMatch(/[\[\]{}]/);

    const links = document.querySelectorAll('main a');
    expect(links).toHaveLength(contacts);
    for (const link of links) {
      expect(link.getAttribute('href')).toBe(`mailto:${contactEmail}`);
      expect(link.textContent).toBe(contactEmail);
    }
    expect(document.querySelectorAll('footer p')).toHaveLength(1);
    expect(document.querySelector('footer')?.textContent).not.toContain('are trademarks');
    if (path === '/terms') {
      const list = document.querySelector('main p + ul');
      expect(list?.previousElementSibling?.textContent).toEndWith('In short:');
      expect(list?.children).toHaveLength(2);
    }
  }
});
