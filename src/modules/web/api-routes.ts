import { say } from '../copy/messages.ts';
import { addRun, createSuite } from '../runs/index.ts';
import type { Route } from '../../server.ts';

const help: Route['handle'] = async () => new Response(`${say('api-help')}\n\n${say('upload-warning')}\n`, {
  headers: { 'Content-Type': 'text/plain; charset=utf-8' },
});

function invalidJson(): Response {
  return Response.json({ error: 'invalid-json', message: say('api-invalid-json') }, { status: 400 });
}

const postSuite: Route['handle'] = async (req, ctx) => {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return invalidJson();
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return invalidJson();
  const { name, description } = body as Record<string, unknown>;
  if (description !== undefined && typeof description !== 'string') return invalidJson();

  const outcome = await createSuite(ctx.store, { name: typeof name === 'string' ? name : '', description });
  if (!outcome.ok) {
    return Response.json({ error: 'invalid-name', message: outcome.message }, { status: 400 });
  }
  const { slug } = outcome.suite;
  return Response.json({ slug, url: new URL(`/suites/${slug}`, req.url).href }, { status: 201 });
};

const postRun: Route['handle'] = async (req, ctx, { slug }) => {
  const requestUrl = new URL(req.url);
  const outcome = await addRun(ctx.store, ctx.log, {
    slug, text: await req.text(), label: requestUrl.searchParams.get('label') ?? undefined, channel: 'api',
  }, ctx.now());
  if (!outcome.ok) {
    const { edgeCase: error, message } = outcome;
    if (error === 'server-error') return Response.json({ error }, { status: 500 });
    if (error === 'db-down') return Response.json({ error }, { status: 503 });
    return Response.json({ error, message }, { status: 400 });
  }

  const { evaluation, run, suite, suiteCreated, path } = outcome;
  const first = evaluation.comparison?.first;
  return Response.json({
    run_id: run.id,
    verdict: evaluation.verdict,
    first_difference: first ? {
      kind: first.kind, step: first.step, side: first.side, reason: first.reason, fields: first.fields,
    } : null,
    rules: evaluation.rules.map(({ rule, result, reason, findings }) => ({
      name: rule, result, reason: findings.length ? findings.map((finding) => finding.reason).join(' ') : reason,
    })),
    hidden: run.hidden,
    url: new URL(path, requestUrl.origin).href,
    ...(suiteCreated ? { note: say('suite-created', { slug: suite.slug }) } : {}),
  }, { status: 201 });
};

export const routes: Route[] = [
  { method: 'GET', pattern: '/api', handle: help },
  { method: 'POST', pattern: '/api/suites', handle: postSuite },
  { method: 'POST', pattern: '/api/suites/:slug/runs', handle: postRun },
];
