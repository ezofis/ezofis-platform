import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useStore } from '../store.jsx';
import { WEB_HOST } from '../api.js';
import { MAX_FILE_MB } from '../wf.js';
import { agentsApi, answerRows, casesNeedingFiles, checkCounts, decisionOf, humanise, isChatAgent, tryErrorCode } from '../agents.js';
import { t } from '../i18n.js';
import { Icon, Pill, RefreshBtn, Sheet, Sparkle, TopBar, clip, markAgentsSeen } from '../ui.jsx';

// Agents: the organization's published agents and "Try it" on one of them (a test run on the published version: no
// workflow, no request, nothing saved but the run record). After a run the page has three tabs, as on the web:
// Result (the latest answer, its checks, steps and, for admins, the technical details), Conversation (every turn and
// the follow-up box) and Run all cases (the agent's test cases on the published version). Building, editing and
// publishing agents stay on the web.

const MAX_FILES = 5;
let cache = null; // { tenant, list, status } for the detail page and Back

function errorText(code) {
  switch (code) {
    case 'forbidden': return t("You don't have permission to try this agent. Ask your administrator.");
    case 'invalid': return t('Write a message or add a file first.');
    case 'no_published_version': return t('This agent has no published version yet.');
    case 'session_expired': return t('This test ended. Start a new one.');
    case 'too_many_tries': return t('This agent has been tried many times in a short while. Wait a minute, then try again.');
    case 'try_running': return t('The agent is still working on your last message.');
    case 'not_found': return t('This agent is no longer available.');
    case 'case_exists': return t('A test case with this name is already in the set. Choose another name.');
    case 'no_cases': return t('This agent has no test cases yet. Run a test, then save it as a test case.');
    case 'too_many_evaluations': return t('Test cases were run many times in a short while. Wait a few minutes, then try again.');
    case 'offline': return t("Can't reach EZOFIS. Check your internet connection and try again.");
    default: return t('The agent could not be tried just now. Try again in a moment.');
  }
}

