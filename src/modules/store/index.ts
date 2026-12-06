import type { Difference, HiddenCounts, InputFormat, RulesConfig, Step, Verdict } from '../core/types.ts';
import { migrate } from './migrate.ts';
import { readStats } from './stats.ts';

export type SuiteRow = {
  id: number;
  slug: string;
  name: string;
  description: string;
  rules: RulesConfig;
  goldenRunId: number | null;
  isDemo: boolean;
  bundleDownloaded: boolean;
  createdAt: Date;
};

export type RunRow = {
  id: number;
  suiteId: number;
  label: string;
  format: InputFormat;
  createdAt: Date;
  stepCount: number;
  hidden: HiddenCounts;
  skippedLines: number[];
  keptAfterCut: number | null;
  comparedWithRunId: number | null;
  firstDifference: Difference | null;
};

export type UsageEvent = {
  at: Date;
  event: 'run' | 'ingest-failed' | 'bundle';
  suiteNumber: number | null;
  format: InputFormat | null;
  steps: number | null;
  verdict: Verdict | null;
  failedRules: string[];
  edgeCase: string | null;
};

export type StatsData = {
  suites: number;
  runsPerSuite: { slug: string; runs: number }[];
  failByDifference: number;
  failByRule: Record<string, number>;
  bundlesPerSuite: { suiteNumber: number; slug: string | null; downloads: number }[];
  runsByFormat: Record<string, number>;
  failedIngests: Record<string, number>;
  waitlistJoins: number;
  totalRuns: number;
};

export class DatabaseUnavailable extends Error {
  override name = 'DatabaseUnavailable';
}

export class SlugTaken extends Error {
  override name = 'SlugTaken';
}

type NewSuite = Pick<SuiteRow, 'slug' | 'name' | 'description' | 'rules' | 'isDemo'>;
type NewRun = Omit<RunRow, 'id' | 'createdAt'>;

export type Store = {
  migrate(): Promise<void>;
  insertSuite(s: NewSuite): Promise<SuiteRow>;
  findSuiteBySlug(slug: string, options?: { ignoreCase?: boolean }): Promise<SuiteRow | null>;
  findDemoSuite(): Promise<SuiteRow | null>;
  slugsStartingWith(base: string): Promise<string[]>;
  updateDescription(id: number, text: string): Promise<void>;
  updateRules(id: number, rules: RulesConfig): Promise<void>;
  setGolden(suiteId: number, runId: number | null): Promise<void>;
  markBundleDownloaded(suiteId: number): Promise<void>;
  deleteSuite(id: number): Promise<void>;
  insertRunWithSteps(run: NewRun, steps: Step[], usage: UsageEvent, at: Date): Promise<RunRow>;
  insertSuiteWithRun(suite: NewSuite, run: Omit<NewRun, 'suiteId'>, steps: Step[], usage: Omit<UsageEvent, 'suiteNumber'>,
    at: Date): Promise<{ suite: SuiteRow; run: RunRow }>;
  listRuns(suiteId: number): Promise<RunRow[]>;
  getRun(suiteId: number, runId: number): Promise<RunRow | null>;
  getSteps(runId: number): Promise<Step[]>;
  countRuns(suiteId: number): Promise<number>;
  deleteRun(runId: number): Promise<void>;
  insertUsage(u: UsageEvent): Promise<void>;
  deleteUsageBefore(cutoff: Date): Promise<number>;
  getSetting(key: string): Promise<string | null>;
  setSetting(key: string, value: string): Promise<void>;
  joinWaitlist(email: string, news: boolean, at: Date): Promise<{ created: boolean }>;
  removeWaitlist(email: string): Promise<boolean>;
  stats(): Promise<StatsData>;
  queryText(sql: string, params?: unknown[]): Promise<Record<string, unknown>[]>; // Tests only.
  close(): Promise<void>;
};

const suiteColumns = `
  id, slug, name, description, rules, golden_run_id AS "goldenRunId",
  is_demo AS "isDemo", bundle_downloaded AS "bundleDownloaded", created_at AS "createdAt"
`;
const runColumns = `
  id, suite_id AS "suiteId", label, format, created_at AS "createdAt",
  step_count AS "stepCount", hidden, skipped_lines AS "skippedLines",
  kept_after_cut AS "keptAfterCut", compared_with_run_id AS "comparedWithRunId",
  first_difference AS "firstDifference"
`;

