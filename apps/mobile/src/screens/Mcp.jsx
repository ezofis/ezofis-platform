import React, { useCallback, useEffect, useState } from 'react';
import { useStore } from '../store.jsx';
import { WEB_HOST } from '../api.js';
import { MCP_KEY_ENV, MCP_SERVER_URL, MCP_TOOLSETS, mcpApi, mcpErrorCode, setupSnippet } from '../mcp.js';
import { t } from '../i18n.js';
import { Icon, Pill, Sheet, TopBar } from '../ui.jsx';

// Settings > MCP connections: the same switches as the web's Settings > MCP. Admins turn MCP on for the organization
// (with the AI-provider notice) and choose what assistants may use; everyone whose role may use MCP sees how to connect
// an assistant and manages their own MCP keys. Roles are chosen on the web (Settings > Roles & Permissions).

const TOOLSET_LABEL = {
  account: 'Account', agents: 'Agents', requests: 'Requests', documents: 'Documents', workflow_design: 'Workflow design',
  forms: 'Forms', portals: 'Portals', sign: 'Sign requests', connectors: 'Connectors and email intake', reports: 'Reports and dashboards', admin: 'Admin',
};
const CLIENTS = [{ id: 'claude', name: 'Claude Code' }, { id: 'codex', name: 'Codex' }, { id: 'copilot', name: 'GitHub Copilot' }];

function errorText(code, fallback) {
  switch (code) {
    case 'forbidden': return t('You are not allowed to do this.');
    case 'mcp_disabled': return t('MCP is switched off for your organization. Ask an admin to switch it on.');
    case 'mcp_not_allowed': return t('Your role may not use MCP. Ask an admin to allow it.');
    case 'notice_not_acknowledged': return t('Read and accept the notice before switching MCP on.');
    case 'read_only_key': return t('Your organization allows only read-only MCP keys.');
    case 'offline': return t("Can't reach EZOFIS. Check your internet connection and try again.");
    default: return fallback || t('That did not work. Nothing was saved. Try again.');
  }
}

const fmtDate = (s) => { if (!s) return t('Never'); const d = new Date(s); return isNaN(d) ? s : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); };

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* fall back below */ }
  try {
    const ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok;
  } catch (e) { return false; }
}

function CopyBox({ text, label, onCopied }) {
  return (
    <div className="mcp-copy">
      <pre dir="ltr">{text}</pre>
      <button type="button" className="btn outline-grey small" aria-label={label} onClick={async () => onCopied(await copyText(text))}><Icon name="doc" size={16} />{t('Copy')}</button>
    </div>
  );
}

const fromSettings = (s) => ({ enabled: s.enabled, readOnlyKeys: s.readOnlyKeys, toolsets: MCP_TOOLSETS.filter((x) => s.toolsets.includes(x)), acknowledged: false });
const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
const isDirty = (s, f) => s.enabled !== f.enabled || s.readOnlyKeys !== f.readOnlyKeys || !sameSet(s.toolsets.filter((x) => MCP_TOOLSETS.includes(x)), f.toolsets);

