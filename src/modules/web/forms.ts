import { say } from '../copy/messages.ts';
import { escapeHtml } from './html.ts';

export type FieldErrors = Partial<Record<string, string>>;

export function errorSummary(errors: FieldErrors): string {
  if (!Object.values(errors).some(Boolean)) return '';
  return `<p class="error-summary" role="alert">${say('form-error-summary')}</p>`;
}

export function fieldMessage(field: string, errors: FieldErrors): string {
  const message = Object.hasOwn(errors, field) ? errors[field] : undefined;
  if (!message) return '';
  return `<p class="field-error" id="${escapeHtml(field)}-error"><span class="visually-hidden">${say('form-error-prefix')} </span>${escapeHtml(message)}</p>`;
}

export function redirect(path: string): Response {
  return new Response(null, { status: 303, headers: { Location: path } });
}
