export type Logger = {
  event(kind: string, fields?: Record<string, number | boolean | string>): void;
};

const token = /^[a-z0-9_.:-]{1,40}$/;
const fieldName = /^[a-z0-9_.:-]{1,40}$/i;
const contentField = /(?:^|[_.:-])(?:args|authorization|bod(?:y|ies)|cmd|commands?|cookies?|cwd|emails?|messages?|output|passwords?|secrets?|sessions?|sessionid|stderr|stdout|tokens?|traces?)(?:$|[_.:-])/i;
const allowedStrings = new Map([
  ['format', new Set(['claude-code', 'tracegate-jsonl', 'otel', 'mcp', 'steps-array'])],
  ['edgeCase', new Set([
    'empty', 'unknown-format', 'not-json', 'some-bad-lines', 'no-steps',
    'too-large', 'too-large-json', 'not-text', 'server-error', 'db-down',
  ])],
]);

export function createLogger(write: (line: string) => void = console.error): Logger {
  return {
    event(kind, fields = {}) {
      if (typeof kind !== 'string' || !token.test(kind)) return;

      const entry: Record<string, number | boolean | string> = Object.create(null);
      entry.at = new Date().toISOString();
      entry.kind = kind;
      for (const [key, value] of Object.entries(fields)) {
        if (key === 'at' || key === 'kind' || !fieldName.test(key)) continue;
        if (contentField.test(key.replace(/([a-z0-9])([A-Z])/g, '$1-$2'))) continue;
        if (typeof value === 'boolean' || Number.isFinite(value) ||
            (typeof value === 'string' && allowedStrings.get(key)?.has(value))) {
          entry[key] = value;
        }
      }
      write(JSON.stringify(entry));
    },
  };
}