function OrgSettings({ saved, onSaved }) {
  const { showToast } = useStore();
  const [form, setForm] = useState(() => fromSettings(saved));
  const [busy, setBusy] = useState(false);
  useEffect(() => { setForm(fromSettings(saved)); }, [saved]);
  const set = (p) => setForm((f) => ({ ...f, ...p }));
  const needsNotice = form.enabled && !saved.enabled;
  const dirty = isDirty(saved, form);
  const canSave = dirty && (!needsNotice || form.acknowledged);
  const locked = !form.enabled;
  const all = form.toolsets.length === MCP_TOOLSETS.length;
  const save = async () => {
    setBusy(true);
    try { onSaved(await mcpApi.save(saved, form)); showToast(t('MCP settings saved.')); }
    catch (e) { showToast(errorText(mcpErrorCode(e), e.message), { tone: 'bad' }); }
    finally { setBusy(false); }
  };
  return (
    <>
      <div className="sec-label">{t('For your organization · admins')}</div>
      {!saved.platformEnabled ? <div className="notice info"><Icon name="help" size={18} /><span className="grow">{t('MCP is not available on this EZOFIS environment yet. You can prepare the settings; keys work once EZOFIS switches it on.')}</span></div> : null}
      <div className="card mcp-step">
        <div className="setting-row" style={{ borderBottom: 0, minHeight: 0, padding: 0 }}>
          <span className="mcp-n">1</span>
          <span className="tx">{t('Allow MCP for this organization')}<small>{t('When off, every MCP key in your organization is refused. Keys are kept, so switching on again restores them.')}</small></span>
          <button type="button" role="switch" aria-checked={form.enabled} aria-label={t('Allow MCP for this organization')} className="switch" disabled={busy} onClick={() => set({ enabled: !form.enabled, acknowledged: false })} />
        </div>
        <div className={'notice ' + (saved.acknowledgedBy && !needsNotice ? 'info' : 'warn')} role="note">
          <span className="grow">
            <b>{t('Before you turn it on')}</b><br />
            {t("When people use EZOFIS through a coding assistant, what they read and change in EZOFIS (documents, requests, form entries, comments, settings) is sent to that assistant's AI provider (for example Anthropic, OpenAI, GitHub) under the person's own agreement with that provider. EZOFIS does not control that provider. Only switch this on if your organization allows these tools.")}
            {needsNotice ? (
              <label className="mcp-tick"><input type="checkbox" checked={form.acknowledged} disabled={busy} onChange={(e) => set({ acknowledged: e.target.checked })} />{t('I have read this notice and my organization allows these tools.')}</label>
            ) : null}
            {saved.acknowledgedBy ? <><br /><small>{t('Accepted by {name} on {date}.', { name: saved.acknowledgedBy, date: fmtDate(saved.acknowledgedAt) })}</small></> : null}
          </span>
        </div>
      </div>
      <div className={'card mcp-step' + (locked ? ' off' : '')}>
        <div className="row-between" style={{ gap: 8 }}>
          <span className="mcp-h"><span className="mcp-n">2</span>{t('What assistants can use · {n} of {total}', { n: locked ? 0 : form.toolsets.length, total: MCP_TOOLSETS.length })}</span>
          <button type="button" className="text-btn" disabled={busy || locked} onClick={() => set({ toolsets: all ? [] : [...MCP_TOOLSETS] })}>{all ? t('Clear all') : t('Select all')}</button>
        </div>
        <div className="mcp-tools">
          {MCP_TOOLSETS.map((x) => (
            <label key={x} className="mcp-tick"><input type="checkbox" disabled={busy || locked} checked={!locked && form.toolsets.includes(x)} onChange={(e) => set({ toolsets: e.target.checked ? [...form.toolsets, x] : form.toolsets.filter((y) => y !== x) })} />{t(TOOLSET_LABEL[x])}</label>
          ))}
        </div>
        <div className="setting-row" style={{ borderBottom: 0, minHeight: 0, padding: '6px 0 0' }}>
          <span className="tx">{t('Read-only keys only')}<small>{t('Only read-only keys can be made, and existing read-and-write keys act as read-only.')}</small></span>
          <button type="button" role="switch" aria-checked={!locked && form.readOnlyKeys} aria-label={t('Read-only keys only')} className="switch" disabled={busy || locked} onClick={() => set({ readOnlyKeys: !form.readOnlyKeys })} />
        </div>
      </div>
      <p className="muted" style={{ margin: 0, fontSize: 12 }}>{t('Which roles may use MCP is set on {host} under Settings > Roles & Permissions.', { host: WEB_HOST })}</p>
      <div style={{ display: 'flex', gap: 10 }}>
        <button type="button" className="btn outline-grey" style={{ flex: 1 }} disabled={!dirty || busy} onClick={() => setForm(fromSettings(saved))}>{t('Discard')}</button>
        <button type="button" className="btn primary" style={{ flex: 1 }} disabled={!canSave || busy} onClick={save}>{busy ? <span className="spinner" style={{ borderTopColor: '#fff' }} /> : null}{t('Save')}</button>
      </div>
      {dirty && needsNotice && !form.acknowledged ? <p className="hint" style={{ margin: 0 }}>{t('Tick the notice to switch MCP on.')}</p> : null}
    </>
  );
}

