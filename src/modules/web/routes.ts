import type { Route } from '../../server.ts';
import { routes as apiRoutes } from './api-routes.ts';
import { routes as frontRoutes } from './front-routes.ts';
import { routes as legalRoutes } from './legal-pages.ts';
import { routes as runRoutes } from './run-routes.ts';
import { routes as suiteRoutes } from './suite-routes.ts';

const routes = [...frontRoutes, ...suiteRoutes, ...runRoutes, ...apiRoutes, ...legalRoutes];

export function matchRoute(method: string, path: string): { route: Route; params: Record<string, string> } | undefined {
  let parts: string[];
  try {
    parts = path.split('/').map((part) => decodeURIComponent(part));
  } catch {
    return;
  }

  for (const route of routes) {
    if (route.method !== method) continue;
    const pattern = route.pattern.split('/');
    if (pattern.length !== parts.length) continue;
    if (!pattern.every((part, i) => part.startsWith(':') ? parts[i] !== '' : part === parts[i])) continue;

    const params = Object.fromEntries(pattern.flatMap((part, i) =>
      part.startsWith(':') ? [[part.slice(1), parts[i]]] : []
    ));
    return { route, params };
  }
}
