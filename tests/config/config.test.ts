import { expect, test } from 'bun:test';
import { readConfig } from '../../src/modules/config/index.ts';

test('supplies defaults for missing settings', () => {
  expect(readConfig({})).toEqual({
    port: 5250,
    databaseUrl: '',
    contactEmail: 'hello@codingkoala.io',
    hostingCountries: '',
    legalUpdated: '2026-12-06',
  });
});

test('reads the supplied environment', () => {
  expect(readConfig({
    PORT: ' 5251 ',
    DATABASE_URL: 'postgres://localhost/tracegate',
    CONTACT_EMAIL: 'contact@example.test',
    HOSTING_COUNTRIES: 'Australia',
    LEGAL_LAST_UPDATED: ' 2027-01-31 ',
  })).toEqual({
    port: 5251,
    databaseUrl: 'postgres://localhost/tracegate',
    contactEmail: 'contact@example.test',
    hostingCountries: 'Australia',
    legalUpdated: '2027-01-31',
  });
});

test.each(['', '5250.5', '5250x', '9007199254740993'])('rejects invalid port %j', (port) => {
  expect(() => readConfig({ PORT: port })).toThrow('PORT must be an integer.');
});

test('accepts a leap day in a leap year', () => {
  expect(readConfig({ LEGAL_LAST_UPDATED: '2028-02-29' }).legalUpdated).toBe('2028-02-29');
});

test.each(['', '2026-13-01', '6 Dec 2026', '2026-02-29', '2026-04-31', '0000-01-01'])(
  'rejects invalid legal update date %j', (date) => {
    expect(() => readConfig({ LEGAL_LAST_UPDATED: date })).toThrow('LEGAL_LAST_UPDATED must be a date written YYYY-MM-DD.');
  },
);