function MyKeys({ status }) {
  const { showToast } = useStore();
  const [keys, setKeys] = useState(null);
  const [making, setMaking] = useState(false);
  const [name, setName] = useState('');
  const [scope, setScope] = useState('mcp-read');
  const [days, setDays] = useState(30);
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [revoke, setRevoke] = useState(null);
  const load = useCallback(() => mcpApi.myKeys().then(setKeys).catch(() => setKeys([])), []);
  useEffect(() => { load(); }, [load]);
  const create = async () => {
    if (!name.trim()) { showToast(t('Give the key a name.'), { tone: 'bad' }); return; }
    setBusy(true);
    try { const k = await mcpApi.createKey({ name: name.trim(), scope: status.readOnlyKeys ? 'mcp-read' : scope, daysValid: days }); setSecret(k); setMaking(false); setName(''); load(); }
    catch (e) { showToast(errorText(mcpErrorCode(e), e.message), { tone: 'bad' }); }
    finally { setBusy(false); }
  };
  const doRevoke = async () => {
    const k = revoke; setRevoke(null);
    try { await mcpApi.revokeKey(k.id); showToast(t('Key revoked.')); load(); } catch (e) { showToast(errorText(mcpErrorCode(e), e.message), { tone: 'bad' }); }
  };
  if (!status.keysAllowed) return <div className="notice warn"><Icon name="lock" size={18} /><span className="grow">{t('Keys need a plan on this organization. See {host}.', { host: WEB_HOST })}</span></div>;
  return (
    <>
      <div className="sec-label">{t('My MCP keys')}</div>
      {secret ? (
        <div className="card mcp-step mcp-secret" role="alert">
          <b>{t('Copy your new key now')}</b>
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t("You won't see it again. Put it in the {env} environment variable on your computer, never in a file you share.", { env: MCP_KEY_ENV })}</p>
          <CopyBox text={secret} label={t('Copy the key')} onCopied={(ok) => showToast(ok ? t('Key copied') : t("Couldn't copy. Select the key and copy it."), ok ? undefined : { tone: 'bad' })} />
          <button type="button" className="btn neutral small" onClick={() => setSecret('')}>{t("I've copied it")}</button>
        </div>
      ) : null}
      {keys === null ? <div className="skel" style={{ height: 60 }} /> : null}
      {keys && !keys.length && !making ? <p className="muted" style={{ margin: 0, fontSize: 13 }}>{status.signIn ? t('No keys yet. Your assistant can sign in with the browser instead, so you may not need one.') : t('No keys yet.')}</p> : null}
      {keys && keys.map((k) => (
        <div key={k.id} className="card mcp-key">
          <span className="grow" style={{ minWidth: 0 }}>
            <span className="mcp-key-n">{k.name || k.hint}</span>
            <span className="mcp-key-m" dir="ltr">{k.hint}</span>
            <span className="mcp-key-m">{(k.scope === 'mcp' ? t('Read and write') : t('Read only')) + ' · ' + (k.expired ? t('Expired') : t('Expires {date}', { date: fmtDate(k.expiresAt) }))}</span>
          </span>
          <button type="button" className="btn danger small" onClick={() => setRevoke(k)}>{t('Revoke')}</button>
        </div>
      ))}
      {making ? (
        <div className="card mcp-step">
          <label className="field"><span className="lab">{t('Key name')}</span><input className="input" value={name} maxLength={60} placeholder={t('For example: My laptop')} onChange={(e) => setName(e.target.value)} disabled={busy} /></label>
          <div className="field"><span className="lab">{t('Access')}</span>
            <div className="mcp-seg" role="radiogroup" aria-label={t('Access')}>
              <button type="button" role="radio" aria-checked={scope === 'mcp-read' || status.readOnlyKeys} onClick={() => setScope('mcp-read')}>{t('Read only')}</button>
              <button type="button" role="radio" aria-checked={scope === 'mcp' && !status.readOnlyKeys} disabled={status.readOnlyKeys} onClick={() => setScope('mcp')}>{t('Read and write')}</button>
            </div>
            {status.readOnlyKeys ? <small className="muted">{t('Your organization allows only read-only MCP keys.')}</small> : null}
          </div>
          <div className="field"><span className="lab">{t('Valid for')}</span>
            <div className="mcp-seg" role="radiogroup" aria-label={t('Valid for')}>
              {[7, 30, 90].map((d) => <button key={d} type="button" role="radio" aria-checked={days === d} onClick={() => setDays(d)}>{t('{n} days', { n: d })}</button>)}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 10 }}>
            <button type="button" className="btn outline-grey small" style={{ flex: 1 }} onClick={() => setMaking(false)} disabled={busy}>{t('Cancel')}</button>
            <button type="button" className="btn primary small" style={{ flex: 1 }} onClick={create} disabled={busy}>{busy ? <span className="spinner" style={{ borderTopColor: '#fff' }} /> : null}{t('Create key')}</button>
          </div>
        </div>
      ) : !secret ? <button type="button" className="btn outline-grey small" onClick={() => setMaking(true)}><Icon name="plus" size={18} />{t('Create a key')}</button> : null}
      <Sheet open={!!revoke} onClose={() => setRevoke(null)} title={t('Revoke this key?')}>
        <p className="muted" style={{ margin: '0 0 16px', fontSize: 14 }}>{t('Assistants that use “{name}” stop working with EZOFIS straight away.', { name: revoke ? revoke.name || revoke.hint : '' })}</p>
        <div style={{ display: 'flex', gap: 10 }}>
          <button type="button" className="btn outline-grey" style={{ flex: 1 }} onClick={() => setRevoke(null)}>{t('Cancel')}</button>
          <button type="button" className="btn danger" style={{ flex: 1 }} onClick={doRevoke}>{t('Revoke')}</button>
        </div>
      </Sheet>
    </>
  );
}

