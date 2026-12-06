const entities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (character) => entities[character]);
}

export function traceText(value: unknown, tag: 'span' | 'code' | 'pre' = 'span'): string {
  return `<${tag} data-trace>${escapeHtml(value)}</${tag}>`;
}

const trademarkPatterns = [
  'Claude Code', 'Cursor', 'Codex', 'OpenAI', 'Anthropic', 'Retrace', 'Rook',
].map((name) => ({
  name,
  pattern: new RegExp(`(?<![\\p{L}\\p{N}_])${name.replace(' ', '\\s+')}(?![\\p{L}\\p{N}_])`, 'u'),
}));

export function trademarkNames(productText: string): string[] {
  return trademarkPatterns.filter(({ pattern }) => pattern.test(productText)).map(({ name }) => name);
}
