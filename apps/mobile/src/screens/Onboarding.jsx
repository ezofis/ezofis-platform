import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Icon, Sheet, Sparkle, TopBar } from '../ui.jsx';
import { authApi, loginErrorMessage, providerFromError, saveSession, loadSession, clearSession, revokeRefreshToken, lastLogin, forgetLastLogin, IS_BROWSER_PREVIEW, WEB_HOST } from '../api.js';
import { prettyName } from '../wf.js';
import { t } from '../i18n.js';
import { bgSession, bgAllowNotifications } from '../background.js';
import { pushUnregister } from '../push.js';
import { getProviderEmail, socialShown, SocialUnavailable, SocialCancelled } from '../social.js';
import { USER } from '../data.js';
import markWhite from '../assets/mark-white.png';
import markColor from '../assets/mark-color.png';
import lockupWhite from '../assets/lockup-white.png';
import lockup from '../assets/lockup-color.png';
import { openHelp } from '../help.js';

export function Splash() {
  const nav = useNavigate();
  // Returning to a remembered account skips the intro and goes straight to Welcome back.
  const next = () => nav(loadSession() ? '/app/home' : lastLogin().email ? '/welcome' : '/loading', { replace: true });
  useEffect(() => { const t = setTimeout(next, loadSession() ? 700 : 1300); return () => clearTimeout(t); }, [nav]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="splash" onClick={next}>
      <img className="mark" src={markWhite} alt="EZOFIS" />
    </div>
  );
}

const LINES = [
  ['Idea. Innovate.\nImplement.', 'Starting EZOFIS…'],
  ['Say goodbye to\ntedious workflows.', 'Securing your session…'],
  ['Your gateway to\nsmarter workflows.', 'Loading your workspace…'],
  ['The human is the boss,\nalways.', 'Ready'],
];

export function Loader() {
  const nav = useNavigate();
  const [i, setI] = useState(0);
  useEffect(() => {
    if (i < 3) { const t = setTimeout(() => setI(i + 1), 1700); return () => clearTimeout(t); }
    const t = setTimeout(() => nav(loadSession() ? '/app/home' : '/welcome', { replace: true }), 1600);
    return () => clearTimeout(t);
  }, [i, nav]);
  return (
    <div className="splash">
      <button type="button" onClick={() => nav(loadSession() ? '/app/home' : '/welcome', { replace: true })} style={{ position: 'absolute', top: 'calc(var(--sat) + 16px)', right: 16, border: 0, background: 'transparent', color: 'rgba(255,255,255,.85)', fontWeight: 500, fontSize: 14, padding: 10 }}>{t('Skip')}</button>
      <div className="loader-line" key={i} aria-live="polite">{t(LINES[i][0])}</div>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
        <div className="loader-bar"><span style={{ width: (i + 1) * 25 + '%' }} /></div>
        <div style={{ fontSize: 12, color: 'rgba(255,255,255,.75)' }}>{t(LINES[i][1])}</div>
      </div>
      <img src={lockupWhite} alt="ezofis" style={{ position: 'absolute', bottom: 'calc(var(--sab) + 40px)', width: 120 }} />
    </div>
  );
}

// Signed-out screens. First time on this phone: "Welcome" (minimal, like the ChatGPT / Claude apps): one short
// rotating line and the sign-in choices within thumb reach. After sign-out or when the session ended, if the phone
// remembers the last account (email, organization, name and sign-in method only, see lastLogin in api.js):
// "Welcome back" (like a banking app): one tap continues with that account.
const WELCOME_LINES = [
  ['Your work,\none question away', 'Approve requests, find documents and get answers from your EZOFIS assistant.'],
  ['Approve on the go', 'Your inbox comes with you: check the form, files and AI insights, then act.'],
  ['File it with AI', 'Scan or upload a document. EZOFIS reads the details and files it in the right folder.'],
];