const connectionErrors = new Set([
  'ERR_POSTGRES_CONNECTION_CLOSED',
  'ERR_POSTGRES_CONNECTION_FAILED',
  'ERR_POSTGRES_CONNECTION_REFUSED',
  'ERR_POSTGRES_CONNECTION_TIMEOUT',
  'ERR_POSTGRES_IDLE_TIMEOUT',
  'ERR_POSTGRES_LIFETIME_TIMEOUT',
  'ERR_POSTGRES_AUTHENTICATION_FAILED_PBKDF2',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EAI_NONAME',
]);

function databaseError(error: unknown): unknown {
  if (error instanceof Bun.SQL.PostgresError) {
    if (error.errno === '23505' && error.constraint === 'suites_slug_key') {
      return new SlugTaken('That suite slug is already taken.');
    }
    if (error.errno && /^(08|28)|^57P03$/.test(error.errno)) {
      return new DatabaseUnavailable('Database unavailable.');
    }
  }
  if (error instanceof Error && 'code' in error && typeof error.code === 'string' &&
      connectionErrors.has(error.code)) {
    return new DatabaseUnavailable('Database unavailable.');
  }
  return error;
}

// JSON.stringify emits escapes for NUL and lone surrogates. Skip escaped backslashes
// so ordinary strings containing a literal escape sequence stay in their original form.
const unsupportedJsonEscape = /(?<!\\)(?:\\\\)*\\u(?:0000|d[89a-f][0-9a-f]{2})/;

type StoredRun = Omit<RunRow, 'firstDifference'> & { firstDifference: Difference | string | null };

function differenceJson(difference: Difference | null): string | null {
  if (difference === null) return null;
  const json = JSON.stringify(difference);
  return unsupportedJsonEscape.test(json) ? JSON.stringify(json) : json;
}

function toRun({ firstDifference, ...run }: StoredRun): RunRow {
  return {
    ...run,
    firstDifference: typeof firstDifference === 'string' ? JSON.parse(firstDifference) : firstDifference,
  };
}

type NullableStepFields = 'exit_code' | 'output' | 'tokens' | 'duration_ms' | 'cwd';
type StepRow = Omit<Step, NullableStepFields | 'args'> & {
  args: Step['args'] | string;
  strings_escaped: boolean;
} & {
  [Key in NullableStepFields]-?: NonNullable<Step[Key]> | null;
};

function storedStep({ index: idx, ...step }: Step) {
  if (!unsupportedJsonEscape.test(JSON.stringify(step))) {
    return { idx, ...step, strings_escaped: false };
  }
  return {
    idx,
    ...step,
    tool: JSON.stringify(step.tool),
    args: JSON.stringify(step.args),
    output: step.output === undefined ? undefined : JSON.stringify(step.output),
    cwd: step.cwd === undefined ? undefined : JSON.stringify(step.cwd),
    strings_escaped: true,
  };
}

function toStep({ strings_escaped, tool, args, exit_code, output, tokens, duration_ms, cwd, ...step }: StepRow): Step {
  return {
    ...step,
    tool: strings_escaped ? JSON.parse(tool) : tool,
    args: typeof args === 'string' ? JSON.parse(args) : args,
    ...(exit_code !== null && { exit_code }),
    ...(output !== null && { output: strings_escaped ? JSON.parse(output) : output }),
    ...(tokens !== null && { tokens }),
    ...(duration_ms !== null && { duration_ms }),
    ...(cwd !== null && { cwd: strings_escaped ? JSON.parse(cwd) : cwd }),
  };
}

async function insertUsage(sql: Bun.SQL, u: UsageEvent): Promise<void> {
  await sql`
    INSERT INTO usage (at, event, suite_number, format, steps, verdict, failed_rules, edge_case)
    VALUES (${u.at}, ${u.event}, ${u.suiteNumber}, ${u.format}, ${u.steps}, ${u.verdict},
      ${sql.array(u.failedRules, 'TEXT')}, ${u.edgeCase})
  `;
}

