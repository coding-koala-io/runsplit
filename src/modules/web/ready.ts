import type { AppContext } from '../../server.ts';
import { DatabaseUnavailable } from '../store/index.ts';

export function createReady(ctx: AppContext, startup: Array<(ctx: AppContext) => Promise<void>>) {
  let pending: Promise<void> | undefined;
  return function ready(): Promise<void> {
    pending ??= Promise.resolve().then(async () => {
      await ctx.store.migrate();
      for (const step of startup) await step(ctx);
    }).catch((error: unknown) => {
      pending = undefined;
      ctx.log.event(error instanceof DatabaseUnavailable ? 'db-down' : 'server-error');
      throw error;
    });
    return pending;
  };
}
