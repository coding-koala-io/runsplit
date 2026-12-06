import { expect, test } from 'bun:test';
import type { StatsData } from '../../src/modules/store/index.ts';
import { formatStats } from '../../src/stats.ts';

const data: StatsData = {
  suites: 3,
  runsPerSuite: [{ slug: 'alpha', runs: 4 }, { slug: 'beta', runs: 2 }, { slug: 'gamma', runs: 0 }],
  failByDifference: 2,
  failByRule: { 'write-paths': 2, budget: 1 },
  bundlesPerSuite: [{ suiteNumber: 1, slug: 'alpha', downloads: 2 }, { suiteNumber: 5, slug: null, downloads: 1 }],
  runsByFormat: { 'steps-array': 5, mcp: 1 },
  failedIngests: { 'not-json': 3 },
  waitlistJoins: 2,
  totalRuns: 6,
};

test('formats the counts in order and rounds the waitlist rate to one decimal', () => {
  expect(formatStats(data)).toBe([
    'Suites: 3',
    'Runs per suite',
    '  alpha: 4',
    '  beta: 2',
    '  gamma: 0',
    'FAIL runs by difference: 2',
    'FAIL runs by rule',
    '  budget: 1',
    '  write-paths: 2',
    'Bundle downloads per suite',
    '  alpha: 2',
    '  Suite 5: 1',
    'Runs by input format',
    '  mcp: 1',
    '  steps-array: 5',
    'Failed ingests by edge case',
    '  not-json: 3',
    'Waitlist joins per 10 suites: 6.7',
  ].join('\n'));
  expect(formatStats({ ...data, waitlistJoins: 0 })).toEndWith('Waitlist joins per 10 suites: 0.0');
});

test('shows no suites yet when there are demo runs and zero user suites', () => {
  expect(formatStats({ ...data, suites: 0, runsPerSuite: [{ slug: 'demo', runs: 6 }] }))
    .toEndWith('Waitlist joins per 10 suites: no suites yet');
});

test('shows only the empty message when there are no current runs', () => {
  expect(formatStats({ ...data, totalRuns: 0 })).toBe('No runs yet.');
});
