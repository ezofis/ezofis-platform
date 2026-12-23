// Ask EZOFIS AI: full-screen chat on the Repository Assistant API (src/assistant.js).
// One sessionId per chat (kept until "New chat"), so the agent remembers earlier questions.
// Result cards open in the app: documents in the file viewer, requests in the inbox ticket.
// "Try an agent": pick one of the organization's published agents, then each message (and file) goes to that agent
// as a test run on its published version (src/agents.js, as on the Agents page): no request is created.
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useStore } from '../store.jsx';
import { clip, Icon, FileThumb, Pill, Sheet, Sparkle } from '../ui.jsx';
import { prettyName, fmtDate, MAX_FILE_MB } from '../wf.js';
import { agentsApi, answerRows, checkCounts, isChatAgent, tryErrorCode } from '../agents.js';
import { errorText as agentError, Field, ResultView, STATUS, useAgents } from './Agents.jsx';
import { t } from '../i18n.js';
import { WEB_HOST } from '../api.js';
import FileViewer from './FileViewer.jsx';
import { askAssistant, askErrorMessage, newSessionId, normalizeAnswer, cardTarget, CARD_LABEL, SUGGESTIONS } from '../assistant.js';

// ---------- chat state (kept in memory while the app runs, so opening a file and coming back keeps the thread) ----------
let chat = { sessionId: newSessionId(), scope: null, messages: [], tenantId: '', agent: null };
const subs = new Set();
const setChat = (patch) => { chat = { ...chat, ...(typeof patch === 'function' ? patch(chat) : patch) }; subs.forEach((f) => f()); };
const subscribe = (f) => { subs.add(f); return () => subs.delete(f); };
const useChat = () => useSyncExternalStore(subscribe, () => chat);
let seq = 0;
const SHOW = 4;

function ask(question, scope = chat.scope) {
  const text = String(question || '').trim();
  if (!text || chat.messages.some((m) => m.pending)) return;
  const id = ++seq;
  const sessionId = chat.sessionId;
  setChat((c) => ({ scope, messages: [...c.messages, { id: 'q' + id, who: 'me', text }, { id: 'a' + id, who: 'ai', pending: true, startedAt: Date.now(), question: text, scope }] }));
  askAssistant({ message: text, sessionId, specificId: scope && scope.repositoryId })
    .then((res) => normalizeAnswer(res))
    .then((a) => finish(id, sessionId, a.blocks.length ? { blocks: a.blocks, needsWeb: a.needsWeb } : { blocks: [{ type: 'paragraph', text: "I couldn't find anything for that. Try different words, a supplier name, or an invoice or PO number." }], empty: true }))
    .catch((e) => finish(id, sessionId, { error: askErrorMessage(e) }));
}
function finish(id, sessionId, patch) {
  if (chat.sessionId !== sessionId) return; // a new chat was started meanwhile
  setChat((c) => ({ messages: c.messages.map((m) => (m.id === 'a' + id && m.pending ? { ...m, ...patch, pending: false } : m)) }));
}
function stop() {
  setChat((c) => ({ messages: c.messages.map((m) => (m.pending ? { ...m, pending: false, stopped: true } : m)) }));
}
function newChat() { endAgent(); setChat({ sessionId: newSessionId(), scope: null, messages: [], agent: null }); }

