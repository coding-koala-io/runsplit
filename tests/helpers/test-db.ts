import { databaseName } from '../../integrity/tests.ts';
import { openStore, type Store } from '../../src/modules/store/index.ts';
import { dropKnownTables, searchEveryPublicColumn } from '../../src/modules/store/test-support.ts';

export function testDatabaseUrl(): string {
  const url = process.env.TRACEGATE_TEST_DATABASE_URL?.trim() ?? '';
  if (url && (!/^postgres(?:ql)?:\/\//i.test(url) || !databaseName(url)?.endsWith('_test'))) {
    throw new Error('TRACEGATE_TEST_DATABASE_URL must name a PostgreSQL database ending in _test.');
  }
  return url;
}

export async function freshStore(options?: Parameters<typeof openStore>[1] & {
  reusePreparedSchema?: boolean;
  schema?: string;
}): Promise<Store> {
  let url = testDatabaseUrl();
  if (!url) throw new Error('Set TRACEGATE_TEST_DATABASE_URL to run database tests.');
  if (options?.schema) {
    const scopedUrl = new URL(url);
    scopedUrl.searchParams.set('search_path', options.schema);
    url = scopedUrl.toString();
  }

  const store = openStore(url);
  if (options?.reusePreparedSchema) return store;
  try {
    await dropKnownTables(store);
    await store.migrate();
    if (!options?.fault) return store;
  } catch (error) {
    await store.close();
    throw error;
  }
  await store.close();
  return openStore(url, options);
}

export const searchEveryColumn = searchEveryPublicColumn;
