import type { ApiClient } from './api.js';
import type { Catalog } from './catalog.js';
import { errorResult, mapApiError, toolError } from './errors.js';
import { fillRoute, getPath, successResult, type CallContext, type ExecResult } from './executor.js';

export const JOB_WAIT_DEFAULT_S = 60;
export const JOB_WAIT_MAX_S = 120;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      resolve();
    }, { once: true });
  });
}

/**
 * `job_wait {kind, id, params?, max_seconds?}` (design 5.6 and 10.2): polls the status route of `kind` every few seconds,
 * sends progress notifications, and returns when the job is done or after at most 120 s with the current state.
 * No call stays open longer than the App Service front end allows.
 */
export async function jobWait(
  deps: { api: ApiClient; catalog: Catalog; pollIntervalMs: number },
  args: Record<string, unknown>,
  ctx: CallContext,
): Promise<ExecResult> {
  const kind = typeof args['kind'] === 'string' ? args['kind'] : '';
  const spec = deps.catalog.polls[kind];
  if (!spec) {
    const kinds = Object.keys(deps.catalog.polls).sort().join(', ');
    const e = toolError(422, 'invalid', `Unknown job kind "${kind}". Known kinds: ${kinds || 'none'}.`);
    return { result: errorResult(e), outcome: 'error:invalid', httpStatus: 422 };
  }
  const id = args['id'];
  const extraParams = args['params'] && typeof args['params'] === 'object' ? (args['params'] as Record<string, unknown>) : {};
  const [method, route] = spec.route.trim().split(/\s+/).length === 2 ? (spec.route.trim().split(/\s+/) as [string, string]) : ['GET', spec.route.trim()];
  const path = fillRoute(route, { ...extraParams, id });
  if (path === null) {
    const e = toolError(422, 'invalid', `job_wait for "${kind}" needs id and params for ${route}.`);
    return { result: errorResult(e), outcome: 'error:invalid', httpStatus: 422 };
  }
  const requested = Number(args['max_seconds'] ?? JOB_WAIT_DEFAULT_S);
  const maxMs = Math.min(Math.max(Number.isFinite(requested) ? requested : JOB_WAIT_DEFAULT_S, 1), JOB_WAIT_MAX_S) * 1000;
  const started = Date.now();
  let polls = 0;

  for (;;) {
    const res = await deps.api.call(ctx.caller, { method, path, tool: 'job_wait', retryRead: true, signal: ctx.signal });
    polls++;
    if (!res.ok) {
      const e = res.network ? toolError(res.status, res.network === 'timeout' ? 'timeout' : 'unavailable') : mapApiError(res.status, res.body, res.headers.get('retry-after'));
      return { result: errorResult(e), outcome: `error:${e.error}`, httpStatus: e.status };
    }
    const state = getPath(res.body, spec.state_field) ?? getPath(res.body, 'state') ?? getPath(res.body, 'status');
    const done = typeof state === 'string' && spec.done_states.includes(state);
    const waited = Math.round((Date.now() - started) / 1000);
    if (ctx.progress && !done) {
      const progress = Number(getPath(res.body, spec.progress_field ?? 'progress'));
      const total = Number(getPath(res.body, spec.total_field ?? 'total'));
      await ctx.progress(Number.isFinite(progress) ? progress : polls, Number.isFinite(total) ? total : undefined, `${kind} ${String(state ?? 'running')}`).catch(() => undefined);
    }
    const timeLeft = maxMs - (Date.now() - started);
    if (done || timeLeft < deps.pollIntervalMs || ctx.signal?.aborted) {
      const body = { kind, id, done, state: done ? state : (state ?? 'running'), waited_seconds: waited, job: res.body };
      const line = done ? `The ${kind} job finished: ${String(state)}.` : `Still ${String(state ?? 'running')} after ${waited} s. Call job_wait again to keep waiting.`;
      return { result: successResult(body, [line]), outcome: 'ok', httpStatus: res.status };
    }
    await sleep(deps.pollIntervalMs, ctx.signal);
  }
}