async function insertSuite(sql: Bun.SQL, suite: NewSuite): Promise<SuiteRow> {
  const [row] = await sql<SuiteRow[]>`
    INSERT INTO suites (slug, name, description, rules, is_demo)
    VALUES (${suite.slug}, ${suite.name}, ${suite.description},
      ${JSON.stringify(suite.rules)}::text::jsonb, ${suite.isDemo})
    RETURNING ${sql.unsafe(suiteColumns)}
  `;
  return row;
}

export function openStore(url: string, options?: { fault?: 'server-error' | 'db-down' }): Store {
  const fault = options?.fault;
  let pool: Bun.SQL | undefined;

  async function withDatabase<T>(operation: (sql: Bun.SQL) => Promise<T>): Promise<T> {
    if (fault === 'db-down' || !url) throw new DatabaseUnavailable('Database unavailable.');
    try {
      pool ??= new Bun.SQL({ url, adapter: 'postgres' });
      return await operation(pool);
    } catch (error) {
      throw databaseError(error);
    }
  }

  async function insertRun(transaction: Bun.SQL, run: NewRun, steps: Step[], usage: UsageEvent, at: Date): Promise<RunRow> {
    if (fault === 'server-error') throw new Error('fault');

    const [row] = await transaction<StoredRun[]>`
      INSERT INTO runs (suite_id, label, format, created_at, step_count, hidden, skipped_lines,
        kept_after_cut, compared_with_run_id, first_difference)
      VALUES (${run.suiteId}, ${run.label}, ${run.format}, ${at}, ${run.stepCount},
        ${JSON.stringify(run.hidden)}::text::jsonb, ${JSON.stringify(run.skippedLines)}::text::jsonb,
        ${run.keptAfterCut}, ${run.comparedWithRunId},
        ${differenceJson(run.firstDifference)}::text::jsonb)
      RETURNING ${transaction.unsafe(runColumns)}
    `;

    for (let offset = 0; offset < steps.length; offset += 1_000) {
      const chunk = steps.slice(offset, offset + 1_000).map(storedStep);
      await transaction`
        INSERT INTO steps (run_id, idx, tool, args, status, exit_code, output, tokens, duration_ms, cwd, strings_escaped)
        SELECT ${row.id}, idx, tool, args, status, exit_code, output, tokens, duration_ms, cwd, strings_escaped
        FROM jsonb_to_recordset(${JSON.stringify(chunk)}::text::jsonb) AS step (
          idx integer, tool text, args jsonb, status text, exit_code double precision, output text,
          tokens double precision, duration_ms double precision, cwd text, strings_escaped boolean
        )
      `;
    }
    await insertUsage(transaction, usage);
    return toRun(row);
  }

  return {
    migrate: () => withDatabase(migrate),
    insertSuite: (suite) => withDatabase((sql) => insertSuite(sql, suite)),
    findSuiteBySlug: (slug, options) => withDatabase(async (sql) => {
      const [row] = await sql<SuiteRow[]>`
        SELECT ${sql.unsafe(suiteColumns)} FROM suites WHERE slug = ${slug}
      `;
      if (row || !options?.ignoreCase) return row ?? null;

      // Older ingests could save uppercase slugs. Reuse an unambiguous match.
      const matches = await sql<SuiteRow[]>`
        SELECT ${sql.unsafe(suiteColumns)} FROM suites WHERE lower(slug) = lower(${slug}) LIMIT 2
      `;
      if (matches.length > 1) throw new SlugTaken('More than one suite matches that slug.');
      return matches[0] ?? null;
    }),
    findDemoSuite: () => withDatabase(async (sql) => {
      const [row] = await sql<SuiteRow[]>`
        SELECT ${sql.unsafe(suiteColumns)} FROM suites WHERE is_demo ORDER BY id LIMIT 1
      `;
      return row ?? null;
    }),
    slugsStartingWith: (base) => withDatabase(async (sql) => {
      const rows = await sql<{ slug: string }[]>`
        SELECT slug FROM suites WHERE starts_with(slug, ${base}) ORDER BY slug
      `;
      return rows.map(({ slug }) => slug);
    }),
    updateDescription: (id, text) => withDatabase(async (sql) => {
      await sql`UPDATE suites SET description = ${text} WHERE id = ${id}`;
    }),
    updateRules: (id, rules) => withDatabase(async (sql) => {
      await sql`UPDATE suites SET rules = ${JSON.stringify(rules)}::text::jsonb WHERE id = ${id}`;
    }),
    setGolden: (suiteId, runId) => withDatabase(async (sql) => {
      await sql`UPDATE suites SET golden_run_id = ${runId} WHERE id = ${suiteId}`;
    }),
    markBundleDownloaded: (suiteId) => withDatabase(async (sql) => {
      await sql`UPDATE suites SET bundle_downloaded = true WHERE id = ${suiteId}`;
    }),
    deleteSuite: (id) => withDatabase((sql) => sql.begin(async (transaction) => {
      await transaction`DELETE FROM suites WHERE id = ${id}`;
    })),
    insertRunWithSteps: (run, steps, usage, at) => withDatabase((sql) => sql.begin((transaction) =>
      insertRun(transaction, run, steps, usage, at))),
    insertSuiteWithRun: (newSuite, firstRun, steps, usage, at) => withDatabase((sql) => sql.begin(async (transaction) => {
      const suite = await insertSuite(transaction, newSuite);
      const run = await insertRun(transaction, { ...firstRun, suiteId: suite.id }, steps, { ...usage, suiteNumber: suite.id }, at);
      return { suite, run };
    })),
    listRuns: (suiteId) => withDatabase(async (sql) => {
      const rows = await sql<StoredRun[]>`
        SELECT ${sql.unsafe(runColumns)} FROM runs WHERE suite_id = ${suiteId}
        ORDER BY created_at DESC, id DESC
      `;
      return rows.map(toRun);
    }),
    getRun: (suiteId, runId) => withDatabase(async (sql) => {
      const [row] = await sql<StoredRun[]>`
        SELECT ${sql.unsafe(runColumns)} FROM runs WHERE suite_id = ${suiteId} AND id = ${runId}
      `;
      return row ? toRun(row) : null;
    }),
    getSteps: (runId) => withDatabase(async (sql) => {
      const rows = await sql<StepRow[]>`
        SELECT idx AS index, tool, args, status, exit_code, output, tokens, duration_ms, cwd, strings_escaped
        FROM steps WHERE run_id = ${runId} ORDER BY idx
      `;
      return rows.map(toStep);
    }),
    countRuns: (suiteId) => withDatabase(async (sql) => {
      const [{ count }] = await sql<{ count: number }[]>`
        SELECT count(*)::integer FROM runs WHERE suite_id = ${suiteId}
      `;
      return count;
    }),
    deleteRun: (id) => withDatabase(async (sql) => {
      await sql`DELETE FROM runs WHERE id = ${id}`;
    }),
    insertUsage: (usage) => withDatabase((sql) => insertUsage(sql, usage)),
    deleteUsageBefore: (cutoff) => withDatabase(async (sql) => {
      const result = await sql`DELETE FROM usage WHERE at < ${cutoff}`;
      return result.count;
    }),
    getSetting: (key) => withDatabase(async (sql) => {
      const [row] = await sql<{ value: string }[]>`SELECT value FROM settings WHERE key = ${key}`;
      return row?.value ?? null;
    }),
    setSetting: (key, value) => withDatabase(async (sql) => {
      await sql`
        INSERT INTO settings (key, value) VALUES (${key}, ${value})
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
      `;
    }),
    joinWaitlist: (email, news, at) => withDatabase(async (sql) => {
      const [row] = await sql<{ created: boolean }[]>`
        INSERT INTO waitlist (email, news, joined_at) VALUES (${email}, ${news}, ${at})
        ON CONFLICT (email) DO UPDATE SET news = EXCLUDED.news
        RETURNING (xmax = 0) AS created
      `;
      return row;
    }),
    removeWaitlist: (email) => withDatabase(async (sql) => {
      const result = await sql`DELETE FROM waitlist WHERE email = ${email}`;
      return result.count > 0;
    }),
    stats: () => withDatabase(readStats),
    queryText: (statement, params) => withDatabase(async (sql) => sql.unsafe(statement, params)),
    async close() {
      if (fault === 'db-down') throw new DatabaseUnavailable('Database unavailable.');
      await pool?.close();
    },
  };
}