// ---------- trying an agent in the chat ----------
const MAX_AGENT_FILES = 5;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stillPending = (id) => chat.messages.some((m) => m.id === 'a' + id && m.pending);
function endAgent() { const g = chat.agent; if (g && g.session) agentsApi.end(g.slug, g.session); }
function pickAgent(a) {
  endAgent();
  const id = ++seq;
  setChat((c) => ({ scope: null, agent: { slug: a.slug, name: a.name, session: '', followUp: false, acceptsFiles: false, schema: null }, messages: [...c.messages, { id: 'g' + id, who: 'ai', intro: a.name }] }));
  agentsApi.inputs(a.versionId).then((inp) => {
    setChat((c) => (c.agent && c.agent.slug === a.slug ? { agent: { ...c.agent, acceptsFiles: inp.acceptsFiles, schema: inp.outputSchema || null } } : {}));
  });
}
function leaveAgent() { endAgent(); setChat({ agent: null }); }
// One message to the agent: a follow-up in the same test when the agent takes them, otherwise a new test.
async function askAgent(text, files = [], fresh = false) {
  const g = chat.agent;
  if (!g || chat.messages.some((m) => m.pending) || (!text && !files.length)) return;
  const id = ++seq;
  const sessionId = chat.sessionId;
  const follow = Boolean(g.session && g.followUp && !fresh);
  if (!follow && g.session) agentsApi.end(g.slug, g.session);
  setChat((c) => ({
    agent: { ...c.agent, session: follow ? c.agent.session : '' },
    messages: [...c.messages, { id: 'q' + id, who: 'me', text, files: files.map((f) => f.name) }, { id: 'a' + id, who: 'ai', pending: true, agentRun: true, startedAt: Date.now(), name: g.name, input: { text, files } }],
  }));
  try {
    const uploaded = files.length ? await agentsApi.upload(files) : [];
    const input = { message: text, fields: {}, files: uploaded };
    let ans = follow ? await agentsApi.turn(g.slug, g.session, input) : await agentsApi.start(g.slug, input);
    if (chat.sessionId !== sessionId) { if (ans.session) agentsApi.end(g.slug, ans.session); return; }
    const session = ans.session || (follow ? g.session : '');
    setChat((c) => ({ agent: c.agent && c.agent.slug === g.slug ? { ...c.agent, session, followUp: ans.followUp } : c.agent }));
    // a slow turn answers "running": read the session every 3 seconds until it is done
    while (ans.status === 'running' && session) {
      await sleep(3000);
      if (chat.sessionId !== sessionId || !stillPending(id)) return;
      ans = await agentsApi.read(g.slug, session);
    }
    finish(id, sessionId, { agent: ans, schema: g.schema });
  } catch (e) {
    const code = tryErrorCode(e);
    if (code === 'session_expired') setChat((c) => ({ agent: c.agent ? { ...c.agent, session: '' } : null }));
    finish(id, sessionId, { error: agentError(code) });
  }
}
const retry = (m) => (m.agentRun ? askAgent(m.input.text, m.input.files, true) : ask(m.question, m.scope));

// **bold** and line breaks from the agent's paragraph text (rendered as text, never as HTML).
function Rich({ text }) {
  return String(text).split(/\n/).map((line, i) => (
    <React.Fragment key={i}>{i ? <br /> : null}{line.split(/(\*\*[^*]+\*\*)/).map((p, j) => (/^\*\*[^*]+\*\*$/.test(p) ? <b key={j}>{p.slice(2, -2)}</b> : p))}</React.Fragment>
  ));
}

const extOf = (n) => { const m = /\.([a-z0-9]{2,5})$/i.exec(String(n || '')); return m ? m[1].toUpperCase() : ''; };
const ICON = { ticket: 'inbox', request: 'inbox', comment: 'chat', form: 'grid', repository: 'folder', workflow: 'history' };

