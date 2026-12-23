// Landing screen (design "B · Minimal"): the assistant first, like the ChatGPT / Claude apps.
// A short, plain status of what is waiting, four first actions, and the message box. Questions go to the
// full chat (/app/ask, Repository Assistant API) when signed in, and to the sample answers otherwise.
// Every other page is in the side menu; the old Home with its figures is the Dashboard page.
import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useStore } from '../store.jsx';
import { Icon, Sparkle, TopBar, IconBtn, displayName } from '../ui.jsx';
import { wfApi } from '../wf.js';
import { t } from '../i18n.js';
import { usePendingSigns } from './DocActions.jsx';
import { AskAiSheet } from './AskAi.jsx';
import { AI_ANSWERS, AI_HINTS } from './Home.jsx';

// Whole sentences per case, so each language can word them its own way.
const greeting = (name, h = new Date().getHours()) => t(h < 12 ? 'Good morning, {name}' : h < 17 ? 'Good afternoon, {name}' : 'Good evening, {name}', { name });

// "4 requests are waiting for you, 1 overdue." / "Nothing is waiting for you." Only counts the server gives.
function statusLines({ waiting, overdue, newToday, toSign }) {
  if (waiting === null) return null;
  const one = waiting === 1;
  const first = !waiting ? t('Nothing is waiting for you right now.')
    : overdue ? t(one ? '{n} request is waiting for you, {m} overdue.' : '{n} requests are waiting for you, {m} overdue.', { n: waiting, m: overdue })
    : newToday ? t(one ? '{n} request is waiting for you, {m} new today.' : '{n} requests are waiting for you, {m} new today.', { n: waiting, m: newToday })
    : t(one ? '{n} request is waiting for you.' : '{n} requests are waiting for you.', { n: waiting });
  const second = toSign ? t(toSign === 1 ? '{n} document to sign.' : '{n} documents to sign.', { n: toSign }) : '';
  return [first, second].filter(Boolean);
}

