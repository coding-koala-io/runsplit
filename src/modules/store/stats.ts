import type { StatsData } from './index.ts';

export async function readStats(sql: Bun.SQL): Promise<StatsData> {
  const [stats] = await sql<StatsData[]>`
    WITH suite_runs AS (
      SELECT s.slug, s.is_demo, count(r.id)::integer AS runs
      FROM suites s LEFT JOIN runs r ON r.suite_id = s.id
      GROUP BY s.id
    ),
    rule_failures AS (
      SELECT rule, count(DISTINCT u.id)::integer AS failures
      FROM usage u CROSS JOIN LATERAL unnest(u.failed_rules) AS names(rule)
      WHERE u.event = 'run' AND u.verdict = 'FAIL'
      GROUP BY rule
    ),
    bundle_downloads AS (
      SELECT u.suite_number, s.slug, count(*)::integer AS downloads
      FROM usage u LEFT JOIN suites s ON s.id = u.suite_number
      WHERE u.event = 'bundle' AND u.suite_number IS NOT NULL
      GROUP BY u.suite_number, s.slug
    ),
    run_formats AS (
      SELECT format, count(*)::integer AS runs
      FROM usage WHERE event = 'run' AND format IS NOT NULL
      GROUP BY format
    ),
    ingest_failures AS (
      SELECT edge_case, count(*)::integer AS failures
      FROM usage WHERE event = 'ingest-failed' AND edge_case IS NOT NULL
      GROUP BY edge_case
    )
    SELECT
      (SELECT count(*)::integer FROM suite_runs WHERE NOT is_demo) AS suites,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('slug', slug, 'runs', runs) ORDER BY slug), '[]')
        FROM suite_runs) AS "runsPerSuite",
      coalesce((SELECT failures FROM rule_failures WHERE rule = 'difference'), 0) AS "failByDifference",
      (SELECT coalesce(jsonb_object_agg(rule, failures), '{}')
        FROM rule_failures WHERE rule <> 'difference') AS "failByRule",
      (SELECT coalesce(jsonb_agg(jsonb_build_object(
        'suiteNumber', suite_number, 'slug', slug, 'downloads', downloads
      ) ORDER BY suite_number), '[]') FROM bundle_downloads) AS "bundlesPerSuite",
      (SELECT coalesce(jsonb_object_agg(format, runs), '{}') FROM run_formats) AS "runsByFormat",
      (SELECT coalesce(jsonb_object_agg(edge_case, failures), '{}') FROM ingest_failures) AS "failedIngests",
      (SELECT count(*)::integer FROM waitlist) AS "waitlistJoins",
      (SELECT coalesce(sum(runs), 0)::integer FROM suite_runs) AS "totalRuns"
  `;
  return stats;
}