function ResultCard({ c, onOpen }) {
  const target = cardTarget(c);
  const ext = extOf(c.title);
  const desc = c.description && !/^[[{]/.test(c.description) ? c.description : '';
  const label = CARD_LABEL[c.type] || (c.type ? c.type[0].toUpperCase() + c.type.slice(1) : 'Result');
  // the agent's subtitle often starts with the type again ("Request · Field Hit")
  const sub = c.subtitle.split(' · ').filter((x) => x && x.toLowerCase() !== label.toLowerCase() && x.toLowerCase() !== c.type);
  const body = (
    <>
      {ext || c.type === 'document' || c.type === 'file' ? <FileThumb ext={ext || 'FILE'} /> : <span className="ask-rc-ic"><Icon name={ICON[c.type] || 'search'} size={20} /></span>}
      <span className="ask-rc-main">
        <span className="ask-rc-t">{c.title}</span>
        <span className="ask-rc-s">{[label, ...sub].join(' · ')}</span>
        {desc ? <span className="ask-rc-d">{desc}</span> : null}
        {c.fields.length ? <span className="ask-rc-f">{c.fields.slice(0, 3).map((f) => <span key={f.label}><small>{f.label}</small>{f.value}</span>)}</span> : null}
        <span className="ask-rc-foot">
          <span className="ask-rc-w">{c.when ? fmtDate(c.when, true) : ''}</span>
          {!target ? <span className="ask-rc-web">Open on the web</span>
            : <span className="open-chip"><Icon name={target.kind === 'file' ? 'eye' : 'chevR'} size={16} />{target.kind === 'file' ? 'Open file' : 'View request'}</span>}
        </span>
      </span>
    </>
  );
  if (!target) return <div className="ask-rc">{body}</div>;
  return <button type="button" className="ask-rc tap" onClick={() => onOpen(target)} aria-label={(target.kind === 'file' ? 'Open file ' : 'Open request ') + c.title}>{body}</button>;
}

function CardsBlock({ b, onOpen }) {
  const [all, setAll] = useState(false);
  const list = all ? b.items : b.items.slice(0, SHOW);
  return (
    <div className="ask-cards">
      {b.title ? <div className="ask-bt">{b.title}<span className="cnt">{b.items.length}</span></div> : null}
      {list.map((c, i) => <ResultCard key={i} c={c} onOpen={onOpen} />)}
      {b.items.length > SHOW ? <button type="button" className="text-btn" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show ${b.items.length - SHOW} more`}</button> : null}
    </div>
  );
}

function AgentAnswer({ m, isLast }) {
  const [full, setFull] = useState(false);
  const a = m.agent;
  const st = STATUS[a.status] || STATUS.done;
  const rows = a.output ? answerRows(a.output, m.schema) : [];
  const { passed, failed } = checkCounts(a);
  const shown = rows.slice(0, 4);
  return (
    <div className="ask-ai-row">
      <span className="ai-av big" aria-hidden="true"><Sparkle size={16} color="#fff" /></span>
      <div className={'ask-ans ask-agent ' + st.tone} aria-live={isLast ? 'polite' : undefined} data-testid="chat-agent-answer">
        <span className="ask-agent-h"><Icon name="agent" size={16} /><span className="grow">{m.name}</span><Pill tone={st.tone}>{t(st.label)}</Pill></span>
        <p className="ask-p ask-agent-sum">{a.summary || t('This run returned no details.')}</p>
        {shown.length ? <div className="agent-fields ask-agent-fields">{shown.map((r) => <Field key={r.key} label={r.label} node={r.node} headline={r.headline} />)}</div> : null}
        {a.checks.length ? (
          <span className={'ask-agent-checks ' + (failed ? 'warn' : 'ok')}><Icon name={failed ? 'warn' : 'checkCircle'} size={16} />{failed ? t('Checks: {p} passed, {f} failed', { p: passed, f: failed }) : t('Checks: all {n} passed', { n: passed })}</span>
        ) : null}
        <span className="ask-agent-acts">
          <button type="button" className="btn outline-grey small" onClick={() => setFull(true)} data-testid="chat-agent-full"><Icon name="eye" size={16} />{rows.length > shown.length ? t('See all {n} details', { n: rows.length }) : t('See the full result')}</button>
          <button type="button" className="icon-btn ask-agent-again" onClick={() => retry(m)} aria-label={t('Try again')} title={t('Try again')} data-testid="chat-agent-again"><Icon name="refresh" size={18} /></button>
        </span>
      </div>
      <Sheet open={full} onClose={() => setFull(false)} title={m.name}>
        <div className="ask-agent-sheet"><ResultView a={a} schema={m.schema} /></div>
      </Sheet>
    </div>
  );
}

function Answer({ m, onOpen, isLast }) {
  if (m.pending) return <Thinking m={m} />;
  if (m.intro) {
    return (
      <div className="ask-ai-row">
        <span className="ai-av big" aria-hidden="true"><Sparkle size={16} color="#fff" /></span>
        <div className="ask-ans ask-intro" data-testid="chat-agent-intro">
          <p className="ask-p"><Rich text={t("You're now trying **{name}**. Send what a person would send to it. You can also attach a file.", { name: m.intro })} /></p>
          <p className="ask-intro-s"><Icon name="shield" size={14} />{t('A test on the published version: no request is created and nothing live changes.')}</p>
        </div>
      </div>
    );
  }
  if (m.agent && !m.error && !m.stopped) return <AgentAnswer m={m} isLast={isLast} />;
  return (
    <div className="ask-ai-row">
      <span className="ai-av big" aria-hidden="true"><Sparkle size={16} color="#fff" /></span>
      <div className="ask-ans" aria-live={isLast ? 'polite' : undefined}>
        <span className="ask-ans-h" aria-hidden="true"><span className="ai-av"><Sparkle size={12} color="#fff" /></span>EZOFIS AI</span>
        {m.error ? (
          <div className="ask-err" role="alert"><Icon name="warn" size={18} /><span className="grow">{m.error}</span><button type="button" onClick={() => retry(m)}>{t('Try again')}</button></div>
        ) : m.stopped ? (
          <div className="ask-stopped">Stopped. <button type="button" className="text-btn" onClick={() => retry(m)}>{t('Ask again')}</button></div>
        ) : (
          <>
            {m.blocks.map((b, i) => {
              if (b.type === 'paragraph') return <p key={i} className="ask-p"><Rich text={b.text} /></p>;
              if (b.type === 'bullets') return (
                <div key={i} className="ask-bul">
                  {b.title ? <div className="ask-bt">{b.title}</div> : null}
                  <div className="ask-tags">{b.items.map((it, j) => <span key={j} className="ask-tag" title={String(it.value || '').length > 50 ? it.value : undefined}>{it.label ? <small>{it.label}</small> : null}{clip(it.value)}</span>)}</div>
                </div>
              );
              if (b.type === 'cards') return <CardsBlock key={i} b={b} onOpen={onOpen} />;
              if (b.type === 'repo_picker') return (
                <div key={i} className="ask-bul">
                  <div className="ask-bt">{b.title}</div>
                  <div className="ask-repos">{b.items.map((r) => <button key={r.repositoryId} type="button" className="ask-repo" onClick={() => ask(m.question, r)}><Icon name="folder" size={18} />{r.name}</button>)}</div>
                </div>
              );
              return null;
            })}
            {m.needsWeb ? <div className="notice info"><Icon name="globe" size={18} /><span className="grow">Ask AI suggested an action that needs confirming. Finish it on {WEB_HOST}.</span></div> : null}
          </>
        )}
      </div>
    </div>
  );
}

function Thinking({ m }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const s = Math.max(0, Math.round((now - m.startedAt) / 1000));
  const step = m.agentRun
    ? (s < 20 ? t('{name} is working on it', { name: m.name }) : t('{name} is still working. Large files can take a few minutes', { name: m.name }))
    : s < 6 ? 'Understanding your question' : s < 20 ? 'Searching your documents and requests' : 'Still working. Big searches can take up to 2 minutes';
  return (
    <div className="ask-ai-row">
      <span className="ai-av big pulse" aria-hidden="true"><Sparkle size={16} color="#fff" /></span>
      <div className="ask-thinking" role="status">
        <span className="ai-dots"><i /><i /><i /></span>
        <span className="grow">{step}…{s >= 6 ? <span className="muted"> {s}s</span> : null}</span>
        <button type="button" className="ask-stop" onClick={stop}>Stop</button>
      </div>
    </div>
  );
}

function AgentPicker({ open, onClose, agents }) {
  const { list, loading, error } = agents;
  return (
    <Sheet open={open} onClose={onClose} title={t('Try an agent')}>
      <div className="ask-picker" data-testid="chat-agent-picker">
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t('Pick an agent, then chat with it here. Each run is a test on its published version.')}</p>
        {loading && !list.length ? <div className="skel" style={{ height: 64 }} /> : null}
        {error && !list.length ? <div className="notice bad"><Icon name="warn" size={18} /><span className="grow">{agentError(error)}</span></div> : null}
        {!loading && !error && !list.length ? <p className="muted">{t('Your organization has no published agents yet.')}</p> : null}
        {list.map((a) => (
          <button key={a.slug} type="button" className="ask-sug ask-pick" onClick={() => { onClose(); pickAgent(a); }}>
            <span className="ask-sug-ic"><Sparkle size={18} color="currentColor" /></span>
            <span className="grow"><span className="ask-pick-n">{a.name}</span>{a.description ? <span className="ask-pick-d">{a.description}</span> : null}</span>
            <Icon name="chevR" size={16} color="#A39DB5" />
          </button>
        ))}
        <p className="ask-intro-s"><Icon name="globe" size={14} />{t('To create, edit or manage agents, use EZOFIS in a browser at {host}. The app is for trying them.', { host: WEB_HOST })}</p>
      </div>
    </Sheet>
  );
}

export default function AskAiChat() {
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const { live, me, session } = useStore();
  const c = useChat();
  const [text, setText] = useState('');
  const [viewing, setViewing] = useState(null);
  const [picking, setPicking] = useState(false);
  const [files, setFiles] = useState([]);
  const agentsState = useAgents();
  const perms = agentsState.status ? agentsState.status.permissions : null;
  const canTryAgents = live && (!perms || perms.includes('create'));
  const agents = { ...agentsState, list: canTryAgents ? agentsState.list.filter((a) => !isChatAgent(a)) : [] };
  const pickRef = useRef(null);
  const end = useRef(null);
  const box = useRef(null);
  const busy = c.messages.some((m) => m.pending);

  // a different organization starts a new chat
  useEffect(() => { if (session && chat.tenantId !== session.tenantId) { endAgent(); setChat({ sessionId: newSessionId(), scope: null, messages: [], tenantId: session.tenantId, agent: null }); } }, [session]);
  // ?agent=pick opens the agent list (from the assistant's + menu); ?agent=<slug> starts trying that agent
  const wantAgent = useRef(params.get('agent') || '');
  useEffect(() => {
    const w = wantAgent.current;
    if (!w || !live) return;
    if (w === 'pick') { wantAgent.current = ''; setParams({}, { replace: true }); setPicking(true); return; }
    const a = agents.list.find((x) => x.slug === w);
    if (a) { wantAgent.current = ''; setParams({}, { replace: true }); if (!chat.agent || chat.agent.slug !== a.slug) pickAgent(a); }
  }, [agents.list.length, live]); // eslint-disable-line react-hooks/exhaustive-deps
  // Home passes the first question as ?q=
  useEffect(() => { const q = params.get('q'); if (q && live) { setParams({}, { replace: true }); ask(q); } }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (end.current) end.current.scrollIntoView({ block: 'end', behavior: 'smooth' }); }, [c.messages.length, busy]);
  useEffect(() => { const el = box.current; if (el) { el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 120) + 'px'; } }, [text]);

  const send = (q) => {
    const v = String(q == null ? text : q).trim();
    if (busy) return;
    if (c.agent && q == null) { if (!v && !files.length) return; setText(''); const f = files; setFiles([]); askAgent(v, f); return; }
    if (!v) return;
    setText(''); ask(v);
  };
  const attach = (e) => {
    const chosen = Array.from(e.target.files || []);
    e.target.value = '';
    const ok = chosen.filter((f) => f.size <= MAX_FILE_MB * 1048576);
    setFiles((cur) => [...cur, ...ok].slice(0, MAX_AGENT_FILES));
  };
  const open = (t) => { if (t.kind === 'file') setViewing(t.file); else nav('/app/inbox/' + encodeURIComponent(t.key)); };
  const first = prettyName((me && (me.firstName || me.displayName)) || (session && session.email) || '').split(' ')[0];

  const header = (
    <header className="topbar white ask-top">
      <button type="button" className="circle-btn" aria-label="Back" onClick={() => nav(-1)}><Icon name="back" size={20} stroke={2.2} /></button>
      <div className="ask-title">
        <span className="ai-av big" aria-hidden="true"><Sparkle size={16} color="#fff" /></span>
        <span style={{ minWidth: 0 }}><span className="t">Ask EZOFIS AI</span><span className="s">{c.agent ? t('Trying {name}', { name: c.agent.name }) : c.scope ? 'In ' + c.scope.name : 'All your documents and requests'}</span></span>
      </div>
      {live && c.messages.length ? <button type="button" className="ask-new" onClick={() => { newChat(); setText(''); }} aria-label="Start a new chat"><Icon name="plus" size={18} /><span className="lbl">New</span></button> : <span />}
    </header>
  );

  if (!live) {
    return <div className="screen">{header}<div className="content"><div className="notice info"><Icon name="user" size={18} /><span className="grow">Sign in to ask EZOFIS AI about your own documents and requests.</span><button type="button" onClick={() => nav('/login')}>Sign in</button></div></div></div>;
  }

  return (
    <div className="screen ask-screen">
      {header}
      <div className="content ask-thread">
        {!c.messages.length ? (
          <div className="ask-empty">
            <div className="ask-hello">
              <div className="askai-glow" aria-hidden="true" />
              <span className="askai-ic"><Sparkle size={24} color="#fff" /></span>
              <h1>{first ? `Hi ${first}, what are you looking for?` : 'What are you looking for?'}</h1>
              <p>I search your EZOFIS documents, folders, requests and comments, and open what I find.</p>
            </div>
            <div className="sec-label">Try asking</div>
            <div className="ask-sugs">
              {SUGGESTIONS.map((s) => <button key={s.text} type="button" className="ask-sug" onClick={() => send(s.text)}><span className="ask-sug-ic"><Icon name={s.icon} size={18} /></span><span className="grow">{s.text}</span><Icon name="chevR" size={16} color="#A39DB5" /></button>)}
            </div>
            {agents.list.length ? (
              <>
                <div className="sec-label ask-agents-h">{t('Try an agent')}</div>
                <div className="ask-sugs" data-testid="chat-agents">
                  {agents.list.slice(0, 3).map((a) => (
                    <button key={a.slug} type="button" className="ask-sug ask-pick" onClick={() => pickAgent(a)}>
                      <span className="ask-sug-ic agent"><Icon name="agent" size={18} /></span>
                      <span className="grow"><span className="ask-pick-n">{a.name}</span>{a.description ? <span className="ask-pick-d">{a.description}</span> : null}</span>
                      <Icon name="chevR" size={16} color="#A39DB5" />
                    </button>
                  ))}
                  {agents.list.length > 3 ? <button type="button" className="text-btn" onClick={() => setPicking(true)}>{t('See all {n} agents', { n: agents.list.length })}</button> : null}
                </div>
              </>
            ) : null}
            <p className="ask-tip"><Sparkle size={13} />Tip: include a supplier, invoice number, PO number or file name for sharper results.</p>
          </div>
        ) : c.messages.map((m, i) => (m.who === 'me'
          ? <div key={m.id} className="ask-me">{m.text}{m.files && m.files.length ? <span className="ask-me-files">{m.files.map((f, j) => <span key={j}><Icon name="file" size={14} />{f}</span>)}</span> : null}</div>
          : <Answer key={m.id} m={m} onOpen={open} isLast={i === c.messages.length - 1} />))}
        <span ref={end} />
      </div>
      <div className="ask-composer">
        {c.agent ? (
          <div className="ask-scope ask-agent-bar" data-testid="chat-agent-bar"><Icon name="agent" size={14} /><span className="grow">{t('Trying')} <b>{c.agent.name}</b></span>
            <button type="button" aria-label={t('Stop trying {name}', { name: c.agent.name })} onClick={() => { leaveAgent(); setFiles([]); }}><Icon name="close" size={14} stroke={2.6} /></button>
          </div>
        ) : null}
        {files.length ? (
          <div className="ask-files">{files.map((f, i) => <span key={f.name + i} className="ask-file"><Icon name="file" size={14} /><span className="grow">{f.name}</span><button type="button" aria-label={t('Remove {name}', { name: f.name })} onClick={() => setFiles(files.filter((_, j) => j !== i))}><Icon name="close" size={12} stroke={2.6} /></button></span>)}</div>
        ) : null}
        {c.scope ? <div className="ask-scope"><Icon name="folder" size={14} /><span className="grow">Searching in <b>{c.scope.name}</b></span><button type="button" aria-label="Search everywhere" onClick={() => setChat({ scope: null })}><Icon name="close" size={14} stroke={2.6} /></button></div> : null}
        <form className="ask-form" onSubmit={(e) => { e.preventDefault(); send(); }}>
          {c.agent ? (
            <>
              <input ref={pickRef} type="file" multiple hidden onChange={attach} />
              <button type="button" className="ask-attach" aria-label={t('Attach a file')} onClick={() => pickRef.current && pickRef.current.click()} disabled={busy || files.length >= MAX_AGENT_FILES} data-testid="chat-agent-attach"><Icon name="clip" size={20} /></button>
            </>
          ) : agents.list.length ? (
            <button type="button" className="ask-attach" aria-label={t('Try an agent')} onClick={() => setPicking(true)} data-testid="chat-agent-pick"><Icon name="agent" size={20} /></button>
          ) : null}
          <textarea ref={box} rows={1} className="ask-input" placeholder={busy ? (c.agent ? t('The agent is working on it') : 'Ask AI is answering…') : c.agent ? t('Message {name}…', { name: c.agent.name }) : 'Search or ask a question…'} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} aria-label="Your question" enterKeyHint="send" maxLength={2000} />
          <button type="submit" className="ask-send" aria-label="Send question" disabled={(!text.trim() && !(c.agent && files.length)) || busy}><Icon name="send" size={18} /></button>
        </form>
        <p className="ask-foot">{c.agent ? t('A test on the published version: no request is created and nothing live changes.') : 'AI answers can be wrong. Open the document to check before you act.'}</p>
      </div>
      <AgentPicker open={picking} onClose={() => setPicking(false)} agents={agents} />
      {viewing ? <FileViewer file={viewing} onClose={() => setViewing(null)} /> : null}
    </div>
  );
}
