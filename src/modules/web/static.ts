const webRoot = new URL('../../web/', import.meta.url);

export const fontHrefs = [
  'source-serif-4-latin.woff2',
  'source-serif-4-latin-ext.woff2',
  'ibm-plex-sans-400-latin.woff2',
  'ibm-plex-sans-500-latin.woff2',
  'ibm-plex-sans-600-latin.woff2',
  'ibm-plex-mono-400-latin.woff2',
  'ibm-plex-mono-500-latin.woff2',
].map((name) => `/static/fonts/${name}`);

const assets = new Map([
  ['/static/tokens.css', 'text/css; charset=utf-8'],
  ['/static/app.css', 'text/css; charset=utf-8'],
  ['/static/app.js', 'text/javascript; charset=utf-8'],
  ...fontHrefs.map((href): [string, string] => [href, 'font/woff2']),
]);

export async function staticResponse(path: string): Promise<Response | undefined> {
  const type = assets.get(path);
  if (!type) return;
  const file = Bun.file(new URL(path.slice('/static/'.length), webRoot));
  if (!await file.exists()) return;
  return new Response(file, {
    headers: {
      'Content-Type': type,
      'Content-Length': String(file.size),
      'Cache-Control': type === 'font/woff2' ? 'public, max-age=86400' : 'no-cache',
    },
  });
}