export function Welcome() {
  const [last, setLast] = useState(() => lastLogin());
  if (last.email) return <WelcomeBack last={last} onOther={() => { forgetLastLogin(); setLast({}); }} />;
  return <WelcomeNew />;
}

function WelcomeNew() {
  const nav = useNavigate();
  const [i, setI] = useState(0);
  useEffect(() => {
    if (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;
    const t = setInterval(() => setI((x) => (x + 1) % WELCOME_LINES.length), 4500);
    return () => clearInterval(t);
  }, []);
  const [h, p] = WELCOME_LINES[i].map((s) => t(s));
  return (
    <div className="screen wl">
      <div className="wl-hero">
        <span className="wl-mark" aria-hidden="true"><Sparkle size={40} color="#fff" /></span>
        <div className="wl-msg" key={i} aria-live="polite"><h1 className="wl-h">{h}</h1><p className="wl-p">{p}</p></div>
        <div className="wl-dots" role="tablist" aria-label={t('About EZOFIS')}>{WELCOME_LINES.map((_, j) => <button key={j} type="button" role="tab" aria-selected={j === i} aria-label={t('Message {n}', { n: j + 1 })} className={j === i ? 'on' : ''} onClick={() => setI(j)} />)}</div>
      </div>
      <div className="wl-actions">
        {socialShown() ? (
          <>
            <button type="button" className="sso" onClick={() => nav('/login?via=google')}><GoogleLogo />{t('Continue with Google')}</button>
            <button type="button" className="sso ms" onClick={() => nav('/login?via=microsoft')}><MicrosoftLogo />{t('Continue with Microsoft')}</button>
          </>
        ) : null}
        <button type="button" className="btn primary" onClick={() => nav('/login')}>{t('Continue with email')}</button>
      </div>
      <div className="wl-foot"><button type="button" className="text-btn" onClick={openHelp}>{t('Help & docs')}</button></div>
    </div>
  );
}

function WelcomeBack({ last, onOther }) {
  const nav = useNavigate();
  const name = (last.name && !last.name.includes('@') ? last.name : prettyName(last.email) || '').trim();
  const first = name.split(' ')[0];
  return (
    <div className="screen wl back">
      <div className="wl-hero">
        <span className="wl-av" aria-hidden="true">{(first || '?')[0].toUpperCase()}</span>
        <h1 className="wl-h">{first ? t('Welcome back, {name}', { name: first }) : t('Welcome back')}</h1>
        <p className="wl-p wl-who"><span>{last.email}</span>{last.tenantName && last.tenantName.toLowerCase() !== String(last.email).toLowerCase() ? <span>{last.tenantName}</span> : null}</p>
      </div>
      <div className="wl-actions">
        <button type="button" className="btn wl-continue" onClick={() => nav('/login?continue=1')}>
          {last.via === 'google' ? <GoogleLogo /> : last.via === 'microsoft' ? <MicrosoftLogo /> : null}
          <span className="wl-as">{first ? t('Continue as {name}', { name: first }) : t('Continue')}</span>
        </button>
        <button type="button" className="text-btn wl-other" onClick={onOther}>{t('Use a different account')}</button>
      </div>
      <div className="wl-foot"><button type="button" className="text-btn" onClick={openHelp}>{t('Help & docs')}</button></div>
    </div>
  );
}

// Provider marks for the sign-in buttons, in each provider's own colours (Google "G", Microsoft four squares).
function GoogleLogo() {
  return (
    <svg className="sso-logo" width="20" height="20" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}
function MicrosoftLogo() {
  return (
    <svg className="sso-logo" width="20" height="20" viewBox="0 0 21 21" aria-hidden="true">
      <rect x="1" y="1" width="9" height="9" fill="#F25022" /><rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
      <rect x="1" y="11" width="9" height="9" fill="#00A4EF" /><rect x="11" y="11" width="9" height="9" fill="#FFB900" />
    </svg>
  );
}

function OtpInput({ value, onChange, length = 6 }) {
  return (
    <div style={{ position: 'relative' }}>
      <input id="otp" aria-label={t('{n}-digit code', { n: length })} inputMode="numeric" autoComplete="one-time-code" maxLength={length} value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, length))}
        style={{ position: 'absolute', inset: 0, opacity: 0, width: '100%', height: '100%', fontSize: 16 }} autoFocus />
      <div className="pin-row" aria-hidden="true" style={{ gap: 8 }}>
        {Array.from({ length }, (_, i) => <span key={i} className={'pin' + (i === value.length ? ' on' : '')} style={{ width: 46, height: 56, fontSize: 22, fontWeight: 600 }}>{value[i] || ''}</span>)}
      </div>
    </div>
  );
}

