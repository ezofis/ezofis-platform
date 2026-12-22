import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useStore } from '../store.jsx';
import { WEB_HOST } from '../api.js';
import { MAX_FILE_MB } from '../wf.js';
import { agentsApi, answerRows, isChatAgent, tryErrorCode } from '../agents.js';
import { t } from '../i18n.js';
import { Icon, Pill, RefreshBtn, Sparkle, TopBar, clip } from '../ui.jsx';

// Agents: the organization's published agents and "Try it" on one of them (a test run on the published version: no
// workflow, no request, nothing saved but the run record). Building, editing and publishing agents stay on the web.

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
  return (
    <div className="screen">
      <TopBar title={t('Agents')} sub={live && list.length ? t('{n} ready to try', { n: list.length }) : undefined} back right={live ? <RefreshBtn label={t('Refresh agents')} onClick={load} /> : <span />} />
      <div className="content">
        {!live ? (
          <div className="empty"><Sparkle size={40} color="#CFC8DC" />{t("Sign in to try your organization's agents.")}</div>
        ) : (
          <>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>{t('Pick an agent and try it with your own message or file. It is only a test: no request is created.')}</p>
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
  done: ['ok', 'Done'],
  needs_review: ['warn', 'Needs a person'],
  failed: ['bad', "Didn't work"],
  running: ['neu', 'Working…'],
};

function Answer({ a, schema }) {
  const [steps, setSteps] = useState(false);
  const [tone, label] = STATUS[a.status] || STATUS.done;
  const rows = a.output ? answerRows(a.output, schema) : [];
  return (
    <div className="card agent-ans" aria-live="polite">
      <div className="row-between" style={{ gap: 8 }}>
        <span className="agent-ans-h"><Sparkle size={16} />{t('The agent')}</span>
        <Pill tone={tone} solid>{t(label)}</Pill>
      </div>
      {a.label ? <p className="muted agent-ran">{a.label}</p> : null}
      {a.status === 'running' ? (
        <div className="agent-wait"><span className="spinner" /><span>{t('Working on it. Large files can take a few minutes. Keep this page open.')}</span></div>
      ) : (
        <>
          {a.summary ? <p className="agent-sum">{a.summary}</p> : null}
          {a.status === 'needs_review' ? <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t('On a real request the agent would send this to a person to review.')}</p> : null}
          {rows.length ? (
            <dl className="agent-kv">
              {rows.map((r) => <div key={r.key} className={r.headline ? 'hl' : undefined}><dt>{r.label}</dt><dd>{r.value}</dd></div>)}
            </dl>
          ) : null}
          {a.checks.length ? (
            <div className="agent-checks">
              <div className="sec-label" style={{ margin: 0 }}>{t('Checks')}</div>
              {a.checks.map((c, i) => (
                <div key={i} className={'agent-check ' + (c.ok ? 'ok' : c.warning ? 'warn' : 'bad')}>
                  <Icon name={c.ok ? 'checkCircle' : 'warn'} size={18} /><span>{c.text}</span>
                </div>
              ))}
            </div>
          ) : null}
          {a.steps.length ? (
            <>
              <button type="button" className="text-btn" aria-expanded={steps} onClick={() => setSteps(!steps)} style={{ alignSelf: 'flex-start' }}>{steps ? t('Hide the steps') : t('How it got there ({n} steps)', { n: a.steps.length })}</button>
              {steps ? <ol className="agent-steps">{a.steps.map((s, i) => <li key={i}>{s}</li>)}</ol> : null}
            </>
          ) : null}
        </>
      )}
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
  const [turns, setTurns] = useState([]); // [{ sent, answer }]
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const sessionRef = useRef('');
  const pickRef = useRef(null);
  const endRef = useRef(null);

  useEffect(() => { if (agent) agentsApi.inputs(agent.versionId).then(setInputs); }, [agent && agent.versionId]); // eslint-disable-line react-hooks/exhaustive-deps
  // Leaving the page ends the test session (and deletes its sample files on the server).
  useEffect(() => () => { if (sessionRef.current) agentsApi.end(slug, sessionRef.current); }, [slug]);
  useEffect(() => { if (endRef.current && turns.length) endRef.current.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [turns]);

  const last = turns.length ? turns[turns.length - 1].answer : null;
  const running = last && last.status === 'running';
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

  const followMode = Boolean(last && last.followUp && !running && sessionRef.current);
  const ended = Boolean(last && !last.followUp && !running);

  const pick = (e) => {
    const chosen = Array.from(e.target.files || []);
    e.target.value = '';
    const big = chosen.filter((f) => f.size > MAX_FILE_MB * 1048576);
    if (big.length) showToast(t('{name} is larger than {mb} MB.', { name: big[0].name, mb: MAX_FILE_MB }), { tone: 'bad' });
    setFiles((cur) => [...cur, ...chosen.filter((f) => f.size <= MAX_FILE_MB * 1048576)].slice(0, MAX_FILES));
  };

  const run = async () => {
    if (busy || running) return;
    const message = msg.trim();
    const filled = followMode ? {} : Object.fromEntries(Object.entries(fields).filter(([, v]) => String(v).trim()));
    const sendFiles = followMode ? [] : files;
    if (!message && !Object.keys(filled).length && !sendFiles.length) { setErr(errorText('invalid')); return; }
    setBusy(true); setErr('');
    try {
      const uploaded = sendFiles.length ? await agentsApi.upload(sendFiles) : [];
      const input = { message, fields: filled, files: uploaded };
      const answer = followMode ? await agentsApi.turn(slug, sessionRef.current, input) : await agentsApi.start(slug, input);
      sessionRef.current = answer.session || sessionRef.current;
      setTurns((ts) => [...ts, { sent: { message, fields: filled, files: sendFiles.map((f) => f.name) }, answer }]);
      setMsg('');
      if (!followMode) { setFiles([]); }
    } catch (e) {
      const c = tryErrorCode(e);
      if (c === 'session_expired') { sessionRef.current = ''; }
      setErr(errorText(c));
    } finally { setBusy(false); }
  };

  const restart = () => {
    if (sessionRef.current) agentsApi.end(slug, sessionRef.current);
    sessionRef.current = ''; setTurns([]); setMsg(''); setFiles([]); setFields({}); setErr('');
  };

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
  const canTry = !status || status.permissions.includes('create');
  const chat = isChatAgent(agent);
  const fieldNames = (inputs && inputs.fields) || [];
  const acceptsFiles = Boolean(inputs && inputs.acceptsFiles);
  return (
    <div className="screen">
      <TopBar title={title} sub={agent.version ? t('Version {n}', { n: agent.version }) : undefined} back="/app/agents" right={turns.length ? <button type="button" className="text-btn" onClick={restart}>{t('New test')}</button> : <span />} />
      <div className="content agent-try">
        <div className="card p agent-head">
          <span className="agent-ic"><Sparkle size={22} color="currentColor" /></span>
          <div style={{ minWidth: 0 }}>
            <div className="ct">{agent.name}</div>
            {agent.description ? <p className="cb" style={{ margin: '4px 0 0' }}>{agent.description}</p> : null}
          </div>
        </div>
        <div className="notice info"><Icon name="shield" size={18} /><span className="grow">{t('This runs the published version as a test. It never touches live requests or your tables, and no request is created.')}</span></div>
        {!canTry ? <div className="notice warn"><Icon name="lock" size={18} /><span className="grow">{t('Trying agents needs permission. Ask your administrator.')}</span></div> : null}
        {chat ? <div className="notice warn"><Icon name="help" size={18} /><span className="grow">{t('This is a chat agent: it fills a workflow form. Try it on {host}, where you pick the form.', { host: WEB_HOST })}</span></div> : null}

        {turns.map((x, i) => (
          <React.Fragment key={i}>
            <div className="agent-me">
              {x.sent.message ? <p>{x.sent.message}</p> : null}
              {Object.entries(x.sent.fields).map(([k, v]) => <p key={k} className="agent-me-f"><b>{k}:</b> {v}</p>)}
              {x.sent.files.map((n) => <p key={n} className="agent-me-f"><Icon name="clip" size={14} /> {n}</p>)}
              {!x.sent.message && !Object.keys(x.sent.fields).length && !x.sent.files.length ? <p className="agent-me-f">—</p> : null}
            </div>
            <Answer a={x.answer} schema={inputs && inputs.outputSchema} />
          </React.Fragment>
        ))}
        <div ref={endRef} />
        {err ? <div className="notice bad" role="alert"><Icon name="warn" size={18} /><span className="grow">{err}</span></div> : null}

        {canTry && !chat && !ended ? (
          <div className="card agent-compose" aria-label={followMode ? t('Follow up') : t('Try it')}>
            <div className="sec-label" style={{ margin: 0 }}>{followMode ? t('Follow up') : t('Try it')}</div>
            {!followMode && !turns.length && fieldNames.map((f) => (
              <label key={f} className="field">
                <span className="lab">{f.replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase())}</span>
                <input className="input" value={fields[f] || ''} onChange={(e) => setFields({ ...fields, [f]: e.target.value })} disabled={busy || running} />
              </label>
            ))}
            <textarea className="input" rows={3} value={msg} onChange={(e) => setMsg(e.target.value)} disabled={busy || running}
              aria-label={followMode ? t('Follow up') : t('Message')}
              placeholder={followMode ? t('Ask a follow-up question.') : fieldNames.length ? t('Write what a person would send. The agent looks for: {list}.', { list: fieldNames.join(', ') }) : t('Write what a person would send to the agent.')} />
            {!followMode && acceptsFiles ? (
              <>
                {files.map((f, i) => (
                  <div key={f.name + i} className="agent-file"><Icon name="file" size={18} /><span className="grow">{f.name}</span>
                    <button type="button" className="icon-btn" aria-label={t('Remove {name}', { name: f.name })} onClick={() => setFiles(files.filter((_, j) => j !== i))} disabled={busy}><Icon name="close" size={18} /></button>
                  </div>
                ))}
                <input ref={pickRef} type="file" multiple hidden onChange={pick} />
                {files.length < MAX_FILES ? <button type="button" className="btn outline-grey small" onClick={() => pickRef.current && pickRef.current.click()} disabled={busy || running}><Icon name="clip" size={18} />{t('Add a file')}</button> : null}
                <p className="muted" style={{ margin: 0, fontSize: 12 }}>{t('Up to {n} files, {mb} MB each. They are deleted when the test ends.', { n: MAX_FILES, mb: MAX_FILE_MB })}</p>
              </>
            ) : null}
            <button type="button" className="btn primary full" onClick={run} disabled={busy || running}>
              {busy ? <span className="spinner" style={{ borderTopColor: '#fff' }} /> : <Icon name={followMode ? 'send' : 'checkCircle'} size={20} />}
              {busy ? t('Sending…') : followMode ? t('Send') : t('Run')}
            </button>
          </div>
        ) : null}
        {ended ? <button type="button" className="btn neutral full" onClick={restart}>{t('Start a new test')}</button> : null}
      </div>
    </div>
  );
}
