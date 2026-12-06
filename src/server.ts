import type { Config } from './modules/config/index.ts';
import { say, type MessageKey } from './modules/copy/messages.ts';
import type { Logger } from './modules/log/index.ts';
import { DatabaseUnavailable, type Store } from './modules/store/index.ts';
import { escapeHtml } from './modules/web/html.ts';
import { renderPage } from './modules/web/layout.ts';
import { createReady } from './modules/web/ready.ts';
import { matchRoute } from './modules/web/routes.ts';
import { staticResponse } from './modules/web/static.ts';

export type AppContext = {
  store: Store;
  config: Config;
  log: Logger;
  now: () => Date;
};

export type Route = {
  method: 'GET' | 'POST';
  pattern: string;
  handle: (req: Request, ctx: AppContext, params: Record<string, string>) => Promise<Response>;
};

function messagePage(ctx: AppContext, status: number, titleKey: MessageKey, messageKey: MessageKey): Response {
  const title = say(titleKey);
  const message = say(messageKey);
  return renderPage(ctx, {
    title,
    description: message,
    main: `<div class="prose"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></div>`,
    status,
  });
}

function errorResponse(ctx: AppContext, path: string, kind: 'db-down' | 'server-error'): Response {
  const status = kind === 'db-down' ? 503 : 500;
  if (path === '/api' || path.startsWith('/api/')) return Response.json({ error: kind }, { status });
  return kind === 'db-down'
    ? messagePage(ctx, status, 'db-down-title', 'db-down')
    : messagePage(ctx, status, 'web-error-title', 'web-error-message');
}

export function createApp(ctx: AppContext, startup: Array<(ctx: AppContext) => Promise<void>> = []) {
  const ready = createReady(ctx, startup);

  async function respond(req: Request, path: string): Promise<Response> {
    if (path === '/static' || path.startsWith('/static/')) {
      const asset = req.method === 'GET' || req.method === 'HEAD' ? await staticResponse(path) : undefined;
      return asset ?? messagePage(ctx, 404, 'not-found-title', 'not-found-message');
    }

    try {
      await ready();
    } catch {
      return errorResponse(ctx, path, 'db-down');
    }

    const match = matchRoute(req.method === 'HEAD' ? 'GET' : req.method, path);
    if (!match) return messagePage(ctx, 404, 'not-found-title', 'not-found-message');
    return match.route.handle(req, ctx, match.params);
  }

  async function handleRequest(req: Request): Promise<Response> {
    const path = new URL(req.url).pathname;
    const head = req.method === 'HEAD';
    let response: Response;
    try {
      response = await respond(req, path);
    } catch (error) {
      const kind = error instanceof DatabaseUnavailable ? 'db-down' : 'server-error';
      ctx.log.event(kind);
      response = errorResponse(ctx, path, kind);
    }

    const headers = new Headers(response.headers);
    headers.set('Content-Security-Policy', "default-src 'self'");
    headers.set('X-Content-Type-Options', 'nosniff');
    return new Response(head ? null : response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }

  return { ready, fetch: handleRequest };
}
