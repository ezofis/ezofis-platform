import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

/**
 * One error shape for every tool (design section 10.1): `isError: true`,
 * `structuredContent = {status, error, message, ...body}`, `content` = the plain message.
 */
export interface ToolError {
  status: number;
  error: string;
  message: string;
  [extra: string]: unknown;
}

/** Fields that must never reach a client, whatever the API answered. */
const STRIP = new Set(['stack', 'stacktrace', 'stackTrace', 'trace', 'exception', 'innerException', 'traceId', 'sql']);

/** Sentences used when the API body has none (design 10.1 and #616 section 8). */
const DEFAULT_MESSAGES: Record<string, string> = {
  key_invalid: 'The MCP key is unknown, expired or revoked. Ask the person for a new key.',
  mcp_disabled: 'MCP is switched off for this organization. Ask an administrator to switch it on.',
  mcp_not_allowed: "The person's role does not include \"Use MCP\". Ask an administrator.",
  mcp_server_only: 'MCP keys work only through the EZOFIS MCP server.',
  not_in_mcp: 'This action is not available through MCP.',
  read_only_key: 'This key is read-only. Use a read-write MCP key for changes.',
  toolset_off_for_organization: 'This toolset is switched off for the organization.',
  forbidden: 'The person may not do this in EZOFIS either.',
  not_found: 'Not found.',
  action_needs_person: 'This step asks for the person\'s password in the app. The person must act in EZOFIS.',
  stale_etag: 'Someone else changed it. Read it again, merge, and write with the new ETag.',
  confirmation_mismatch: 'The confirmation does not match this call. Call again without confirm and show the new summary.',
  confirmation_expired: 'The confirmation has expired. Call again without confirm and show the new summary.',
  facts_changed: 'The situation changed since the summary. Show the new summary to the person.',
  upload_too_large: 'Too large.',
  invalid: 'Some inputs are not valid. Nothing was stored.',
  rate_limited: 'Too many calls. Wait and try again.',
  too_many_parallel_calls: 'Too many calls at the same time for this key. Wait for one to finish.',
  unavailable: 'EZOFIS is not reachable right now. Try again later.',
  timeout: 'EZOFIS did not answer in time.',
  unknown_tool: 'No tool with that name.',
  tool_not_available: 'This tool is not available to this person or key.',
  error: 'The call failed.',
};

function codeForStatus(status: number): string {
  if (status === 401) return 'key_invalid';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 413) return 'upload_too_large';
  if (status === 400 || status === 422) return 'invalid';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'unavailable';
  return 'error';
}

function isSentence(value: string): boolean {
  // "{error: '<sentence>'}" (older controllers) versus "{error: 'code'}" (newer ones).
  return /\s/.test(value.trim()) || /[.!?]$/.test(value.trim());
}

function clean(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) {
    if (!STRIP.has(k)) out[k] = v;
  }
  return out;
}

/** ProblemDetails `errors: {field: [messages]}` to `issues: [{path, message}]`. */
function problemIssues(errors: unknown): { path: string; message: string }[] | undefined {
  if (!errors || typeof errors !== 'object' || Array.isArray(errors)) return undefined;
  const issues: { path: string; message: string }[] = [];
  for (const [path, messages] of Object.entries(errors as Record<string, unknown>)) {
    for (const m of Array.isArray(messages) ? messages : [messages]) issues.push({ path, message: String(m) });
  }
  return issues;
}

/**
 * Maps every error shape the API uses today into one: `{error: "<sentence>"}`, `{error, detail}`,
 * `{error, message}`, `{error, issues}`, ProblemDetails (`type`, `title`, `detail`, `errors`), plain text and empty bodies.
 */
export function mapApiError(status: number, body: unknown, retryAfter?: string | null): ToolError {
  let error = codeForStatus(status);
  let message: string | undefined;
  let extra: Record<string, unknown> = {};

  if (typeof body === 'string') {
    const text = body.trim();
    // Plain-text bodies may be HTML error pages or framework traces: keep only a short first line.
    if (text && !text.startsWith('<') && text.length < 300 && !/\bat\s+\S+\(/.test(text)) message = text.split('\n')[0];
  } else if (body && typeof body === 'object' && !Array.isArray(body)) {
    const b = clean(body as Record<string, unknown>);
    const { error: e, message: m, detail, title, errors, type: _type, status: _status, ...rest } = b;
    extra = rest;
    if (typeof e === 'string' && e) {
      if (isSentence(e)) message = e;
      else error = e;
    }
    if (typeof m === 'string' && m) message = m;
    else if (typeof detail === 'string' && detail) message = detail;
    else if (!message && typeof title === 'string' && title) message = title;
    const issues = problemIssues(errors);
    if (issues && !('issues' in extra)) {
      extra['issues'] = issues;
      if (error === 'error' || error === 'conflict') error = 'invalid';
    }
    if (typeof detail === 'string' && message !== detail) extra['detail'] = detail;
  }

  if (status === 409 && error === 'conflict' && message === undefined) message = 'It changed or is in use.';
  const result: ToolError = {
    ...extra,
    status,
    error,
    message: message ?? DEFAULT_MESSAGES[error] ?? DEFAULT_MESSAGES['error']!,
  };
  if (retryAfter) result['retry_after'] = retryAfter;
  return result;
}

export function toolError(status: number, error: string, message?: string, extra: Record<string, unknown> = {}): ToolError {
  return { ...extra, status, error, message: message ?? DEFAULT_MESSAGES[error] ?? DEFAULT_MESSAGES['error']! };
}

export function errorResult(err: ToolError): CallToolResult {
  return {
    isError: true,
    structuredContent: err,
    content: [{ type: 'text', text: `${err.message} (${err.error}, ${err.status})` }],
  };
}
