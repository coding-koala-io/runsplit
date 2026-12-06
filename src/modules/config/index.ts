export type Config = {
  port: number;
  databaseUrl: string;
  contactEmail: string;
  hostingCountries: string;
  legalUpdated: string;
};

export function readConfig(env: Record<string, string | undefined> = process.env): Config {
  const setting = (name: string): string | undefined => env[name]?.trim() || undefined;

  const portText = setting('PORT') ?? '5250';
  const port = Number(portText);
  if (!/^[+-]?\d+$/.test(portText) || !Number.isSafeInteger(port)) {
    throw new Error('PORT must be an integer.');
  }

  const legalUpdated = setting('LEGAL_LAST_UPDATED') ?? '2026-12-06';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(legalUpdated) || legalUpdated.startsWith('0000-')
    || new Date(`${legalUpdated}T00:00:00Z`).toJSON()?.slice(0, 10) !== legalUpdated) {
    throw new Error('LEGAL_LAST_UPDATED must be a date written YYYY-MM-DD.');
  }

  return {
    port,
    databaseUrl: setting('DATABASE_URL') ?? '',
    contactEmail: setting('CONTACT_EMAIL') ?? 'hello@codingkoala.io',
    hostingCountries: setting('HOSTING_COUNTRIES') ?? '',
    legalUpdated,
  };
}
