// Agents (Agent Builder API, contracts/agent-builder/evaluation-api.md "Try it"). The app only lists the organization's
// agents and runs "Try it" on the published version: a try is a test run (no workflow, no ticket). Creating, editing,
// publishing and saving test cases stay on the web. The server decides every sentence shown about a run (`ran.label`,
// `summary`, check texts, steps); this file only reshapes the answers.
import { ApiError, authed } from './api.js';
import { t } from './i18n.js';

const BASE = '/agent-builder';
const rec = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const str = (v) => (v == null ? '' : String(v));
const enc = encodeURIComponent;

// Error codes the server sends ({error} or {detail: {error}}), else from the HTTP status.
const KNOWN = ['forbidden', 'invalid', 'no_published_version', 'session_expired', 'too_many_tries', 'try_running'];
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
};

// ---- the agent's answer as label / value rows, using the output schema's x-display hints when there are any ----
const humanise = (k) => { const s = str(k).replace(/[_-]+/g, ' ').trim(); return s ? s[0].toUpperCase() + s.slice(1) : k; };
const TECH = /^(debug|trace|raw|_|run_?id|tenant|ocr)/i;
function text(v) {
  if (v == null || v === '') return '';
  if (typeof v === 'boolean') return v ? t('Yes') : t('No');
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);
  if (Array.isArray(v)) return v.map((x) => (x && typeof x === 'object' ? Object.values(x).filter((y) => y != null && typeof y !== 'object').join(' · ') : text(x))).filter(Boolean).join('\n');
  if (typeof v === 'object') return Object.entries(v).filter(([k, x]) => !TECH.test(k) && x != null && x !== '').map(([k, x]) => `${humanise(k)}: ${typeof x === 'object' ? JSON.stringify(x) : text(x)}`).join('\n');
  return str(v);
}
export function answerRows(output, schema) {
  const props = rec(rec(schema).properties);
  return Object.entries(rec(output))
    .filter(([k]) => !TECH.test(k))
    .map(([k, v], i) => {
      const d = rec(rec(props[k])['x-display']);
      return { key: k, label: str(d.label) || humanise(k), value: text(v), headline: d.headline === true, hidden: d.hidden === true, order: Number(d.order) || 100 + i, section: str(d.section) };
    })
    .filter((r) => !r.hidden && r.value)
    .sort((a, b) => (b.headline - a.headline) || a.order - b.order);
}
