import { say } from '../copy/messages.ts';
import { escapeHtml } from './html.ts';

export function nextActions(next: { added: boolean; promoted: boolean; downloaded: boolean }): string {
  const actions = [
    { done: next.added, title: say('next-add-run'), time: say('next-about-minute') },
    { done: next.promoted, title: say('next-promote-run'), time: say('next-few-seconds') },
    { done: next.downloaded, title: say('next-download-bundle'), time: say('next-few-seconds') },
  ];
  const nextIndex = actions.findIndex(({ done }) => !done);
  return `<ol class="next-actions" role="list" aria-label="${escapeHtml(say('next-actions'))}">${actions.map((action, index) => `
    <li class="sheet${action.done ? ' done' : index === nextIndex ? ' next' : ''}"${index === nextIndex ? ' aria-current="step"' : ''}>
      <div class="next-action-heading"><span class="next-action-number">${index + 1}.</span>${action.done ? ` <span>${say('next-done')}</span>` : ''}</div>
      <span>${escapeHtml(action.title)}</span> <span class="next-action-time">${escapeHtml(action.time)}</span>
    </li>`).join('')}
  </ol>`;
}