export default function Assistant() {
  const nav = useNavigate();
  const { live, session, me, requests, liveTick, hasFolders, setInboxCount, showToast } = useStore();
  const [inbox, setInbox] = useState(null);
  const [q, setQ] = useState('');
  const [sample, setSample] = useState(null);
  // Opened with ✨ from another page (?from=folders | requests | dashboard): the + menu suggests things for that page
  // and is open on arrival. Opened plainly, the generic first actions start hidden, like ChatGPT / Claude.
  const [params] = useSearchParams();
  const from = params.get('from') || '';
  const [showActs, setShowActs] = useState(!!from);
  useEffect(() => {
    if (!showActs) return undefined;
    const k = (e) => { if (e.key === 'Escape') setShowActs(false); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [showActs]);
  const signs = usePendingSigns(0);

  useEffect(() => {
    if (!live) return undefined;
    let off = false;
    wfApi.allInbox(1)
      .then((d) => { if (off) return; const groups = d.workflows || []; setInbox({ total: d.totalCount || 0, newToday: groups.reduce((n, g) => n + (g.newTodayCount || 0), 0) }); setInboxCount(d.totalCount || 0); })
      .catch(() => { if (!off) setInbox({ failed: true }); });
    return () => { off = true; };
  }, [live, liveTick, setInboxCount]);

  const first = displayName(me, session).split(' ')[0];
  const toSign = live ? (signs || []).filter((r) => r.status === 'InProgress' || !r.status).length : 0;
  const lines = live
    ? (inbox && !inbox.failed ? statusLines({ waiting: inbox.total, overdue: 0, newToday: inbox.newToday, toSign }) : inbox && inbox.failed ? [t("Couldn't load your requests. Pull down or open the Inbox.")] : null)
    : statusLines({ waiting: requests.length, overdue: requests.filter((r) => r.status === 'Overdue').length, newToday: 0, toSign: 0 });

  const sampleAnswers = Object.fromEntries(Object.entries(AI_ANSWERS).map(([k, f]) => [k, () => f(requests)]));
  const ask = (text) => {
    const s = String(text || '').trim();
    if (live) nav('/app/ask' + (s ? '?q=' + encodeURIComponent(s) : ''));
    else setSample(s || Object.keys(sampleAnswers)[0]);
  };
  const send = (e) => { e.preventDefault(); if (!q.trim()) return; ask(q); setQ(''); };

  const findDoc = () => (live ? nav('/app/ask') : hasFolders ? nav('/app/folders') : showToast(t('Sign in to search your documents.')));
  // Asks the assistant this question: in the app's language when signed in; sample mode matches its answers on the English text.
  const askAct = (icon, label) => ({ icon, label: t(label), go: () => ask(live ? t(label) : label) });
  const generic = [
    { icon: 'inbox', label: t('Review my pending requests'), go: () => nav('/app/inbox') },
    hasFolders ? { icon: 'upload', label: t('Upload a document'), go: () => nav('/app/upload') } : null,
    { icon: 'search', label: t('Find a document'), go: findDoc },
    { icon: 'plus', label: t('Start a new request'), go: () => nav('/app/new') },
    live ? { icon: 'agent', label: t('Try an agent'), go: () => nav('/app/ask?agent=pick') } : null,
  ];
  const byPage = {
    folders: { title: t('For your folders'), list: [
      hasFolders ? { icon: 'upload', label: t('Upload a document'), go: () => nav('/app/upload') } : null,
      { icon: 'search', label: t('Find a document'), go: findDoc },
      askAct('clock', 'Show documents uploaded this week'),
      askAct('file', 'Find the latest invoice'),
      askAct('doc', 'Which documents are waiting for review?'),
    ] },
    requests: { title: t('For your requests'), list: [
      { icon: 'inbox', label: t('Review my pending requests'), go: () => nav('/app/inbox') },
      askAct('warn', 'Which requests are overdue?'),
      askAct('clock', 'What came in today?'),
      { icon: 'plus', label: t('Start a new request'), go: () => nav('/app/new') },
    ] },
    dashboard: { title: t('For your dashboard'), list: [
      askAct('checkCircle', 'What needs my approval today?'),
      askAct('warn', 'Summarise overdue items'),
      askAct('list', 'Which suppliers have open invoices?'),
    ] },
  };
  const page = byPage[from] || null;
  const actions = (page ? page.list : generic).filter(Boolean);

  return (
    <div className="screen asst">
      <TopBar title={t('EZOFIS Assistant')} sub={session ? session.tenantName : t('Sample data')} back={false} tone="white"
        right={live ? <IconBtn name="edit" label={t('New chat')} onClick={() => nav('/app/ask')} /> : <span />} />
      <div className="asst-body">
        <div className="asst-hero">
          <span className="asst-logo" aria-hidden="true"><Sparkle size={28} color="#fff" /></span>
          <h1 className="asst-hello">{greeting(first)}</h1>
          {lines ? <p className="asst-status" aria-live="polite">{lines.map((l, i) => <span key={i}>{l}</span>)}</p> : <p className="asst-status muted">{t("Checking what's waiting…")}</p>}
        </div>
        {showActs ? (
          <div className="asst-actions" id="asst-actions" role="menu" aria-label={page ? page.title : t('Quick actions')}>
            {page ? <div className="asst-acts-h">{page.title}</div> : null}
            {actions.map((a) => (
              <button key={a.label} type="button" role="menuitem" className="asst-act" onClick={() => { setShowActs(false); a.go(); }}>
                <Icon name={a.icon} size={20} /><span>{a.label}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
      {showActs ? <div className="asst-scrim" onClick={() => setShowActs(false)} aria-hidden="true" /> : null}
      <form className="asst-composer" onSubmit={send}>
        <button type="button" className={'asst-plus' + (showActs ? ' open' : '')} aria-label={showActs ? t('Hide quick actions') : t('Show quick actions')} aria-expanded={showActs} aria-controls="asst-actions" onClick={() => setShowActs((v) => !v)}>
          <Icon name="plus" size={22} stroke={2.2} />
        </button>
        <input onFocus={() => setShowActs(false)} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Ask EZOFIS anything…')} aria-label={t('Ask EZOFIS anything')} enterKeyHint="send" />
        <button type="submit" className="asst-send" aria-label={t('Send')} disabled={!q.trim()}><Icon name="send" size={18} color="#fff" /></button>
      </form>
      {!live ? <AskAiSheet open={sample !== null} initial={sample} onClose={() => setSample(null)} answers={sampleAnswers} hints={AI_HINTS} footnote={t('Sample data. Sign in to ask about your own requests.')} /> : null}
    </div>
  );
}