function useAgents() {
  const { live, session } = useStore();
  const tenant = session && session.tenantId;
  const fresh = cache && cache.tenant === tenant ? cache : null;
  const [state, setState] = useState(() => (fresh ? { ...fresh, loading: false } : { list: [], status: null, loading: true, error: '' }));
  const load = useCallback(() => {
    if (!live) return Promise.resolve();
    setState((s) => ({ ...s, loading: true, error: '' }));
    return Promise.all([agentsApi.status().catch(() => null), agentsApi.list()])
      .then(([status, list]) => { cache = { tenant, list, status }; setState({ list, status, loading: false, error: '' }); })
      .catch((e) => setState((s) => ({ ...s, loading: false, error: tryErrorCode(e) })));
  }, [live, tenant]);
  useEffect(() => { if (!fresh) load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...state, load, live };
}

export function Agents() {
  const nav = useNavigate();
  const { list, status, loading, error, load, live } = useAgents();
  const [q, setQ] = useState('');
  const shown = list.filter((a) => !q.trim() || (a.name + ' ' + a.description).toLowerCase().includes(q.trim().toLowerCase()));
  const canTry = !status || status.permissions.includes('create');
  useEffect(() => { markAgentsSeen(); }, []);
  return (
    <div className="screen">
      <TopBar title={t('Agents')} sub={live && list.length ? t('{n} ready to try', { n: list.length }) : undefined} back right={live ? <RefreshBtn label={t('Refresh agents')} onClick={load} /> : <span />} />
      <div className="content">
        {!live ? (
          <div className="empty"><Sparkle size={40} color="#CFC8DC" />{t("Sign in to try your organization's agents.")}</div>
        ) : (
          <>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>{t('Pick an agent and try it with your own message or file. It is only a test: no request is created.')}</p>
            <div className="agent-hint" role="note">
              <span className="agent-hint-ic"><Icon name="globe" size={18} /></span>
              <span className="grow">{t('To create, edit or manage agents, use EZOFIS in a browser at {host}. The app is for trying them.', { host: WEB_HOST })}</span>
            </div>
            {status && !status.enabled ? <div className="notice info"><Icon name="help" size={18} /><span className="grow">{t('Agents are not switched on for your organization yet.')}</span></div> : null}
            {status && status.enabled && !canTry ? <div className="notice warn"><Icon name="lock" size={18} /><span className="grow">{t('You can see the agents, but trying them needs permission. Ask your administrator.')}</span></div> : null}
            {list.length > 6 ? <input className="input" type="search" placeholder={t('Search agents')} aria-label={t('Search agents')} value={q} onChange={(e) => setQ(e.target.value)} /> : null}
            {error ? <div className="notice bad"><Icon name="warn" size={18} /><span className="grow">{error === 'forbidden' ? t("You don't have access to agents in EZOFIS.") : errorText(error)}</span></div> : null}
            {loading && !list.length ? [0, 1, 2].map((i) => <div key={i} className="skel" style={{ height: 92 }} />) : null}
            {!loading && !error && !list.length ? <div className="empty"><Sparkle size={40} color="#CFC8DC" />{t('No agents are published in your organization yet. Agents are built on {host}.', { host: WEB_HOST })}</div> : null}
            {!loading && list.length && !shown.length ? <div className="empty">{t('No agents match “{q}”.', { q: clip(q) })}</div> : null}
            <div className="agent-list">
              {shown.map((a) => (
                <button key={a.slug} type="button" className="card agent-card" onClick={() => nav('/app/agents/' + encodeURIComponent(a.slug))}>
                  <span className="agent-ic"><Sparkle size={20} color="currentColor" /></span>
                  <span className="agent-main">
                    <span className="agent-n">{a.name}</span>
                    {a.description ? <span className="agent-d">{a.description}</span> : null}
                    <span className="agent-tags">
                      {a.version ? <Pill tone="t" solid>{t('Version {n}', { n: a.version })}</Pill> : null}
                      {a.managed ? <Pill tone="neu" solid>EZOFIS</Pill> : null}
                      {isChatAgent(a) ? <Pill tone="warn" solid>{t('Chat')}</Pill> : null}
                    </span>
                  </span>
                  <Icon name="chevR" size={18} color="#5E5873" />
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const STATUS = {
  done: { tone: 'ok', label: 'Done', icon: 'checkCircle' },
  needs_review: { tone: 'warn', label: 'Needs a person', icon: 'user' },
  failed: { tone: 'bad', label: "Didn't work", icon: 'warn' },
  running: { tone: 'neu', label: 'Working…', icon: 'clock' },
};

/** One value of the answer: text, chips for a short list, a group of fields, or a list of items as small cards. */
function NodeView({ node }) {
  if (node.kind === 'text') return <span className="agent-v">{node.text}</span>;
  if (node.kind === 'chips') return <span className="agent-chips">{node.items.map((x, i) => <span key={i} className="agent-chip">{x}</span>)}</span>;
  if (node.kind === 'group') {
    return (
      <dl className="agent-group">
        {node.fields.map((f) => {
          const block = f.node.kind === 'group' || f.node.kind === 'items' || !f.label;
          return (
            <div key={f.key} className={block ? 'block' : undefined}>
              {f.label ? <dt>{f.label}{f.node.kind === 'items' ? <span className="cnt">{f.node.items.length}</span> : null}</dt> : null}
              <dd><NodeView node={f.node} /></dd>
            </div>
          );
        })}
      </dl>
    );
  }
  return (
    <ol className="agent-items">
      {node.items.map((x, i) => <li key={i}><span className="agent-item-n">{i + 1}</span><NodeView node={x} /></li>)}
    </ol>
  );
}
function Field({ label, node, headline }) {
  const count = node.kind === 'items' ? node.items.length : 0;
  return (
    <div className={'agent-field' + (headline ? ' hl' : '') + (node.kind === 'group' || node.kind === 'items' ? ' block' : '')}>
      <div className="agent-field-l">{label}{count ? <span className="cnt">{count}</span> : null}</div>
      <div className="agent-field-v"><NodeView node={node} /></div>
    </div>
  );
}

/** The latest answer: what the agent decided, its details, checks, steps and (admins only) the technical details. */
function ResultView({ a, schema }) {
  const [steps, setSteps] = useState(false);
  const st = STATUS[a.status] || STATUS.done;
  const rows = a.output ? answerRows(a.output, schema) : [];
  const { passed, failed } = checkCounts(a);
  return (
    <>
      <div className={'card agent-hero ' + st.tone} aria-live="polite" data-testid="agent-result">
        <div className="agent-hero-top">
          <span className="agent-hero-ic"><Icon name={st.icon} size={22} /></span>
          <span className="agent-hero-t">{t('Result')}</span>
          <Pill tone={st.tone} solid>{t(st.label)}</Pill>
        </div>
        {a.summary ? <p className="agent-sum">{a.summary}</p> : null}
        {a.label ? <p className="muted agent-ran">{a.label}</p> : null}
      </div>
      {a.status === 'needs_review' ? <div className="notice warn"><Icon name="user" size={18} /><span className="grow">{t('On a real request the agent would send this to a person to review.')}</span></div> : null}

      {a.status !== 'failed' ? (
        <section className="card agent-sec" aria-label={t('What the agent decided')}>
          <h3 className="agent-sec-h">{t('What the agent decided')}</h3>
          {rows.length ? (
            <div className="agent-fields">
              {rows.map((r) => <Field key={r.key} label={r.label} node={r.node} headline={r.headline} />)}
            </div>
          ) : <p className="muted agent-none">{t('This run returned no details.')}</p>}
        </section>
      ) : null}

      <section className="card agent-sec" aria-label={t('Checks')}>
        <h3 className="agent-sec-h">
          {!a.checks.length ? t('Checks') : failed ? t('Checks: {p} passed, {f} failed', { p: passed, f: failed }) : t('Checks: all {n} passed', { n: passed })}
        </h3>
        {a.checks.length ? a.checks.map((c, i) => (
          <div key={i} className={'agent-check ' + (c.ok ? 'ok' : c.warning ? 'warn' : 'bad')}>
            <Icon name={c.ok ? 'checkCircle' : 'warn'} size={18} />
            <span><b>{c.ok ? t('Passed') : c.warning ? t('Warning') : t('Failed')}:</b> {c.text}</span>
          </div>
        )) : <p className="muted agent-none">{t('No checks ran on this answer.')}</p>}
      </section>

      {a.steps.length ? (
        <section className="card agent-sec agent-steps-card">
          <button type="button" className="agent-disc" aria-expanded={steps} onClick={() => setSteps(!steps)}>
            <Icon name="list" size={18} />
            <span className="grow">{t('What the agent did, step by step ({n})', { n: a.steps.length })}</span>
            <span className={'agent-chev' + (steps ? ' open' : '')}><Icon name="chevD" size={18} /></span>
          </button>
          {steps ? <ol className="agent-steps">{a.steps.map((x, i) => <li key={i}>{x}</li>)}</ol> : null}
        </section>
      ) : null}

      {a.admin ? (
        <section className="agent-admin" data-testid="agent-admin">
          <div className="agent-admin-h">{t('Technical details (administrators only)')}</div>
          <dl>
            {a.admin.seconds != null ? <><dt>{t('Time')}</dt><dd>{t('Done in {n} seconds', { n: a.admin.seconds })}</dd></> : null}
            {a.admin.tokensIn != null || a.admin.tokensOut != null ? <><dt>{t('Tokens')}</dt><dd>{t('{a} in, {b} out', { a: a.admin.tokensIn || 0, b: a.admin.tokensOut || 0 })}</dd></> : null}
            {a.admin.model ? <><dt>{t('Model')}</dt><dd>{a.admin.model}</dd></> : null}
            {a.admin.version != null || a.version != null ? <><dt>{t('Version')}</dt><dd>{a.admin.version ?? a.version}</dd></> : null}
            {a.admin.limits ? <><dt>{t('Limits')}</dt><dd>{a.admin.limits}</dd></> : null}
            {a.admin.runId ? <><dt>{t('Run id')}</dt><dd>{a.admin.runId}</dd></> : null}
          </dl>
        </section>
      ) : null}
    </>
  );
}

function SentBubble({ sent }) {
  return (
    <div className="agent-me">
      {sent.message ? <p>{sent.message}</p> : null}
      {Object.entries(sent.fields).map(([k, v]) => <p key={k} className="agent-me-f"><b>{k}:</b> {v}</p>)}
      {sent.files.map((n) => <p key={n} className="agent-me-f"><Icon name="clip" size={14} /> {n}</p>)}
      {!sent.message && !Object.keys(sent.fields).length && !sent.files.length ? <p className="agent-me-f">{t('Sent fields and files without a message.')}</p> : null}
    </div>
  );
}

/** Save one turn as a test case: its input plus the answer the person marks as right. */
function SaveCaseSheet({ open, onClose, slug, session, turn, onSaved }) {
  const { showToast } = useStore();
  const [name, setName] = useState('');
  const [expected, setExpected] = useState('');
  const [important, setImportant] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    if (!open || !turn) return;
    setName(clip(turn.sent.message || turn.sent.files[0] || t('Test case'), 60));
    setExpected(decisionOf(turn.answer)); setImportant(false); setErr('');
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    if (!name.trim()) { setErr(t('Give the test case a name.')); return; }
    setBusy(true); setErr('');
    try {
      const r = await agentsApi.saveCase(slug, session, { name, turn: turn.answer.turn, expected, important });
      showToast(t('Saved as “{name}” in the test set “{set}”.', { name: r.caseName, set: r.setName || t('Saved from Try it') }));
      onSaved(); onClose();
    } catch (e) {
      const c = tryErrorCode(e);
      setErr(c === 'session_expired' ? t('This test ended, so this answer can no longer be saved. Run it again and save the new answer.') : c === 'forbidden' ? t('You need permission to edit this agent to save test cases.') : c === 'case_exists' ? errorText(c) : t('The test case could not be saved.'));
    } finally { setBusy(false); }
  };
  return (
    <Sheet open={open} onClose={onClose} title={t('Save as test case')}>
      <div className="agent-form">
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t('Keeps this input and the answer you expect, so you can run it again later with Run all cases.')}</p>
        <label className="field"><span className="lab">{t('Name')}</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} disabled={busy} /></label>
        <label className="field"><span className="lab">{t('The right answer')}</span><input className="input" value={expected} onChange={(e) => setExpected(e.target.value)} placeholder={t('For example: approve')} disabled={busy} />
          <span className="muted" style={{ fontSize: 12 }}>{t('If the agent got it wrong, write the right answer here.')}</span></label>
        <label className="mcp-tick"><input type="checkbox" checked={important} onChange={(e) => setImportant(e.target.checked)} disabled={busy} /><span>{t('Important case: it must always be right')}</span></label>
        {err ? <div className="notice bad" role="alert"><Icon name="warn" size={18} /><span className="grow">{err}</span></div> : null}
        <button type="button" className="btn primary full" onClick={save} disabled={busy}>{busy ? <span className="spinner" style={{ borderTopColor: '#fff' }} /> : <Icon name="check" size={20} />}{t('Save test case')}</button>
      </div>
    </Sheet>
  );
}

const RESULT = { right: ['ok', 'Right'], different: ['bad', 'Different'], not_run: ['neu', 'Not run'], error: ['warn', 'Error'] };
const pct = (v) => (v == null ? '–' : v + '%');
const nCases = (n) => (n === 1 ? t('1 case') : t('{n} cases', { n }));

/** Run all cases: the agent's saved test cases on the published version, with progress and why each passed or failed. */
function CasesPanel({ slug, agent, canEdit }) {
  const [sets, setSets] = useState(null);
  const [ev, setEv] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [why, setWhy] = useState(null); // { name, loading, data, error }

  useEffect(() => {
    if (!canEdit) { setLoading(false); return undefined; }
    let off = false;
    Promise.all([agentsApi.testSets(slug), agentsApi.latestEvaluation(slug).catch(() => null)])
      .then(([s, e]) => { if (!off) { setSets(s); setEv(e); setLoading(false); } })
      .catch((e) => { if (!off) { setErr(errorText(tryErrorCode(e))); setLoading(false); } });
    return () => { off = true; };
  }, [slug, canEdit]);

  const running = ev && ev.state === 'running';
  useEffect(() => {
    if (!running) return undefined;
    let off = false;
    const timer = setInterval(() => { agentsApi.evaluation(slug, ev.id).then((e) => { if (!off) setEv(e); }).catch(() => {}); }, 3000);
    return () => { off = true; clearInterval(timer); };
  }, [running, slug, ev && ev.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const runAll = async () => {
    setBusy(true); setErr('');
    try { setEv(await agentsApi.runAllCases(slug, agent.versionId)); } catch (e) {
      const c = tryErrorCode(e);
      setErr(c === 'cases_need_files' ? t('Some cases cannot run here: they use a ticket or a file that was not saved with the case: {list}.', { list: casesNeedingFiles(e).join(', ') || '—' }) : c === 'forbidden' ? t('Running test cases needs permission to edit this agent. Ask your administrator.') : errorText(c));
    } finally { setBusy(false); }
  };
  const stop = async () => { setBusy(true); try { setEv(await agentsApi.cancelEvaluation(slug, ev.id)); } catch (e) { setErr(errorText(tryErrorCode(e))); } finally { setBusy(false); } };
  const openWhy = (c) => {
    setWhy({ name: c.name, loading: true });
    agentsApi.why(slug, ev.id, c.id).then((d) => setWhy({ name: c.name, data: d })).catch(() => setWhy({ name: c.name, error: true }));
  };

  if (!canEdit) return <div className="notice warn"><Icon name="lock" size={18} /><span className="grow">{t('Running test cases needs permission to edit this agent. Ask your administrator.')}</span></div>;
  if (loading) return <><div className="skel" style={{ height: 110 }} /><div className="skel" style={{ height: 160 }} /></>;
  const total = (sets || []).reduce((n, x) => n + x.count, 0);
  const st = ev ? ev.state : '';
  return (
    <>
      <section className="card agent-sec">
        <div className="agent-hero-top"><span className="agent-hero-ic t"><Icon name="list" size={20} /></span><span className="agent-hero-t">{t('Test cases')}</span>
          {total ? <Pill tone="t" solid>{nCases(total)}</Pill> : null}</div>
        {total ? (
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>{(sets || []).length > 1 ? t('{n} cases in {m} test sets.', { n: total, m: sets.length }) : t('Runs every saved test case on the published version (version {n}) and shows which the agent got right. It never touches live requests.', { n: agent.version || '–' })}</p>
        ) : <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t('This agent has no test cases yet. Run a test, then save it as a test case.')}</p>}
        {total && (sets || []).length > 1 ? <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t('Runs every saved test case on the published version (version {n}) and shows which the agent got right. It never touches live requests.', { n: agent.version || '–' })}</p> : null}
        {running ? (
          <>
            <div className="agent-prog" role="progressbar" aria-valuemin={0} aria-valuemax={ev.total || 1} aria-valuenow={ev.done}><i style={{ width: `${ev.total ? Math.round((ev.done / ev.total) * 100) : 5}%` }} /></div>
            <p className="agent-prog-t"><span className="spinner" />{t('Running {done} of {total} cases…', { done: ev.done, total: ev.total || '…' })}</p>
            <button type="button" className="btn outline-grey full" onClick={stop} disabled={busy}><Icon name="close" size={18} />{t('Stop')}</button>
          </>
        ) : total ? (
          <button type="button" className="btn primary full" onClick={runAll} disabled={busy} data-testid="agent-run-all">
            {busy ? <span className="spinner" style={{ borderTopColor: '#fff' }} /> : <Icon name="refresh" size={20} />}{ev ? t('Run all cases again') : t('Run all cases')}
          </button>
        ) : null}
      </section>
      {err ? <div className="notice bad" role="alert"><Icon name="warn" size={18} /><span className="grow">{err}</span></div> : null}

      {ev && !running ? (
        <>
          <section className="card agent-sec" aria-label={t('Last run')}>
            <div className="row-between" style={{ gap: 8 }}>
              <h3 className="agent-sec-h">{t('Last run')}{ev.version ? ' · ' + t('Version {n}', { n: ev.version }) : ''}</h3>
              <Pill tone={st === 'completed' ? 'ok' : st === 'failed' ? 'bad' : 'warn'} solid>{st === 'completed' ? t('Finished') : st === 'failed' ? t("Didn't work") : t('Stopped')}</Pill>
            </div>
            {ev.outOfDate ? <p className="muted" style={{ margin: 0, fontSize: 12 }}>{t('The agent changed after this run.')}</p> : null}
            {ev.meters ? (
              <div className="agent-meters">
                {ev.meters.correct ? <div className={'agent-meter ' + (ev.meters.correct.ok ? 'ok' : 'bad')}><b>{pct(ev.meters.correct.value)}</b><span>{t('Correct decisions')}</span>{ev.meters.correct.threshold != null ? <small>{t('Needs {n}', { n: pct(ev.meters.correct.threshold) })}</small> : null}</div> : null}
                {ev.meters.important && ev.meters.important.count ? <div className={'agent-meter ' + (ev.meters.important.ok ? 'ok' : 'bad')}><b>{pct(ev.meters.important.value)}</b><span>{t('Important cases')}</span><small>{nCases(ev.meters.important.count)}</small></div> : null}
              </div>
            ) : null}
          </section>
          {ev.cases.length ? (
            <div className="agent-cases">
              {ev.cases.map((c) => {
                const [tone, label] = RESULT[c.result];
                return (
                  <button key={c.id} type="button" className="card agent-case" onClick={() => openWhy(c)}>
                    <span className={'agent-case-dot ' + tone}><Icon name={c.result === 'right' ? 'checkCircle' : 'warn'} size={18} /></span>
                    <span className="agent-main">
                      <span className="agent-n">{c.name}</span>
                      {c.why ? <span className="agent-d">{c.why}</span> : null}
                      <span className="agent-tags"><Pill tone={tone} solid>{t(label)}</Pill>{c.important ? <Pill tone="warn">{t('Important')}</Pill> : null}{c.runs > 1 ? <Pill tone="neu">{t('{a} of {b} runs right', { a: c.runsRight, b: c.runs })}</Pill> : null}</span>
                    </span>
                    <Icon name="chevR" size={18} color="#5E5873" />
                  </button>
                );
              })}
            </div>
          ) : null}
        </>
      ) : null}

      <Sheet open={!!why} onClose={() => setWhy(null)} title={why ? why.name : ''}>
        {why && why.loading ? <div className="skel" style={{ height: 120 }} /> : null}
        {why && why.error ? <div className="notice bad"><Icon name="warn" size={18} /><span className="grow">{t('Could not load why this case passed or failed.')}</span></div> : null}
        {why && why.data ? (
          <div className="agent-form">
            {why.data.summary ? <p className="agent-sum" style={{ margin: 0 }}>{why.data.summary}</p> : null}
            <dl className="agent-kv">
              <div><dt>{t('Expected')}</dt><dd>{why.data.expected || '—'}</dd></div>
              <div className="hl"><dt>{t('The agent answered')}</dt><dd>{why.data.got || '—'}</dd></div>
            </dl>
            {why.data.reasons.filter((r) => r !== why.data.summary).map((r, i) => <p key={i} className="muted" style={{ margin: 0, fontSize: 13 }}>{r}</p>)}
            {why.data.suggestion ? <div className="notice info"><Icon name="help" size={18} /><span className="grow">{why.data.suggestion}</span></div> : null}
            {why.data.steps.length ? <><div className="sec-label" style={{ margin: 0 }}>{t('What the agent did, step by step ({n})', { n: why.data.steps.length })}</div><ol className="agent-steps">{why.data.steps.map((x, i) => <li key={i}>{x}</li>)}</ol></> : null}
          </div>
        ) : null}
      </Sheet>
    </>
  );
}

// While the agent runs: what it is doing, in plain words, instead of a "Sending" button.
function Working({ phase, startedAt, files }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id); }, []);
  const secs = Math.max(0, Math.round((now - startedAt) / 1000));
  const steps = [
    files ? t('Uploading your file') : t('Sending what you wrote'),
    t('The agent is reading it'),
    t('Checking the details'),
    t('Preparing the answer'),
  ];
  const at = phase === 'upload' ? 0 : Math.min(3, 1 + Math.floor(secs / 6));
  return (
    <div className="card agent-working" role="status" aria-live="polite" data-testid="agent-working">
      <div className="agent-working-top">
        <span className="agent-orb"><Sparkle size={22} color="#fff" /></span>
        <div style={{ minWidth: 0 }}>
          <div className="agent-working-t">{t('The agent is working on it')}</div>
          <div className="muted" style={{ fontSize: 12 }}>{t('{n} s', { n: secs })}{secs > 20 ? ' · ' + t('Large files can take a few minutes. Keep this page open.') : ''}</div>
        </div>
      </div>
      <ol className="agent-phases">
        {steps.map((x, i) => (
          <li key={i} className={i < at ? 'done' : i === at ? 'now' : ''}>
            <span className="agent-phase-dot">{i < at ? <Icon name="check" size={14} stroke={3} /> : i === at ? <span className="spinner" /> : null}</span>{x}
          </li>
        ))}
      </ol>
    </div>
  );
}

export function AgentTry() {
  const { slug } = useParams();
  const { showToast } = useStore();
  const { list, status, loading, error, live } = useAgents();
  const agent = list.find((a) => a.slug === slug);
  const [inputs, setInputs] = useState(null);
  const [fields, setFields] = useState({});
  const [msg, setMsg] = useState('');
  const [files, setFiles] = useState([]);
  const [turns, setTurns] = useState([]); // [{ sent: {message, fields, files, fileObjs}, answer, saved }]
  const [view, setView] = useState('try'); // try | conversation | cases
  const [work, setWork] = useState(null); // { phase: 'upload'|'run', startedAt, files }
  const [err, setErr] = useState('');
  const [saveOpen, setSaveOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const [more, setMore] = useState(false);
  const sessionRef = useRef('');
  const pickRef = useRef(null);
  const topRef = useRef(null);
  const followRef = useRef(null);

  useEffect(() => { if (agent) agentsApi.inputs(agent.versionId).then(setInputs); }, [agent && agent.versionId]); // eslint-disable-line react-hooks/exhaustive-deps
  // Leaving the page ends the test session (and deletes its sample files on the server).
  useEffect(() => () => { if (sessionRef.current) agentsApi.end(slug, sessionRef.current); }, [slug]);

  const lastTurn = turns.length ? turns[turns.length - 1] : null;
  const last = lastTurn ? lastTurn.answer : null;
  const running = Boolean(last && last.status === 'running');
  const busy = Boolean(work);
  // A slow turn answers "running": read the session every 3 seconds until it changes.
  useEffect(() => {
    if (!running || !sessionRef.current) return undefined;
    let off = false;
    const timer = setInterval(() => {
      agentsApi.read(slug, sessionRef.current).then((a) => {
        if (off || a.status === 'running') return;
        setTurns((ts) => ts.map((x, i) => (i === ts.length - 1 ? { ...x, answer: a } : x)));
      }).catch((e) => { if (!off) { const c = tryErrorCode(e); if (c !== 'offline') { setErr(errorText(c)); setTurns((ts) => ts.map((x, i) => (i === ts.length - 1 ? { ...x, answer: { ...x.answer, status: 'failed', summary: '' } } : x))); } } });
    }, 3000);
    return () => { off = true; clearInterval(timer); };
  }, [running, slug]);

  const canFollow = Boolean(last && last.followUp && !running && sessionRef.current);
  const scrollTop = () => { if (topRef.current) topRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' }); };

  const pick = (e) => {
    const chosen = Array.from(e.target.files || []);
    e.target.value = '';
    const big = chosen.filter((f) => f.size > MAX_FILE_MB * 1048576);
    if (big.length) showToast(t('{name} is larger than {mb} MB.', { name: big[0].name, mb: MAX_FILE_MB }), { tone: 'bad' });
    setFiles((cur) => [...cur, ...chosen.filter((f) => f.size <= MAX_FILE_MB * 1048576)].slice(0, MAX_FILES));
  };

  // One call: a new test (turn 1) or a follow-up in the same session.
  const send = async ({ message, fields: filled, fileObjs, follow }) => {
    if (busy || running) return false;
    if (!message && !Object.keys(filled).length && !fileObjs.length) { setErr(errorText('invalid')); return false; }
    setErr('');
    const work0 = Date.now();
    setWork({ phase: fileObjs.length ? 'upload' : 'run', startedAt: work0, files: fileObjs.length > 0, follow });
    try {
      const uploaded = fileObjs.length ? await agentsApi.upload(fileObjs) : [];
      setWork((w) => (w ? { ...w, phase: 'run' } : w));
      const input = { message, fields: filled, files: uploaded };
      const answer = follow ? await agentsApi.turn(slug, sessionRef.current, input) : await agentsApi.start(slug, input);
      sessionRef.current = answer.session || sessionRef.current;
      const turn = { sent: { message, fields: filled, files: fileObjs.map((f) => f.name), fileObjs }, answer, at: work0 };
      setTurns((ts) => (follow ? [...ts, turn] : [turn]));
      return true;
    } catch (e) {
      const c = tryErrorCode(e);
      if (c === 'session_expired') sessionRef.current = '';
      setErr(errorText(c));
      return false;
    } finally { setWork(null); }
  };

  const run = async () => {
    const filled = Object.fromEntries(Object.entries(fields).filter(([, v]) => String(v).trim()));
    scrollTop();
    if (await send({ message: msg.trim(), fields: filled, fileObjs: files, follow: false })) { setView('try'); scrollTop(); }
  };
  const followUp = async () => {
    if (await send({ message: msg.trim(), fields: {}, fileObjs: [], follow: true })) setMsg('');
  };
  const endSession = () => { if (sessionRef.current) agentsApi.end(slug, sessionRef.current); sessionRef.current = ''; };
  // Try again: the same input once more, in a new session (the old session's sample files are gone, so they are sent again).
  const again = async () => {
    const first = turns[0];
    if (!first) return;
    endSession(); scrollTop();
    if (await send({ message: first.sent.message, fields: first.sent.fields, fileObjs: first.sent.fileObjs, follow: false })) setView('try');
  };
  // New test: back to an empty form.
  const restart = () => { endSession(); setTurns([]); setMsg(''); setFiles([]); setFields({}); setErr(''); setView('try'); scrollTop(); };
  const goFollow = () => { setView('conversation'); setMsg(''); setTimeout(() => { if (followRef.current) { followRef.current.focus(); followRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' }); } }, 80); };
  const open = (v) => { setMenu(false); if (v === 'new') restart(); else { setView(v); scrollTop(); } };

  const title = agent ? agent.name : t('Agent');
  if (!live) return <div className="screen"><TopBar title={t('Agents')} back="/app/agents" /><div className="content"><div className="empty">{t("Sign in to try your organization's agents.")}</div></div></div>;
  if (!agent) {
    return (
      <div className="screen">
        <TopBar title={t('Agents')} back="/app/agents" />
        <div className="content">{loading ? <div className="skel" style={{ height: 120 }} /> : <div className="notice bad"><Icon name="warn" size={18} /><span className="grow">{error ? errorText(error) : errorText('not_found')}</span></div>}</div>
      </div>
    );
  }
  const perms = status ? status.permissions : null;
  const canTry = !perms || perms.includes('create');
  const canEdit = !perms || perms.includes('edit');
  const chat = isChatAgent(agent);
  const fieldNames = (inputs && inputs.fields) || [];
  const acceptsFiles = Boolean(inputs && inputs.acceptsFiles);
  const longDesc = agent.description.length > 90;
  const errBox = err ? <div className="notice bad" role="alert"><Icon name="warn" size={18} /><span className="grow">{err}</span></div> : null;
  const menuItems = [
    { id: 'try', icon: 'agent', label: t('Try it'), sub: t('Run the agent and see its answer') },
    { id: 'conversation', icon: 'chat', label: t('Conversation'), sub: turns.length === 1 ? t('1 message in this test') : turns.length ? t('{n} messages in this test', { n: turns.length }) : t('Every message and answer of this test') },
    { id: 'cases', icon: 'list', label: t('Run all cases'), sub: t('Run the saved test cases') },
  ];
  const viewTitle = view === 'conversation' ? t('Conversation') : view === 'cases' ? t('Run all cases') : '';

  const compose = canTry && !chat ? (
    <div className="card agent-compose" aria-label={t('Try it')}>
      {fieldNames.map((f) => (
        <label key={f} className="field">
          <span className="lab">{humanise(f)}</span>
          <input className="input" value={fields[f] || ''} onChange={(e) => setFields({ ...fields, [f]: e.target.value })} disabled={busy} />
        </label>
      ))}
      <textarea className="input" rows={4} value={msg} onChange={(e) => setMsg(e.target.value)} disabled={busy} aria-label={t('Message')}
        placeholder={fieldNames.length ? t('Write what a person would send. The agent looks for: {list}.', { list: fieldNames.map(humanise).join(', ') }) : t('Write what a person would send to the agent.')} />
      {acceptsFiles ? (
        <>
          {files.map((f, i) => (
            <div key={f.name + i} className="agent-file"><Icon name="file" size={18} /><span className="grow">{f.name}</span>
              <button type="button" className="icon-btn" aria-label={t('Remove {name}', { name: f.name })} onClick={() => setFiles(files.filter((_, j) => j !== i))} disabled={busy}><Icon name="close" size={18} /></button>
            </div>
          ))}
          <input ref={pickRef} type="file" multiple hidden onChange={pick} />
          {files.length < MAX_FILES ? <button type="button" className="btn outline-grey small" onClick={() => pickRef.current && pickRef.current.click()} disabled={busy}><Icon name="clip" size={18} />{t('Add a file')}</button> : null}
          <p className="muted" style={{ margin: 0, fontSize: 12 }}>{t('Up to {n} files, {mb} MB each. They are deleted when the test ends.', { n: MAX_FILES, mb: MAX_FILE_MB })}</p>
        </>
      ) : null}
      {errBox}
      <button type="button" className="btn primary full" onClick={run} disabled={busy} data-testid="agent-run">
        <Sparkle size={20} color="#fff" />{t('Run the agent')}
      </button>
    </div>
  ) : null;

  const processing = (work && !work.follow) || (running && view === 'try');
  return (
    <div className="screen">
      <TopBar title={title} sub={agent.version ? t('Version {n}', { n: agent.version }) : undefined} back="/app/agents"
        right={<button type="button" className="icon-btn agent-menu-btn" aria-label={t('More options')} onClick={() => setMenu(true)} data-testid="agent-menu"><Icon name="more" size={22} stroke={3} /></button>} />
      <div className="content agent-try">
        <div ref={topRef} />
        {view === 'try' ? (
          <div className="agent-head-c">
            <span className="agent-ic"><Sparkle size={20} color="currentColor" /></span>
            <div style={{ minWidth: 0, flex: 1 }}>
              {agent.description ? <p className={'agent-desc' + (more ? ' open' : '')}>{agent.description}</p> : <p className="agent-desc">{t('Try this agent with your own message or file.')}</p>}
              {longDesc ? <button type="button" className="agent-more" onClick={() => setMore(!more)}>{more ? t('Show less') : t('Show more')}</button> : null}
            </div>
          </div>
        ) : (
          <div className="agent-view-h">
            <button type="button" className="agent-back" onClick={() => setView('try')}><Icon name="back" size={18} />{t('Try it')}</button>
            <h2>{viewTitle}</h2>
          </div>
        )}
        {!canTry ? <div className="notice warn"><Icon name="lock" size={18} /><span className="grow">{t('Trying agents needs permission. Ask your administrator.')}</span></div> : null}
        {chat ? <div className="notice warn"><Icon name="help" size={18} /><span className="grow">{t('This is a chat agent: it fills a workflow form. Try it on {host}, where you pick the form.', { host: WEB_HOST })}</span></div> : null}

        {view === 'try' ? (
          processing ? (
            <Working phase={work ? work.phase : 'run'} startedAt={work ? work.startedAt : (lastTurn && lastTurn.at) || Date.now()} files={work ? work.files : false} />
          ) : !last ? (
            <>
              {compose}
              <p className="agent-note"><Icon name="shield" size={16} />{t('A test on the published version: no request is created and nothing live changes.')}</p>
            </>
          ) : (
            <>
              <ResultView a={last} schema={inputs && inputs.outputSchema} />
              {errBox}
              <div className="agent-actions">
                <button type="button" className="btn primary" onClick={again} disabled={busy || !canTry} data-testid="agent-again"><Icon name="refresh" size={18} />{t('Try again')}</button>
                {canFollow ? <button type="button" className="btn outline-grey agent-ib" onClick={goFollow} disabled={busy} aria-label={t('Follow up')} title={t('Follow up')} data-testid="agent-follow"><Icon name="chat" size={20} /></button> : null}
                {canEdit && sessionRef.current && last.status !== 'failed' ? (
                  <button type="button" className={'btn outline-grey agent-ib' + (lastTurn.saved ? ' saved' : '')} onClick={() => setSaveOpen(true)} disabled={busy || lastTurn.saved}
                    aria-label={lastTurn.saved ? t('Saved as a test case') : t('Save as test case')} title={lastTurn.saved ? t('Saved as a test case') : t('Save as test case')} data-testid="agent-save"><Icon name={lastTurn.saved ? 'check' : 'plus'} size={20} /></button>
                ) : null}
                <button type="button" className="btn outline-grey agent-ib" onClick={restart} disabled={busy} aria-label={t('New test')} title={t('New test')} data-testid="agent-new"><Icon name="edit" size={20} /></button>
              </div>
            </>
          )
        ) : null}

        {view === 'conversation' ? (
          !turns.length && !work ? (
            <div className="empty"><Icon name="chat" size={36} color="#CFC8DC" />{t('Nothing has run yet. Run a test from Try it.')}</div>
          ) : (
            <>
              <ol className="agent-convo" aria-label={t('Conversation')}>
                {turns.map((x, i) => {
                  const st = STATUS[x.answer.status] || STATUS.done;
                  return (
                    <li key={i}>
                      <SentBubble sent={x.sent} />
                      <div className="agent-reply">
                        <span className="agent-ans-h"><Sparkle size={14} />{t('The agent')}<Pill tone={st.tone}>{t(st.label)}</Pill></span>
                        <p>{x.answer.status === 'running' ? t('Working on it…') : x.answer.summary || '—'}</p>
                        {x.answer.status !== 'running' && i === turns.length - 1 ? <button type="button" className="text-btn" onClick={() => setView('try')}>{t('See the full result')}</button> : null}
                      </div>
                    </li>
                  );
                })}
                {work && work.follow ? <li><div className="agent-reply agent-typing" role="status"><span className="agent-dots"><i /><i /><i /></span>{t('The agent is working on it')}</div></li> : null}
              </ol>
              {errBox}
              {canFollow || (work && work.follow) ? (
                <div className="card agent-compose agent-follow">
                  <textarea ref={followRef} className="input" rows={2} value={msg} onChange={(e) => setMsg(e.target.value)} disabled={busy} aria-label={t('Follow up')} placeholder={t('Ask a follow-up question.')} />
                  <button type="button" className="btn primary agent-ib" onClick={followUp} disabled={busy || !msg.trim()} aria-label={t('Send')} data-testid="agent-send"><Icon name="send" size={20} /></button>
                </div>
              ) : !running ? (
                <div className="agent-ended"><p className="muted" style={{ margin: 0, fontSize: 13 }}>{t('This agent does not take follow-up questions.')}</p><button type="button" className="btn neutral full" onClick={restart}>{t('Start a new test')}</button></div>
              ) : null}
            </>
          )
        ) : null}

        {view === 'cases' ? <CasesPanel slug={slug} agent={agent} canEdit={canEdit} /> : null}
      </div>
      <Sheet open={menu} onClose={() => setMenu(false)} title={agent.name}>
        <div className="agent-menu" role="menu">
          {menuItems.map((m) => (
            <button key={m.id} type="button" role="menuitem" className={'agent-menu-i' + (view === m.id ? ' on' : '')} onClick={() => open(m.id)}>
              <span className="agent-menu-ic"><Icon name={m.icon} size={20} /></span>
              <span className="agent-main"><span className="agent-n">{m.label}</span><span className="agent-d">{m.sub}</span></span>
              {view === m.id ? <Icon name="check" size={18} /> : null}
            </button>
          ))}
          {turns.length ? (
            <button type="button" role="menuitem" className="agent-menu-i" onClick={() => open('new')}>
              <span className="agent-menu-ic"><Icon name="edit" size={20} /></span>
              <span className="agent-main"><span className="agent-n">{t('New test')}</span><span className="agent-d">{t('Clear this test and start again')}</span></span>
            </button>
          ) : null}
        </div>
      </Sheet>
      <SaveCaseSheet open={saveOpen} onClose={() => setSaveOpen(false)} slug={slug} session={sessionRef.current} turn={lastTurn}
        onSaved={() => setTurns((ts) => ts.map((x, i) => (i === ts.length - 1 ? { ...x, saved: true } : x)))} />
    </div>
  );
}