export function Login() {
  const nav = useNavigate();
  const [step, setStep] = useState('email');          // email | org | password | otp | guest
  const [email, setEmail] = useState(() => lastLogin().email || '');
  const [pw, setPw] = useState('');
  const [show, setShow] = useState(false);
  const [tenants, setTenants] = useState([]);
  const [tenant, setTenant] = useState(null);
  const [via, setVia] = useState('password');         // password | google | microsoft
  const [challenge, setChallenge] = useState(null);
  const [code, setCode] = useState('');
  const [left, setLeft] = useState(0);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [socialInfo, setSocialInfo] = useState(null);
  const [needs, setNeeds] = useState(null);           // 'google' | 'microsoft' when the account can't use a password
  const socialIdToken = useRef('');
  const [params] = useSearchParams();
  const cont = useRef(params.get('continue') === '1');

  useEffect(() => {
    if (step !== 'otp' || left <= 0) return undefined;
    const t = setTimeout(() => setLeft(left - 1), 1000);
    return () => clearTimeout(t);
  }, [step, left]);

  const done = (login, t, how = via) => { const s = saveSession(login, t, email.trim(), how); bgSession(s); bgAllowNotifications(); nav('/app/home', { replace: true }); };
  const run = async (fn) => { setErr(''); setBusy(true); try { await fn(); } finally { setBusy(false); } };

  const afterTenants = async (list, mode, verifiedEmail) => {
    if (!list.tenants.length) { setErr(mode === 'password' ? t('No EZOFIS account uses this email. Check it, or ask your administrator for an invite.') : t('No EZOFIS organization has {email}.', { email: verifiedEmail })); return; }
    setTenants(list.tenants);
    // "Continue as …" from Welcome back: go straight to the organization used last time on this phone.
    const prev = cont.current && list.tenants.find((tn) => tn.tenantId === lastLogin().tenantId);
    if (prev) { await chooseTenant(prev, mode, verifiedEmail); return; }
    if (list.requiresOrgSelection || list.tenants.length > 1) { setStep('org'); return; }
    await chooseTenant(list.tenants[0], mode, verifiedEmail);
  };

  const chooseTenant = async (tn, mode = via, verifiedEmail = email) => {
    setTenant(tn);
    if (mode === 'password') { setStep('password'); return; }
    try {
      // tn, not t: t is the translation function, and t.tenantId sent no organization at all.
      const login = await authApi.social(verifiedEmail, mode, tn.tenantId, socialIdToken.current);
      done(login, tn, mode);
    } catch (e) { setErr(loginErrorMessage(e, 'social')); setStep('email'); }
  };

  const submitEmail = (e) => {
    e.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) { setErr(t('Enter your work email, for example name@company.com.')); return; }
    setVia('password');
    run(async () => { try { await afterTenants(await authApi.tenants(email), 'password'); } catch (x) { setErr(loginErrorMessage(x)); } });
  };

  const submitPassword = (e) => {
    e && e.preventDefault();
    if (!pw) { setErr(t('Enter your password.')); return; }
    run(async () => {
      try {
        const r = await authApi.login(email, pw, tenant.tenantId);
        if (r.kind === 'success') done(r, tenant, 'password');
        else if (r.kind === '2fa') { setChallenge(r); setCode(''); setLeft(Number(r.expiresInSeconds) || 300); setStep('otp'); }
        else setStep('guest');
      } catch (x) {
        // The server names the method an account must use ("You should login with Microsoft."): offer that button.
        const p = providerFromError(x);
        if (p) { setPw(''); setNeeds(p); setErr(''); return; }
        setErr(loginErrorMessage(x, 'password'));
      }
    });
  };

  const submitOtp = (e) => {
    e && e.preventDefault();
    if (code.length < 6) { setErr(t('Enter the 6-digit code.')); return; }
    run(async () => {
      try { done(await authApi.complete2fa(challenge.tempToken, code, challenge.tenantId || tenant.tenantId), tenant, 'password'); }
      catch (x) { setErr(loginErrorMessage(x, '2fa')); }
    });
  };
  useEffect(() => { if (step === 'otp' && code.length === 6 && !busy) submitOtp(); }, [code]); // eslint-disable-line

  const social = (provider) => {
    setVia(provider);
    run(async () => {
      let id;
      try { id = await getProviderEmail(provider); }
      catch (x) { if (x instanceof SocialCancelled) return; if (x instanceof SocialUnavailable) setSocialInfo(provider); else setErr(x.message); return; }
      setEmail(id.email);
      socialIdToken.current = id.idToken || '';
      try { await afterTenants(await authApi.tenants(id.email), provider, id.email); } catch (x) { setErr(loginErrorMessage(x, 'social')); }
    });
  };

  // Started from the welcome screen: "Continue with Google / Microsoft" (?via=…) or "Continue as …" (?continue=1).
  useEffect(() => {
    const v = params.get('via');
    const l = lastLogin();
    if (v === 'google' || v === 'microsoft') { social(v); return; }
    if (!cont.current || !l.email) return;
    if (l.via === 'google' || l.via === 'microsoft') { social(l.via); return; }
    setVia('password');
    run(async () => { try { await afterTenants(await authApi.tenants(l.email), 'password'); } catch (x) { setErr(loginErrorMessage(x)); } });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const back = () => {
    setErr(''); setNeeds(null);
    if (step === 'otp' || step === 'guest') { setStep('password'); setChallenge(null); return; }
    if (step === 'password' && tenants.length > 1) { setStep('org'); return; }
    if (step === 'password' || step === 'org') { setStep('email'); setPw(''); return; }
    nav('/welcome');
  };
  const titles = { email: t('Sign in'), org: t('Choose organization'), password: t('Enter password'), otp: t("Verify it's you"), guest: t('Set your password') };
  const spinner = <span className="spinner" style={{ borderColor: 'rgba(255,255,255,.4)', borderTopColor: '#fff' }} />;

  return (
    <div className="screen" style={{ minHeight: '100dvh' }}>
      <TopBar title={titles[step]} back onBack={back} right={<span />} />
      <div className="content" style={{ gap: 18, maxWidth: 480 }}>
        {step === 'email' ? (
          <form onSubmit={submitEmail} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            <img src={lockup} alt="ezofis" style={{ width: 168, marginTop: 6 }} />
            <p style={{ margin: 0, fontSize: 15, color: 'var(--muted)', lineHeight: 1.5 }}>{t('Sign in with your EZOFIS work account.')}</p>
            {IS_BROWSER_PREVIEW ? <div className="notice info" role="note"><span className="grow">{t("You're viewing the web preview. Sign-in works in the Android app (APK). Here, use Explore with sample data below to try every screen.")}</span></div> : null}
            <div className="field">
              <label htmlFor="em">{t('Work email')} <span className="req">*</span></label>
              <input id="em" className={'input' + (err ? ' error' : '')} type="email" inputMode="email" autoComplete="username" autoCapitalize="none" placeholder="name@company.com" value={email} onChange={(e) => { setEmail(e.target.value); setErr(''); }} />
              {err ? <span className="err" role="alert">{t(err)}</span> : null}
            </div>
            <button type="submit" className="btn primary" disabled={busy}>{busy && via === 'password' ? spinner : t('Continue')}</button>
            {socialShown() ? (
              <>
                <div className="or">or</div>
                <button type="button" className="sso" onClick={() => social('google')} disabled={busy}><GoogleLogo />{busy && via === 'google' ? t('Signing in…') : t('Sign in with Google')}</button>
                <button type="button" className="sso ms" onClick={() => social('microsoft')} disabled={busy}><MicrosoftLogo />{busy && via === 'microsoft' ? t('Signing in…') : t('Sign in with Microsoft')}</button>
              </>
            ) : null}
            <button type="button" className="text-btn" style={{ alignSelf: 'center', color: 'var(--muted)', fontWeight: 500 }} onClick={() => nav('/app/home', { replace: true })}>{t('Explore with sample data instead')}</button>
          </form>
        ) : null}

        {step === 'org' ? (
          <>
            <p style={{ margin: 0, fontSize: 15, color: 'var(--muted)', lineHeight: 1.5 }}><b style={{ color: 'var(--ink)' }}>{email}</b> belongs to {tenants.length} organizations. Choose one to sign in to.</p>
            <div className="sheet-list">
              {tenants.map((tn) => (
                <button key={tn.tenantId} type="button" className="opt" disabled={busy} onClick={() => run(() => chooseTenant(tn))}>
                  <span className="ic" style={{ width: 36, height: 36, borderRadius: 10, background: 'var(--tint-p)', color: 'var(--purple)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Icon name="building" size={18} /></span>
                  <span style={{ flex: 1 }}><span style={{ display: 'block', fontWeight: 600 }}>{tn.name}</span><span className="muted" style={{ fontSize: 12 }}>{tn.role}</span></span>
                  <Icon name="chevR" size={18} color="#5E5873" />
                </button>
              ))}
            </div>
            {err ? <span className="err" role="alert">{t(err)}</span> : null}
          </>
        ) : null}

        {step === 'password' && needs ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            <div className="id-card">
              <span style={{ fontWeight: 600 }}><Icon name="user" size={20} color="#8300E6" /><span className="clip">{email}</span></span>
              <span className="muted"><Icon name="building" size={20} color="#8300E6" /><span className="clip">{tenant && tenant.name}</span></span>
            </div>
            <div className="notice info" role="alert" data-testid="needs-provider"><span className="grow">{needs === 'microsoft' ? t('This account signs in with Microsoft (Office 365), not a password.') : t('This account signs in with Google, not a password.')}</span></div>
            {socialShown()
              ? (needs === 'microsoft'
                ? <button type="button" className="sso ms" onClick={() => { setNeeds(null); social('microsoft'); }} disabled={busy}><MicrosoftLogo />{t('Sign in with Microsoft')}</button>
                : <button type="button" className="sso" onClick={() => { setNeeds(null); social('google'); }} disabled={busy}><GoogleLogo />{t('Sign in with Google')}</button>)
              : <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t('This sign-in isn\'t available in the iPhone app yet. Sign in on the web at {host}.', { host: WEB_HOST })}</p>}
            <button type="button" className="text-btn" style={{ alignSelf: 'center' }} onClick={() => { setNeeds(null); setStep('email'); }}>{t('Use a different account')}</button>
          </div>
        ) : null}

        {step === 'password' && !needs ? (
          <form onSubmit={submitPassword} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            <div className="id-card">
              <span style={{ fontWeight: 600 }}><Icon name="user" size={20} color="#8300E6" />{email}</span>
              <span className="muted"><Icon name="building" size={20} color="#8300E6" />{tenant && tenant.name}{tenants.length > 1 ? <button type="button" className="text-btn" style={{ height: 28, marginLeft: 'auto' }} onClick={() => setStep('org')}>{t('Change')}</button> : null}</span>
            </div>
            <div className="field">
              <label htmlFor="pw">{t('Password')} <span className="req">*</span></label>
              <div style={{ position: 'relative' }}>
                <input id="pw" className={'input' + (err ? ' error' : '')} type={show ? 'text' : 'password'} autoComplete="current-password" autoFocus placeholder={t('Password')} value={pw} onChange={(e) => { setPw(e.target.value); setErr(''); }} style={{ paddingRight: 52 }} />
                <button type="button" className="icon-btn" aria-label={show ? t('Hide password') : t('Show password')} onClick={() => setShow(!show)} style={{ position: 'absolute', right: 4, top: 4 }}><Icon name="eye" size={20} color="#5E5873" /></button>
              </div>
              {err ? <span className="err" role="alert">{t(err)}</span> : null}
              <span className="muted" style={{ fontSize: 12 }}>{t('Forgot your password? Reset it from {host} or ask your administrator.', { host: WEB_HOST })}</span>
            </div>
            <button type="submit" className="btn primary" disabled={busy}>{busy ? spinner : t('Sign in')}</button>
          </form>
        ) : null}

        {step === 'otp' && challenge ? (
          <form onSubmit={submitOtp} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            <p style={{ margin: 0, fontSize: 15, color: 'var(--muted)', lineHeight: 1.5 }}>
              {/authenticator/i.test(challenge.method || '') ? t('Open your authenticator app and enter the 6-digit code for EZOFIS.') : t(challenge.message || 'A code was sent to your email.') + ' ' + t('Enter it below.')}
            </p>
            <OtpInput value={code} onChange={(v) => { setCode(v); setErr(''); }} />
            {err ? <span className="err" role="alert" style={{ textAlign: 'center' }}>{err}</span> : null}
            <div className="muted" style={{ fontSize: 13, textAlign: 'center' }}>{left > 0 ? t('Code expires in {time}', { time: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` }) : t('Code expired.')}</div>
            <button type="submit" className="btn primary" disabled={busy || code.length < 6}>{busy ? spinner : t('Verify')}</button>
            {!/authenticator/i.test(challenge.method || '') ? <button type="button" className="text-btn" style={{ alignSelf: 'center', fontSize: 14 }} disabled={busy} onClick={() => submitPassword()}>{t('Send a new code')}</button> : null}
          </form>
        ) : null}

        {step === 'guest' ? (
          <div className="card a"><div className="ct">{t('Set a password first')}</div><div className="cb">{t('You were invited as a guest. Open the invitation link from your email to set your password, then sign in here.')}</div></div>
        ) : null}
      </div>

      <Sheet open={!!socialInfo} onClose={() => setSocialInfo(null)} title={socialInfo ? t(socialInfo === 'google' ? 'Sign in with Google' : 'Sign in with Microsoft') : ''}>
        <p style={{ margin: 0, fontSize: 15, lineHeight: 1.6, color: 'var(--body)' }}>{socialInfo ? t(socialInfo === 'google' ? 'Google sign-in works in the official EZOFIS Android app. For now, sign in with your email and password.' : 'Microsoft sign-in works in the official EZOFIS Android app. For now, sign in with your email and password.') : ''}</p>
        <button type="button" className="btn primary" onClick={() => setSocialInfo(null)}>{t('Use email and password')}</button>
      </Sheet>
    </div>
  );
}

const PIN_KEY = 'ezofis.pin';
const hashPin = (pin, salt) => { let h = 2166136261; for (const c of salt + ':' + pin) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return (h >>> 0).toString(16); };
const readPin = () => { try { return localStorage.getItem(PIN_KEY); } catch (e) { return null; } };
const writePin = (v) => { try { v ? localStorage.setItem(PIN_KEY, v) : localStorage.removeItem(PIN_KEY); } catch (e) { /* storage unavailable */ } };

export function Passcode() {
  const nav = useNavigate();
  const [params] = useSearchParams();
  const session = loadSession();
  const demo = params.get('demo') === '1' || !session;
  const stored = readPin();
  const mode = demo ? 'demo' : params.get('setup') === '1' || !stored ? 'create' : 'unlock';
  const [code, setCode] = useState('');
  const [first, setFirst] = useState(null);
  const [shake, setShake] = useState(false);
  const [msg, setMsg] = useState('');
  const salt = session ? session.userId || session.email : 'demo';
  const fail = (m) => { setMsg(m); setShake(true); setTimeout(() => { setShake(false); setCode(''); }, 400); };
  const press = (d) => { setMsg(''); setCode((c) => (c.length < 4 ? c + d : c)); };
  const verify = () => {
    if (code.length < 4) { fail(t('Enter all 4 digits.')); return; }
    if (mode === 'demo') { nav('/app/home', { replace: true }); return; }
    if (mode === 'create') {
      if (!first) { setFirst(code); setCode(''); return; }
      if (first !== code) { setFirst(null); fail(t("Passcodes didn't match. Start again.")); return; }
      writePin(hashPin(code, salt)); nav('/app/home', { replace: true }); return;
    }
    if (hashPin(code, salt) === stored) nav('/app/home', { replace: true }); else fail(t('Wrong passcode. Try again.'));
  };
  useEffect(() => { if (code.length === 4) { const t = setTimeout(verify, 250); return () => clearTimeout(t); } return undefined; }, [code]); // eslint-disable-line
  const forgot = () => { pushUnregister(loadSession()); revokeRefreshToken(); clearSession(); bgSession(null); writePin(null); nav('/login', { replace: true }); };
  const title = t(mode === 'create' ? (first ? 'Confirm passcode' : 'Create a passcode') : 'Enter passcode');
  const sub = t(mode === 'create' ? (first ? 'Enter the same 4 digits again.' : 'Choose a 4-digit passcode to unlock EZOFIS on this device.') : mode === 'demo' ? 'Sample-data mode: enter any 4 digits.' : 'Unlock EZOFIS with your 4-digit passcode.');
  return (
    <div className="screen" style={{ minHeight: '100dvh' }}>
      <TopBar title={title} back={mode === 'unlock' ? false : '/login'} right={<span />} />
      <div className="content" style={{ gap: 20, maxWidth: 480 }}>
        <p style={{ margin: 0, fontSize: 15, color: 'var(--muted)' }}>{sub}</p>
        <div className="id-card">
          <span style={{ fontWeight: 600, fontSize: 15 }}><Icon name="mail" size={20} color="#8300E6" />{session ? session.email : USER.email}</span>
          <span className="muted"><Icon name="building" size={20} color="#8300E6" />{session ? session.tenantName : t('Sample organization')}</span>
        </div>
        <div className={'pin-row' + (shake ? ' shake' : '')} aria-label={t('{n} of 4 digits entered', { n: code.length })}>
          {[0, 1, 2, 3].map((i) => <span key={i} className={'pin' + (i === code.length ? ' on' : '')}>{i < code.length ? <i /> : null}</span>)}
        </div>
        {msg ? <span className="err" role="alert" style={{ textAlign: 'center' }}>{msg}</span> : null}
        {mode === 'unlock' ? <button type="button" className="text-btn" style={{ alignSelf: 'center', fontSize: 15 }} onClick={forgot}>{t('Forgot passcode? Sign in again')}</button> : null}
        <div className="keypad">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => <button key={d} type="button" onClick={() => press(d)}>{d}</button>)}
          <span />
          <button type="button" onClick={() => press('0')}>0</button>
          <button type="button" aria-label={t('Delete')} onClick={() => setCode((c) => c.slice(0, -1))}><Icon name="back" size={22} /></button>
        </div>
        <button type="button" className="btn primary" onClick={verify}>{mode === 'create' && !first ? t('Next') : t('Verify')}</button>
      </div>
    </div>
  );
}
