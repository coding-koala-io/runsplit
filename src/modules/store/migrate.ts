import { readdir } from 'node:fs/promises';

const directory = new URL('./migrations/', import.meta.url);
const lock = 5250;

export async function migrate(sql: Bun.SQL): Promise<void> {
  const files = (await readdir(directory)).flatMap((file) => {
    const match = /^(\d+)_.+\.sql$/.exec(file);
    return match ? [{ file, version: Number(match[1]) }] : [];
  }).sort((a, b) => a.version - b.version);

  await sql.begin(async (transaction) => {
    await transaction`SELECT pg_advisory_xact_lock(${lock}::bigint)`;
    await transaction`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version integer PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `;
  });

  for (const { file, version } of files) {
    const source = await Bun.file(new URL(file, directory)).text();
    await sql.begin(async (transaction) => {
      await transaction`SELECT pg_advisory_xact_lock(${lock}::bigint)`;
      const [applied] = await transaction`SELECT version FROM schema_migrations WHERE version = ${version}`;
      if (applied) return;

      await transaction.unsafe(source);
      await transaction`INSERT INTO schema_migrations (version) VALUES (${version})`;
    });
  }
}
