// The sample-data ask sheet (used by the Assistant page when not signed in). Answers are built from the user's own inbox data.
import React, { useEffect, useRef, useState } from 'react';
import { Icon, Sheet, Sparkle } from '../ui.jsx';

// Keyword match for typed questions → one of the answerable questions.
function matchQuestion(text, keys, hints) {
  const t = text.toLowerCase();
  let best = null; let score = 0;
  keys.forEach((k) => {
    const words = (hints[k] || []).concat(k.toLowerCase().split(/\W+/).filter((w) => w.length > 3));
    const s = words.reduce((n, w) => n + (t.includes(w) ? 1 : 0), 0);
    if (s > score) { score = s; best = k; }
  });
  return best;
}

export function AskAiSheet({ open, onClose, answers, hints = {}, initial, footnote }) {
  const keys = Object.keys(answers);
  const [text, setText] = useState('');
  const [thread, setThread] = useState([]);
  const [typing, setTyping] = useState(false);
  const end = useRef(null);
  const ask = (q) => {
    const question = String(q || '').trim();
    if (!question) return;
    const key = keys.includes(question) ? question : matchQuestion(question, keys, hints);
    const answer = key ? answers[key]() : `I can't answer that one yet. Try asking:\n• ${keys.join('\n• ')}`;
    setThread((l) => [...l, { who: 'me', text: question }]);
    setText(''); setTyping(true);
    setTimeout(() => { setThread((l) => [...l, { who: 'ai', text: answer }]); setTyping(false); }, 650);
  };
  useEffect(() => { if (open) { setThread([]); setText(''); if (initial) ask(initial); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (end.current) end.current.scrollIntoView({ block: 'end', behavior: 'smooth' }); }, [thread, typing]);
  return (
    <Sheet open={open} onClose={onClose} title="Ask EZOFIS AI">
      <div className="ai-thread">
        {!thread.length && !typing ? <p className="muted" style={{ margin: 0, fontSize: 13 }}>Ask in your own words, or tap a question.</p> : null}
        {thread.map((m, i) => (m.who === 'me'
          ? <div key={i} className="ai-me">{m.text}</div>
          : <div key={i} className="ai-ans"><span className="ai-av"><Sparkle size={14} color="#fff" /></span><div style={{ whiteSpace: 'pre-line' }}>{m.text}</div></div>))}
        {typing ? <div className="ai-ans"><span className="ai-av"><Sparkle size={14} color="#fff" /></span><span className="ai-dots"><i /><i /><i /></span></div> : null}
        <span ref={end} />
      </div>
      <div className="askai-chips light">{keys.map((k) => <button key={k} type="button" className="askai-chip" onClick={() => ask(k)}><Sparkle size={13} />{k}</button>)}</div>
      <form className="ai-form" onSubmit={(e) => { e.preventDefault(); ask(text); }}>
        <input className="input" placeholder="Ask about your requests…" value={text} onChange={(e) => setText(e.target.value)} aria-label="Your question" />
        <button type="submit" className="btn primary" aria-label="Ask" disabled={!text.trim()} style={{ width: 52, flex: 'none', padding: 0 }}><Icon name="send" size={18} /></button>
      </form>
      {footnote ? <p className="muted" style={{ margin: 0, fontSize: 11 }}>{footnote}</p> : null}
    </Sheet>
  );
}
