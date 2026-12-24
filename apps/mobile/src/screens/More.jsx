import React, { useEffect, useState } from 'react';
import { permission, requestPermission, phonePref, setPhonePref, phoneNotify } from '../notify.js';
import { pushRegister, pushUnregister, pushAvailable, pushToken, pushRegistered } from '../push.js';
import { bgSession } from '../background.js';
import { autoRefreshOn, setAutoRefresh } from '../LiveWatcher.jsx';
import { useNavigate } from 'react-router-dom';
import { useStore } from '../store.jsx';
import { LANGUAGES, langInfo, setLang as setAppLang, t, useLang } from '../i18n.js';
import { Icon, Sheet, TopBar } from '../ui.jsx';
import { USER } from '../data.js';
import { authed, loadSession, clearSession } from '../api.js';
import { useSignOut } from '../signOut.js';
import { HELP_URL, openHelp as openDocs } from '../help.js';

// Organization brand for Settings. GET /api/branding (tenant from X-Tenant-Id) is what the web app calls for the tenant's
// branding; brandingJson carries `logo` (data URL or link) and `brandName`. Until the API answers, the name and a monogram show.
const brandCache = new Map();
function useTenantBrand(session) {
  const id = session && session.tenantId;
  const [brand, setBrand] = useState(() => brandCache.get(id) || {});
  useEffect(() => {
    if (!id || brandCache.has(id)) return undefined;
    let off = false;
    authed('/branding').then((d) => {
      const rec = (d && (d.branding || d)) || {};
      let j = rec.brandingJson || rec.json || {};
      if (typeof j === 'string') { try { j = JSON.parse(j); } catch (e) { j = {}; } }
      const logo = String(j.logo || j.logoUrl || '');
      const b = { logo: /^(data:image\/|https:\/\/)/i.test(logo) ? logo : '', name: String(j.brandName || j.appTitle || '').trim() };
      brandCache.set(id, b); if (!off) setBrand(b);
    }).catch(() => { brandCache.set(id, {}); });
    return () => { off = true; };
  }, [id]);
  return brand;
}
const initialsOf = (n) => { const w = String(n || '?').replace(/[^A-Za-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean); return ((w[0] || '?')[0] + (w[1] ? w[1][0] : '')).toUpperCase(); };

const TONE_BG = { p: 'var(--tint-p)', t: 'var(--tint-t)', a: 'var(--tint-a)', r: 'var(--tint-r)' };
const TONE_FG = { p: 'var(--deep)', t: 'var(--teal-dark)', a: 'var(--warn-t)', r: 'var(--bad-t)' };
const TONE_DOT = { p: '#8300E6', t: '#0A7C89', a: '#B45309', r: '#C2264B' };

export function Notifications() {
  const nav = useNavigate();
  const { notifs, markAllRead, markRead, removeNotif, refreshNotifs, unread, live, showToast } = useStore();
  const [f, setF] = useState('all');
  const [perm, setPerm] = useState(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => { permission().then(setPerm); }, []);
  // signed in: the list is the server's (GET /api/notifications), read again whenever this screen opens
  useEffect(() => { if (!live) return; setLoading(true); refreshNotifs().finally(() => setLoading(false)); }, [live, refreshNotifs]);
  const allow = async () => { const p = await requestPermission(); setPerm(p); if (p === 'granted') { setPhonePref(true); showToast(t('Phone notifications are on')); } else if (p === 'denied') showToast(t('Allow notifications for EZOFIS in your phone settings.'), { tone: 'bad' }); };
  const list = notifs.filter((n) => f === 'all' || (f === 'unread' ? n.unread : n.type === f));
  const isToday = (n) => (n.server ? n.today : !/yesterday/i.test(n.time));
  const today = list.filter(isToday);
  const earlier = list.filter((n) => !isToday(n));
  const Item = ({ n }) => (
    <div className="notif-row">
    <button type="button" className={'card' + (n.unread ? '' : ' read')} aria-label={n.unread ? t('Unread: {title}', { title: n.title }) : n.title} onClick={() => { markRead(n.id); nav(n.to); }} style={{ background: n.unread ? TONE_BG[n.tone] : '#fff', display: 'flex', gap: 12, position: 'relative', flex: 1, minWidth: 0, textAlign: 'left' }}>
      <span style={{ flex: 'none', width: 38, height: 38, borderRadius: 999, background: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><span style={{ width: 12, height: 12, borderRadius: 999, background: n.unread ? TONE_DOT[n.tone] : '#D6D0E2' }} /></span>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: 14, fontWeight: n.unread ? 600 : 500, color: n.unread ? TONE_FG[n.tone] : 'var(--body)', overflowWrap: 'anywhere' }}>{n.title}</span>
        <span style={{ display: 'block', fontSize: 13, color: 'var(--body)', marginTop: 2, lineHeight: 1.4, overflowWrap: 'anywhere' }}>{n.body}</span>
        <span className="muted" style={{ display: 'block', fontSize: 11, marginTop: 4 }}>{n.time}</span>
      </span>
      {n.unread ? <span aria-label={t('Unread')} style={{ position: 'absolute', left: 6, top: 6, width: 8, height: 8, borderRadius: 999, background: '#8300E6' }} /> : null}
    </button>
    {n.server ? <button type="button" className="icon-btn notif-del" aria-label={t('Delete {title}', { title: n.title })} onClick={() => { removeNotif(n.id); showToast(t('Notification deleted')); }}><Icon name="close" size={16} color="#9C96AB" /></button> : null}
    </div>
  );
  return (
    <div className="screen">
      <TopBar title={t('Notifications')} back right={<button type="button" className="text-btn" onClick={markAllRead} disabled={!unread}>{t('Mark all read')}</button>} />
      <div style={{ background: 'var(--surface)', padding: '0 var(--gutter) 14px' }}>
        <div className="chips">
          {(live ? [['all', t('All')], ['unread', t('Unread') + (unread ? ' · ' + unread : '')], ['wf', t('Workflow')]] : [['all', t('All') + (unread ? ' · ' + t('{n} new', { n: unread }) : '')], ['wf', t('Workflow')], ['files', t('Files')]]).map(([k, l]) => <button key={k} type="button" className={'chip' + (f === k ? ' on' : '')} onClick={() => setF(k)}>{l}</button>)}
        </div>
      </div>
      <div className="content">
        {live && perm === 'prompt' ? (
          <div className="notice info" style={{ alignItems: "center" }}><Icon name="bell" size={18} /><span className="grow">{t('Get new requests on your phone, even when EZOFIS is closed.')}</span><button type="button" onClick={allow}>{t('Turn on')}</button></div>
        ) : null}
        {today.length ? <div className="sec-label">{t('Today')}</div> : null}
        {today.map((n) => <Item key={n.id} n={n} />)}
        {earlier.length ? <div className="sec-label">{t('Earlier')}</div> : null}
        {earlier.map((n) => <Item key={n.id} n={n} />)}
        {loading && !notifs.length ? <div className="notice info"><span className="spinner" /><span className="grow">{t('Loading notifications…')}</span></div> : null}
        {!list.length && !loading ? <div className="empty"><Icon name="bell" size={40} color="#CFC8DC" />{f === 'unread' ? t("You're all caught up.") : t('No notifications here.')}</div> : null}
      </div>
    </div>
  );
}


export function Settings() {
  const nav = useNavigate();
  const { platformPref, setPlatform, platform, showToast, me, syncSession, live } = useStore();
  const [perm, setPerm] = useState('unsupported');
  const [phoneOn, setPhoneOn] = useState(phonePref());
  const [auto, setAuto] = useState(autoRefreshOn());
  useEffect(() => { let off = false; const upd = () => permission().then((p) => { if (!off) setPerm(p); }); upd(); document.addEventListener('visibilitychange', upd); return () => { off = true; document.removeEventListener('visibilitychange', upd); }; }, []);
  const phoneActive = phoneOn && perm === 'granted';
  const togglePhone = async () => {
    if (phoneActive) { setPhonePref(false); setPhoneOn(false); bgSession(loadSession(), false); pushUnregister(loadSession()); return; }
    let p = perm;
    if (p !== 'granted') p = await requestPermission();
    setPerm(p);
    if (p === 'granted') { setPhonePref(true); setPhoneOn(true); bgSession(loadSession(), true); pushRegister(loadSession()); phoneNotify(t('Phone notifications are on'), t("You'll be told here when a new request is waiting for you.")); }
    else if (p === 'unsupported') showToast(t("This preview can't show phone notifications. Use the app on your phone."));
    else showToast(t('Notifications are blocked. Allow them for EZOFIS in your phone settings.'), { tone: 'bad' });
  };
  const phoneSub = t(perm === 'unsupported' ? 'Not available in this preview' : perm === 'denied' ? 'Blocked in phone settings' : phoneActive ? 'New requests, even when the app is closed' : 'Off · tap to allow');
  const [lang, setLang] = useState(false);
  const language = useLang();
  const [session] = useState(() => loadSession());
  const brand = useTenantBrand(session);
  // Help & docs (docs.ezofis.com) opens in the phone's browser
  const openHelp = () => { if (!openDocs()) showToast(t('Open {url} in your browser', { url: HELP_URL })); };
  const signOut = useSignOut();
  const name = me && me.displayName ? me.displayName : session ? session.email.split('@')[0].replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : USER.name;
  return (
    <div className="screen">
      <TopBar title={t('Settings')} back right={<span />} />
      <div className="content">
        <div className="card p" style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <span style={{ flex: 'none', width: 56, height: 56, borderRadius: 999, background: 'linear-gradient(135deg, #19C1D4, #0A7C89)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'var(--head)', fontWeight: 700, fontSize: 24 }}>{name[0]}</span>
          <div style={{ minWidth: 0 }}><div className="ct">{name}</div><div className="cb" style={{ wordBreak: 'break-all' }}>{session ? [session.email, (me && me.role) || session.role || t('Member'), me && (me.jobTitle || me['Job Title'] || me.department)].filter(Boolean).join(' · ') : `${USER.email} · ${t('sample data')}`}</div></div>
        </div>
        <div className="sec-label">{t('Organization')}</div>
        {session ? (
          <div className="org-card">
            <span className="org-logo">{brand.logo ? <img src={brand.logo} alt={brand.name || session.tenantName} /> : <b>{initialsOf(brand.name || session.tenantName)}</b>}</span>
            <span className="grow">
              <span className="org-n">{brand.name || session.tenantName}</span>
              <span className="org-m">{[(me && me.role) || session.role, me && me.department].filter(Boolean).join(' · ') || t('Member')}</span>
              <span className="org-m">{session.email}</span>
            </span>
          </div>
        ) : (
          <button type="button" className="setting-row" onClick={() => nav('/login')}><span className="ic"><Icon name="user" size={20} /></span><span className="tx">{t('Sign in to your organization')}<small>{t("You're exploring sample data")}</small></span><Icon name="chevR" size={18} color="#5E5873" /></button>
        )}
        <div className="sec-label">{t('Preferences')}</div>
        <div>
          <div className="setting-row"><span className="ic"><Icon name="bell" size={20} /></span><span className="tx">{t('Phone notifications')}<small>{phoneSub}</small></span><button type="button" role="switch" aria-checked={phoneActive} aria-label={t('Phone notifications')} className="switch" onClick={togglePhone} /></div>
          <div className="setting-row"><span className="ic"><Icon name="refresh" size={20} /></span><span className="tx">{t('Auto-refresh')}<small>{auto ? t('Checks for new requests every 45 seconds') : t('Off · pull to refresh manually')}</small></span><button type="button" role="switch" aria-checked={auto} aria-label={t('Auto-refresh')} className="switch" onClick={() => { setAutoRefresh(!auto); setAuto(!auto); }} /></div>
          <button type="button" className="setting-row" onClick={() => setLang(true)}><span className="ic"><Icon name="globe" size={20} /></span><span className="tx">{t('Language')}<small>{langInfo(language).name}</small></span><Icon name="chevR" size={18} color="#5E5873" /></button>
        </div>
        {live ? (
          <>
            <div className="sec-label">{t('Connections')}</div>
            <div>
              <button type="button" className="setting-row" onClick={() => nav('/app/settings/mcp')}><span className="ic"><Icon name="grid" size={20} /></span><span className="tx">{t('MCP connections')}<small>{t('Use EZOFIS from Claude Code, Codex or GitHub Copilot')}</small></span><Icon name="chevR" size={18} color="#5E5873" /></button>
            </div>
          </>
        ) : null}
        <div className="sec-label">{t('Help and support')}</div>
        <div>
          <button type="button" className="setting-row" onClick={openHelp}><span className="ic"><Icon name="help" size={20} /></span><span className="tx">{t('Help & docs')}<small>{t('Guides and documentation on docs.ezofis.com')}</small></span><Icon name="ext" size={18} color="#5E5873" /></button>
          <button type="button" className="setting-row" onClick={signOut}><span className="ic" style={{ background: 'var(--tint-r)', color: 'var(--bad)' }}><Icon name="logout" size={20} /></span><span className="tx" style={{ color: 'var(--bad)' }}>{t('Sign out')}</span></button>
        </div>
        <p className="muted" style={{ fontSize: 12, textAlign: 'center', marginTop: 10 }}>EZOFIS Mobile · V6 · 6.3.4</p>
      </div>
      <Sheet open={lang} onClose={() => setLang(false)} title={t('Choose the app language')}>
        <div className="sheet-list">{LANGUAGES.map((l) => <button key={l.code} type="button" lang={l.code} dir={l.dir || 'ltr'} className={'opt' + (l.code === language ? ' on' : '')} onClick={() => { setAppLang(l.code); setLang(false); }}>{l.name}{l.code !== 'en' ? <small className="opt-sub" lang="en" dir="ltr">{l.english}</small> : null}</button>)}</div>
        <p className="muted" style={{ margin: 0, fontSize: 12 }}>{t('Workflow, form and folder names stay as entered in EZOFIS.')}</p>
      </Sheet>
    </div>
  );
}