export default function Mcp() {
  const { live, showToast } = useStore();
  const [status, setStatus] = useState(null);
  const [settings, setSettings] = useState(undefined); // undefined loading, null not an admin
  const [err, setErr] = useState('');
  const [client, setClient] = useState('claude');
  const load = useCallback(() => {
    setErr('');
    mcpApi.status().then(setStatus).catch((e) => setErr(errorText(mcpErrorCode(e), t('Could not load the MCP settings.'))));
    mcpApi.settings().then(setSettings).catch(() => setSettings(null));
  }, []);
  useEffect(() => { if (live) load(); }, [live, load]);
  // Saving the organization switch changes what this person can do: read the status again.
  const onSaved = (s) => { setSettings(s); mcpApi.status().then(setStatus).catch(() => {}); };
  const url = (status && status.serverUrl) || MCP_SERVER_URL;
  const copied = (ok) => showToast(ok ? t('Copied') : t("Couldn't copy. Select the text and copy it."), ok ? undefined : { tone: 'bad' });
  const on = status && status.organizationEnabled;
  return (
    <div className="screen">
      <TopBar title={t('MCP connections')} back="/app/settings" right={<span />} />
      <div className="content">
        <p className="muted" style={{ margin: 0, fontSize: 14 }}>{t('Let coding assistants such as Claude Code, Codex and GitHub Copilot use EZOFIS for you, with your permissions.')}</p>
        {!live ? <div className="empty">{t('Sign in to set up MCP for your organization.')}</div> : null}
        {err ? <div className="notice bad" role="alert"><Icon name="warn" size={18} /><span className="grow">{err}</span><button type="button" className="text-btn" onClick={load}>{t('Try again')}</button></div> : null}
        {live && !status && !err ? <div className="skel" style={{ height: 90 }} /> : null}
        {status ? (
          <div className="card mcp-status">
            <div className="row-between" style={{ gap: 8 }}>
              <span className="mcp-h"><Icon name="grid" size={20} />{t('MCP')}</span>
              <Pill tone={on ? 'ok' : 'neu'} solid>{on ? t('On for your organization') : t('Off for your organization')}</Pill>
            </div>
            {!status.platformEnabled ? <p className="muted">{t('MCP is not available on this EZOFIS environment yet.')}</p>
              : !on ? <p className="muted">{settings ? t('Switch it on below to let people connect their assistants.') : t('Ask an admin to switch MCP on for your organization.')}</p>
              : !status.canUse ? <p className="muted">{t('Your role may not use MCP. Ask an admin to allow it.')}</p>
              : status.ready ? <p className="muted">{t('Ready. Your assistant can connect to this address:')}</p>
              : <p className="muted">{t('Not ready yet. Create a key below, or check again in a moment.')}</p>}
            {on && status.canUse ? <CopyBox text={url} label={t('Copy the server address')} onCopied={copied} /> : null}
          </div>
        ) : null}

        {settings ? <OrgSettings saved={settings} onSaved={onSaved} /> : null}

        {status && on && status.canUse ? (
          <>
            <div className="sec-label">{t('Connect your coding assistant')}</div>
            <div className="card mcp-step">
              <div className="mcp-seg" role="radiogroup" aria-label={t('Pick your assistant')}>
                {CLIENTS.map((c) => <button key={c.id} type="button" role="radio" aria-checked={client === c.id} onClick={() => setClient(c.id)}>{c.name}</button>)}
              </div>
              <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                {status.signIn && client !== 'codex'
                  ? (client === 'claude' ? t('On your computer, run this in a terminal. Then in Claude Code run /mcp, choose ezofis and Authenticate: sign in to EZOFIS in the browser. No key needed.') : t('Add this to .vscode/mcp.json. VS Code asks you to sign in to EZOFIS in the browser. No key needed.'))
                  : t('On your computer, put a key from below in the {env} environment variable, then add this:', { env: MCP_KEY_ENV })}
              </p>
              <CopyBox text={setupSnippet(client, url, status.signIn && client !== 'codex')} label={t('Copy the setup')} onCopied={copied} />
              <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t('To check it works, ask your assistant: “Call ezofis_session and tell me who I am.”')}</p>
            </div>
            <MyKeys status={status} />
          </>
        ) : null}
      </div>
    </div>
  );
}
