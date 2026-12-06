import type { Store } from './index.ts';

export async function dropKnownTables(store: Store): Promise<void> {
  await store.queryText(`
    DROP TABLE IF EXISTS suites, runs, steps, settings, waitlist, usage, schema_migrations
  `);
}

export function appliedMigrations(store: Store): Promise<Record<string, unknown>[]> {
  return store.queryText('SELECT version, applied_at FROM schema_migrations ORDER BY version');
}

export async function storedWaitlistEntry(store: Store, email: string): Promise<Record<string, unknown> | null> {
  const [row] = await store.queryText('SELECT news, joined_at FROM waitlist WHERE email = $1', [email]);
  return row ?? null;
}

const quoteIdentifier = (name: string): string => `"${name.replaceAll('"', '""')}"`;

export async function searchEveryPublicColumn(store: Store, needle: string): Promise<{ table: string; column: string }[]> {
  const columns = await store.queryText(`
    SELECT c.table_name, c.column_name
    FROM information_schema.columns c
    JOIN information_schema.tables t USING (table_catalog, table_schema, table_name)
    WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
    ORDER BY c.table_name, c.ordinal_position
  `);

  const tables = new Map<string, string[]>();
  for (const row of columns) {
    const table = String(row.table_name);
    const names = tables.get(table) ?? [];
    names.push(String(row.column_name));
    tables.set(table, names);
  }

  const matches: { table: string; column: string }[] = [];
  for (const [table, names] of tables) {
    const values = names.map((column) => `src.${quoteIdentifier(column)}::text`).join(', ');
    const rows = await store.queryText(`
      SELECT DISTINCT cells.position::integer AS position
      FROM public.${quoteIdentifier(table)} src
      CROSS JOIN LATERAL unnest(ARRAY[${values}]) WITH ORDINALITY AS cells(value, position)
      WHERE strpos(cells.value, $1) > 0
      ORDER BY position
    `, [needle]);
    for (const { position } of rows) matches.push({ table, column: names[Number(position) - 1] });
  }
  return matches;
}
