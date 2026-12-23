// Agents (Agent Builder API, contracts/agent-builder/evaluation-api.md "Try it" and "Start, progress, results"). The app
// lists the organization's agents, runs "Try it" on the published version (a test run: no workflow, no ticket), saves a
// turn as a test case and runs the agent's test cases. Creating, editing and publishing agents stay on the web. The
// server decides every sentence shown about a run (`ran.label`, `summary`, check texts, steps, `why_short`); this file
// only reshapes the answers. The `admin` block (tokens, time, model, run id) comes only for an Admin or EZOFIS staff.
import { ApiError, authed } from './api.js';
import { t } from './i18n.js';

const BASE = '/agent-builder';
const rec = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const str = (v) => (v == null ? '' : String(v));
const enc = encodeURIComponent;

// Error codes the server sends ({error} or {detail: {error}}), else from the HTTP status.
const KNOWN = ['forbidden', 'invalid', 'no_published_version', 'session_expired', 'too_many_tries', 'try_running', 'case_exists',
  'evaluation_running', 'no_cases', 'cases_need_files', 'too_many_evaluations'];
export function tryErrorCode(e) {
  const b = rec(e && e.body);
  const raw = str(b.error || rec(b.detail).error);
  if (KNOWN.includes(raw)) return raw;
  const s = e instanceof ApiError ? e.status : 0;
  return s === 429 ? 'too_many_tries' : s === 403 ? 'forbidden' : s === 404 ? 'not_found' : s === 0 ? 'offline' : 'unknown';
}

/** Chat agents fill a workflow form; trying one needs the form picker on the web. */
export const isChatAgent = (a) => /chat/i.test(str(a && a.kind));

