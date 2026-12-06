import { expect, test } from 'bun:test';
import { formatSydney } from '../../src/modules/core/time.ts';

test('formats Sydney dates across the daylight saving change and at midnight', () => {
  expect(formatSydney(new Date('2026-10-03T15:59:00Z'))).toBe('2026-10-04 01:59');
  expect(formatSydney(new Date('2026-10-03T16:00:00Z'))).toBe('2026-10-04 03:00');
  expect(formatSydney(new Date('2026-12-05T13:00:00Z'))).toBe('2026-12-06 00:00');
});