export function toAgent(raw) {
  const a = rec(raw);
  const v = a.currentVersion ?? a.current_version;
  return {
    slug: str(a.slug),
    name: str(a.name || a.slug),
    description: str(a.description || a.purpose),
    kind: str(a.kind),
    icon: str(a.icon),
    version: typeof v === 'number' ? v : null,
    versionId: str(a.currentVersionId ?? a.current_version_id),
    managed: a.managed === true,
  };
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The run limits as one plain line, the way the web shows them. */
export function describeLimits(params) {
  const p = rec(params);
  const parts = [];
  const add = (label, v, unit = '') => { if (v != null && v !== '') parts.push(`${label} ${typeof v === 'number' ? v.toLocaleString('en-US') : String(v)}${unit}`); };
  add('reading limit', p.token_budget); add('tool rounds', p.max_tool_rounds); add('timeout', p.timeout_s, ' s');
  add('reasoning', p.reasoning_effort); add('temperature', p.temperature);
  return parts.join(' · ');
}

function toAdmin(raw) {
  const a = rec(raw);
  if (!Object.keys(a).length) return null;
  const ms = num(a.ms);
  return {
    seconds: ms == null ? null : Math.round(ms / 100) / 10,
    tokensIn: num(a.tokens_in ?? a.tokensIn),
    tokensOut: num(a.tokens_out ?? a.tokensOut),
    model: str(a.model),
    version: num(a.version),
    limits: describeLimits(a.limits),
    runId: str(a.run_id ?? a.runId),
  };
}

export function normalizeTry(raw) {
  const top = rec(raw);
  const t = Object.keys(rec(top.try)).length ? rec(top.try) : top;
  const ran = rec(t.ran);
  const status = ['failed', 'needs_review', 'running'].includes(t.status) ? t.status : 'done';
  const output = rec(t.output);
  return {
    session: str(t.session),
    turn: Number(t.turn) || 1,
    status,
    label: str(ran.label),
    summary: str(t.summary),
    output: t.output && Object.keys(output).length ? output : null,
    checks: (Array.isArray(t.checks) ? t.checks : []).map((c) => ({ ok: rec(c).ok === true, warning: rec(c).severity === 'warning', text: str(rec(c).text) })).filter((c) => c.text),
    steps: (Array.isArray(t.steps) ? t.steps : []).map(str).filter(Boolean),
    followUp: (t.follow_up_allowed ?? t.followUpAllowed) === true,
    version: num(rec(ran.version).number),
    admin: toAdmin(t.admin),
  };
}

/** Passed / failed counts for the checks header. */
export const checkCounts = (a) => ({ passed: a.checks.filter((c) => c.ok).length, failed: a.checks.filter((c) => !c.ok).length });

/** The decision the agent gave, as text: what "Save as test case" offers as the right answer. */
export function decisionOf(a) {
  const o = rec(a && a.output);
  const d = o.decision ?? o.status ?? o.result;
  return d == null || typeof d === 'object' ? '' : String(d);
}

const ratio = (v) => (num(v) == null ? null : Math.round(v * 100));
export function normalizeEvaluation(raw) {
  const top = rec(raw);
  const e = Object.keys(rec(top.evaluation)).length ? rec(top.evaluation) : top;
  const p = rec(e.progress);
  const m = rec(e.meters);
  const meter = (x) => { const r = rec(x); return Object.keys(r).length ? { value: ratio(r.value), threshold: ratio(r.threshold), ok: r.ok === true, count: num(r.count) } : null; };
  const state = ['running', 'completed', 'stopped', 'failed', 'cancelled'].includes(e.state) ? e.state : 'running';
  return {
    id: str(e.id),
    state,
    done: num(p.done) || 0,
    total: num(p.total) || 0,
    version: num(rec(e.version).number),
    finishedAt: str(e.finished_at),
    outOfDate: e.out_of_date === true,
    meters: Object.keys(m).length ? { correct: meter(m.correct_decisions), important: meter(m.important_cases), cases: num(rec(m.cases).count) } : null,
    cases: (Array.isArray(e.cases) ? e.cases : []).map((c) => { const r = rec(c); return { id: str(r.case_id), name: str(r.name), important: r.important === true, result: ['right', 'different', 'not_run', 'error'].includes(r.result) ? r.result : 'not_run', runs: num(r.runs) || 0, runsRight: num(r.runs_right) || 0, why: str(r.why_short) }; }).filter((c) => c.id),
  };
}

function toWhy(raw) {
  const r = rec(raw);
  const show = (v) => { const o = rec(v); if (!Object.keys(o).length) return v == null ? '' : str(v); return o.decision != null ? str(o.decision) : Object.entries(o).map(([k, x]) => `${k}: ${typeof x === 'object' ? JSON.stringify(x) : x}`).join(', '); };
  const sug = rec(r.suggestion);
  return {
    name: str(rec(r.case).name),
    result: str(r.result),
    expected: show(r.expected),
    got: show(r.got),
    summary: str(r.summary),
    reasons: (Array.isArray(r.reasons) ? r.reasons : []).map(str).filter(Boolean),
    steps: (Array.isArray(r.steps) ? r.steps : []).map(str).filter(Boolean),
    suggestion: str(sug.text),
  };
}

const tryPath = (slug) => `${BASE}/agents/${enc(slug)}/draft/try`;
const wire = ({ message, fields, files }) => {
  const out = {};
  if (message && message.trim()) out.message = message.trim();
  const f = Object.fromEntries(Object.entries(fields || {}).filter(([, v]) => String(v || '').trim()));
  if (Object.keys(f).length) out.fields = f;
  if (files && files.length) out.files = files.map((x) => ({ blob_path: x.blobPath, name: x.name }));
  return out;
};

export const agentsApi = {
  /** Agent Builder switched on for this organization, and what the person may do there. */
  async status() {
    const r = rec(await authed(`${BASE}/status`));
    return { enabled: r.enabled === true && r.tenantAllowed !== false, permissions: Array.isArray(r.permissions) ? r.permissions.map(String) : [] };
  },
  /** The organization's agents that have a published version. */
  async list() {
    const d = rec(await authed(`${BASE}/agents?status=published`));
    return (Array.isArray(d.agents) ? d.agents : []).map(toAgent).filter((a) => a.slug);
  },
  /** What the published version reads: named fields and whether it takes files (from its summary). */
  async inputs(versionId) {
    if (!versionId) return { fields: [], acceptsFiles: false };
    try {
      const s = rec(rec(await authed(`${BASE}/agent-versions/${enc(versionId)}/summary`)).summary);
      const i = rec(s.inputs);
      return { fields: Array.isArray(i.fields) ? i.fields.map(str).filter(Boolean) : [], acceptsFiles: Boolean(i.accepts_files ?? i.acceptsFiles ?? i.documents), outputSchema: rec(s.output_schema ?? s.outputSchema) };
    } catch (e) {
      return { fields: [], acceptsFiles: false };
    }
  },
  /** Sample files for a try go through the test-files upload; they are deleted when the session ends. */
  async upload(files) {
    const form = new FormData();
    files.forEach((f) => form.append('files', f, f.name));
    const d = rec(await authed(`${BASE}/test-files`, { method: 'POST', body: form, timeout: 120000 }));
    return (Array.isArray(d.files) ? d.files : []).map((x) => ({ blobPath: str(rec(x).blobPath ?? rec(x).blob_path), name: str(rec(x).name) })).filter((x) => x.blobPath);
  },
  async start(slug, input) {
    return normalizeTry(await authed(tryPath(slug), { method: 'POST', body: { ...wire(input), target: 'published' }, timeout: 60000 }));
  },
  async turn(slug, session, input) {
    return normalizeTry(await authed(`${tryPath(slug)}/${enc(session)}/turns`, { method: 'POST', body: wire(input), timeout: 60000 }));
  },
  async read(slug, session) {
    return normalizeTry(await authed(`${tryPath(slug)}/${enc(session)}`));
  },
  /** Ends the session (also stops a running turn). Never throws. */
  async end(slug, session) {
    try { await authed(`${tryPath(slug)}/${enc(session)}`, { method: 'DELETE' }); return true; } catch (e) { return false; }
  },
  /** Keeps one turn as a test case: its input and the answer the person marks as right. Needs `edit`. */
  async saveCase(slug, session, { name, turn, expected, important, testSet }) {
    const body = { name: name.trim(), turn, important: important === true };
    if (expected && expected.trim()) body.expected = { decision: expected.trim() };
    if (testSet && testSet.trim()) body.test_set = testSet.trim();
    const r = rec(await authed(`${tryPath(slug)}/${enc(session)}/save-case`, { method: 'POST', body }));
    return { caseName: str(rec(r.case).name || name), setName: str(rec(r.test_set).name) };
  },
  /** The agent's test sets and how many cases each holds (names only, never inputs). Needs `edit`. */
  async testSets(slug) {
    const d = rec(await authed(`${BASE}/agents/${enc(slug)}/test-sets`));
    return (Array.isArray(d.test_sets) ? d.test_sets : []).map((x) => { const r = rec(x); const cases = Array.isArray(r.cases) ? r.cases : []; return { id: str(r.id), name: str(r.name), count: num(r.case_count) ?? cases.length }; }).filter((x) => x.id);
  },
  /** The newest evaluation of the agent, with its case rows, or null. */
  async latestEvaluation(slug) {
    const d = rec(await authed(`${BASE}/agents/${enc(slug)}/evaluations?limit=1`));
    const first = rec((Array.isArray(d.evaluations) ? d.evaluations : [])[0]);
    return first.id ? this.evaluation(slug, str(first.id)) : null;
  },
  async evaluation(slug, id) {
    return normalizeEvaluation(await authed(`${BASE}/agents/${enc(slug)}/evaluations/${enc(id)}`));
  },
  /** Runs every test case of the agent on the given (published) version. A 409 names the run already going. */
  async runAllCases(slug, versionId) {
    const body = versionId ? { version_id: versionId } : {};
    try {
      return normalizeEvaluation(await authed(`${BASE}/agents/${enc(slug)}/evaluations`, { method: 'POST', body, timeout: 60000 }));
    } catch (e) {
      const running = rec(rec(e && e.body).evaluation);
      if (tryErrorCode(e) === 'evaluation_running' && running.id) return normalizeEvaluation(running);
      throw e;
    }
  },
  async cancelEvaluation(slug, id) {
    return normalizeEvaluation(await authed(`${BASE}/agents/${enc(slug)}/evaluations/${enc(id)}/cancel`, { method: 'POST', body: {} }));
  },
  /** Why one case passed or failed, in plain sentences. */
  async why(slug, id, caseId) {
    return toWhy(await authed(`${BASE}/agents/${enc(slug)}/evaluations/${enc(id)}/cases/${enc(caseId)}`));
  },
};

/** Names the server lists for 422 cases_need_files. */
export const casesNeedingFiles = (e) => (Array.isArray(rec(e && e.body).cases) ? rec(e.body).cases.map(str) : []);

// ---- the agent's answer as labelled rows, using the output schema's x-display hints when there are any ----
// Values become a small tree the screen can draw: text, a list of short values (chips), a group of fields, or a list
// of items (each a group). Empty values (null, "", [], {}) and technical keys are left out, and JSON sent as text is
// read as JSON, so nothing like "[]" or raw braces reaches the screen.
export const humanise = (k) => {
  const s = str(k).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s ? s[0].toUpperCase() + s.slice(1).toLowerCase().replace(/\b(po|id|vat|gst|iban|swift|ocr|ap|url|pdf)\b/g, (m) => m.toUpperCase()) : str(k);
};
const TECH = /^(debug|trace|raw|_|run_?id|tenant|ocr|blob|storage|repository_?id|instance_?id)/i;
function parseJsonText(v) {
  const x = v.trim();
  if (!/^[[{]/.test(x)) return v;
  try { return JSON.parse(x); } catch (e) { return v; }
}
function fmt(v) {
  if (typeof v === 'boolean') return v ? t('Yes') : t('No');
  if (typeof v === 'number') return Number.isInteger(v) ? v.toLocaleString('en-US') : (Math.round(v * 1000) / 1000).toLocaleString('en-US', { maximumFractionDigits: 3 });
  return str(v).trim();
}
/** A value as a display node, or null when there is nothing to show. */
export function toNode(v, depth = 0) {
  if (typeof v === 'string') v = parseJsonText(v);
  if (v == null) return null;
  if (typeof v !== 'object') { const x = fmt(v); return x ? { kind: 'text', text: x } : null; }
  if (Array.isArray(v)) {
    const items = v.map((x) => toNode(x, depth + 1)).filter(Boolean);
    if (!items.length) return null;
    if (items.every((x) => x.kind === 'text')) return { kind: 'chips', items: items.map((x) => x.text) };
    return { kind: 'items', items: items.map((x) => (x.kind === 'group' ? x : { kind: 'group', fields: [{ key: '0', label: '', node: x }] })) };
  }
  if (depth > 4) return { kind: 'text', text: JSON.stringify(v) };
  const fields = Object.entries(v)
    .filter(([k]) => !TECH.test(k))
    .map(([k, x]) => ({ key: k, label: humanise(k), node: toNode(x, depth + 1) }))
    .filter((f) => f.node);
  return fields.length ? { kind: 'group', fields } : null;
}
/** Plain text for a node (tests, copy, short previews). */
export function nodeText(n) {
  if (!n) return '';
  if (n.kind === 'text') return n.text;
  if (n.kind === 'chips') return n.items.join(', ');
  if (n.kind === 'group') return n.fields.map((f) => (f.label ? `${f.label}: ` : '') + nodeText(f.node)).join('\n');
  return n.items.map(nodeText).join('\n');
}
export function answerRows(output, schema) {
  const props = rec(rec(schema).properties);
  return Object.entries(rec(output))
    .filter(([k]) => !TECH.test(k))
    .map(([k, v], i) => {
      const d = rec(rec(props[k])['x-display']);
      const node = toNode(v, 1);
      return { key: k, label: str(d.label) || humanise(k), node, value: nodeText(node), headline: d.headline === true, hidden: d.hidden === true, order: Number(d.order) || 100 + i, section: str(d.section) };
    })
    .filter((r) => !r.hidden && r.node)
    .sort((a, b) => (b.headline - a.headline) || a.order - b.order);
}
