/**
 * EZOFIS Developers: the header and left menu shared by every playground page, plus small helpers.
 * A page has <header id="dvHeader"></header> and <nav id="dvNav"></nav> and calls DevShell.mount('keys').
 * Needs playground-session.js (the EZOFIS sign-in) before it.
 */
(function () {
    const PAGES = [
        { id: 'start', href: 'index.html', label: 'Get started' },
        { group: 'AI & agents' },
        { id: 'connect', href: 'connect.html', label: 'Connect an AI tool' },
        { group: 'Build' },
        { id: 'console', href: 'console.html', label: 'Console' },
        { id: 'reference', href: 'api-reference.html', label: 'API reference' },
        { group: 'Operate' },
        { id: 'keys', href: 'keys.html', label: 'Keys & access' },
        { id: 'logs', href: 'logs.html', label: 'Logs & usage' }
    ];
    const PROGRESS_KEY = 'pgStartProgress';

    const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ESC[c]);
    }
    function $(id) { return document.getElementById(id); }

    const origin = window.location.origin;
    const llmsUrl = origin + '/api/playground/llms.txt';
    const openApiUrl = origin + '/api/playground/openapi.json';

    /** The prompt that sends an AI assistant to the docs (never with a key in it). */
    function aiPrompt(task) {
        return 'Read ' + llmsUrl + ' (the EZOFIS API guide) and help me build an integration. '
            + 'Read my API key from the EZOFIS_API_KEY environment variable; never ask me to paste it. My task: ' + (task || '');
    }

    /** A rules file for AI coding assistants (AGENTS.md, CLAUDE.md, .cursor/rules). No key in it. */
    function rulesFile() {
        return [
            '# EZOFIS API rules (AGENTS.md / CLAUDE.md / .cursor/rules/ezofis.md)',
            '',
            '- Docs: ' + llmsUrl,
            '- Full spec: ' + openApiUrl,
            '- Base URL: ' + origin,
            '- Auth: send `X-API-Key` read from the `EZOFIS_API_KEY` environment variable. Never write a key into code, files or chat.',
            '- Only the endpoints in the spec work with a key. A read-only key can only GET.',
            '- On 429, wait for `Retry-After` seconds and try again.',
            ''
        ].join('\n');
    }

    function initials(name) {
        const parts = String(name || '').replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
        return ((parts[0] || '?').charAt(0) + (parts.length > 1 ? parts[parts.length - 1].charAt(0) : '')).toUpperCase();
    }

    function header() {
        const me = window.PlaygroundSession ? PlaygroundSession.current() : { state: 'signed-out' };
        const signedIn = me.state === 'signed-in';
        const rules = 'data:text/markdown;charset=utf-8,' + encodeURIComponent(rulesFile());
        return ''
            + '<a class="dv-brand" href="index.html"><img src="ezofis-full.png?v=20261209" alt="EZOFIS"><span>Developers</span></a>'
            + '<div class="dv-tools">'
            + '<div class="dv-menu-wrap">'
            + '<button type="button" class="btn ghost" id="dvDocsBtn" aria-haspopup="menu" aria-expanded="false" style="border-color:#d4d4d8">Docs for AI '
            + '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>'
            + '<div class="dv-menu" id="dvDocsMenu" role="menu" hidden>'
            + '<div class="dv-menu-note">Give your AI tool our docs. No keys or company data inside.</div>'
            + '<a role="menuitem" class="dv-menu-item" target="_blank" rel="noopener" href="https://claude.ai/new?q=' + encodeURIComponent(aiPrompt()) + '"><span class="dv-menu-ico">C</span><span>Open in Claude<small>Starts a chat that reads the docs</small></span></a>'
            + '<a role="menuitem" class="dv-menu-item" target="_blank" rel="noopener" href="https://chatgpt.com/?q=' + encodeURIComponent(aiPrompt()) + '"><span class="dv-menu-ico">G</span><span>Open in ChatGPT<small>Starts a chat that reads the docs</small></span></a>'
            + '<div class="dv-menu-sep"></div>'
            + '<a role="menuitem" class="dv-menu-item" target="_blank" rel="noopener" href="' + esc(llmsUrl) + '"><span class="dv-menu-ico">txt</span><span>llms.txt<small>All API docs in one plain-text file</small></span></a>'
            + '<a role="menuitem" class="dv-menu-item" download="AGENTS.md" href="' + esc(rules) + '"><span class="dv-menu-ico">md</span><span>Rules file for your project<small>AGENTS.md, CLAUDE.md or Cursor rules</small></span></a>'
            + '<a role="menuitem" class="dv-menu-item" target="_blank" rel="noopener" href="' + esc(openApiUrl) + '"><span class="dv-menu-ico">{ }</span><span>openapi.json<small>The public API spec</small></span></a>'
            + '<div class="dv-menu-sep"></div>'
            + '<button type="button" role="menuitem" class="dv-menu-item" id="dvCopyDocs"><span class="dv-menu-ico">⧉</span><span>Copy the llms.txt link</span></button>'
            + '</div></div>'
            + (signedIn ? '<div class="dv-menu-wrap" id="dvOrgWrap" hidden></div>' : '')
            + (signedIn
                ? '<div class="dv-menu-wrap">'
                + '<button type="button" class="dv-avatar" id="dvUserBtn" aria-haspopup="menu" aria-expanded="false" aria-label="Signed in as ' + esc(me.name || me.email) + '">' + esc(initials(me.name || me.email)) + '</button>'
                + '<div class="dv-menu" id="dvUserMenu" role="menu" hidden style="width:280px">'
                + '<div class="dv-menu-note"><b style="color:#000;font-size:14px">' + esc(me.name || me.email) + '</b><br>' + esc(me.email) + '</div>'
                + '<div class="dv-menu-sep"></div>'
                + '<a role="menuitem" class="dv-menu-item" href="/">Back to EZOFIS</a>'
                + '</div></div>'
                : '<a class="btn" href="' + esc(PlaygroundSession.signInUrl()) + '">Sign in</a>')
            + '</div>';
    }

    function nav(current) {
        let progress = '';
        try { progress = sessionStorage.getItem(PROGRESS_KEY) || ''; } catch (e) { /* storage blocked */ }
        return PAGES.map((p) => {
            if (p.group) return '<div class="lbl">' + esc(p.group) + '</div>';
            const count = p.id === 'start' && progress ? '<span class="nv-count">' + esc(progress) + '</span>' : '';
            return '<a class="nv" href="' + p.href + '"' + (p.id === current ? ' aria-current="page"' : '') + '>' + esc(p.label) + count + '</a>';
        }).join('') + '<div class="dv-nav-foot">API v1 · <a href="' + esc(openApiUrl) + '" target="_blank" rel="noopener">openapi.json</a></div>';
    }

    // ---- organization and Sandbox / Live ----

    // Each page is a full page load, so without this every page change waited for these calls again and drew the
    // page first without them (the org chip popped in, Connect showed its steps before "MCP is not switched on").
    // The last answer is kept for this tab and organization (a Sandbox/Live switch clears sessionStorage) and shown
    // at once; the fresh answer replaces it when it comes.
    function cacheKey(path) {
        return 'pgCache:' + (PlaygroundSession.current().tenantId || '') + ':' + path;
    }
    function readCache(path) {
        try {
            const raw = sessionStorage.getItem(cacheKey(path));
            return raw ? JSON.parse(raw) : null;
        } catch (e) {
            return null;
        }
    }
    function writeCache(path, data) {
        try {
            if (data == null) sessionStorage.removeItem(cacheKey(path));
            else sessionStorage.setItem(cacheKey(path), JSON.stringify(data));
        } catch (e) { /* storage blocked: no cache */ }
    }

    /**
     * A GET as the signed-in user: { cached, fresh }. cached is the last answer in this tab (or null), to draw the
     * page with right away; fresh resolves to the new answer, or null when signed out or the call failed.
     */
    function cachedGet(path) {
        if (!window.PlaygroundSession || PlaygroundSession.current().state !== 'signed-in') {
            return { cached: null, fresh: Promise.resolve(null) };
        }
        const cached = readCache(path);
        const fresh = PlaygroundSession.apiFetch(path).then((r) => {
            writeCache(path, r.ok ? r.data : null);
            return r.ok ? r.data : null;
        }).catch(() => null);
        return { cached: cached, fresh: fresh };
    }

    const envCall = cachedGet('/api/sandbox/status');
    const envReady = envCall.fresh;

    function envBadge(env) {
        return env === 'sandbox' ? '<span class="pill teal">Sandbox</span>' : '<span class="pill dark">Live</span>';
    }

    /** The organization chip (as in the design): name, Sandbox or Live, and a menu to switch between them. */
    let orgShown = '';
    function renderOrg(s) {
        const wrap = $('dvOrgWrap');
        if (!wrap || !s) return;
        // The fresh status usually matches the cached one: don't redraw (and close an open menu) for nothing.
        const sig = JSON.stringify(s);
        if (sig === orgShown) return;
        orgShown = sig;
        const env = s.environment === 'sandbox' ? 'sandbox' : 'live';
        // 'paid', 'trial' (7-day trial still open: Live works) or 'needs-plan' (trial over: Upgrade).
        const live = PlaygroundBase.liveKeys(s);
        const days = s.trialDaysLeft;
        const trialText = 'Real data. Live keys work during your trial' + (days ? ' (' + days + (days === 1 ? ' day' : ' days') + ' left).' : '.');
        const canSwitch = !!(s.canSwitch && s.pairedTenantId);
        const row = (target, label, text, enabled) => '<button type="button" role="menuitemradio" class="dv-menu-item" data-env="' + target + '"'
            + ' aria-checked="' + (env === target) + '"' + (enabled ? '' : ' disabled style="opacity:.55;cursor:not-allowed"') + '>'
            + envBadge(target) + '<span style="flex:1;font-size:13px;color:#3f3f46">' + esc(text) + '</span><span>' + (env === target ? '✓' : '') + '</span></button>';
        const liveOpenText = live === 'paid' ? 'Real data. Live keys work.' : live === 'trial' ? trialText : 'Real data. Keys need a paid plan.';
        const liveText = env === 'live' || canSwitch ? liveOpenText : 'No App yet.';
        const sandboxText = env === 'sandbox' || canSwitch ? 'Sample data. Safe to test.' : 'No sandbox yet. Open one in EZOFIS.';
        wrap.innerHTML = '<button type="button" class="dv-org" id="dvOrgBtn" aria-haspopup="menu" aria-expanded="false">'
            + '<span>' + esc(s.tenantName || 'Organization') + '</span>' + envBadge(env)
            + '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>'
            + '<div class="dv-menu" id="dvOrgMenu" role="menu" hidden style="width:320px">'
            + '<div class="lbl" style="padding:6px 8px">Organisation</div>'
            + '<div class="dv-menu-item" style="background:var(--line-soft);cursor:default;justify-content:space-between"><span>' + esc(s.tenantName || '') + '</span><span>✓</span></div>'
            + '<div class="lbl" style="padding:10px 8px 6px;border-top:1px solid var(--line);margin-top:6px">Environment</div>'
            + row('sandbox', 'Sandbox', sandboxText, env === 'sandbox' || canSwitch)
            + row('live', 'Live', liveText, env === 'live' || canSwitch)
            + (env === 'live' && live === 'needs-plan' ? '<a class="dv-menu-item" href="/upgrade" style="color:var(--brand-text);font-weight:500">Buy a plan to use Live keys</a>' : '')
            + '<div class="dv-menu-note" id="dvEnvError" hidden style="color:var(--err)"></div>'
            + '</div>';
        wrap.hidden = false;
        wireMenu('dvOrgBtn', 'dvOrgMenu');
        wrap.querySelectorAll('[data-env]').forEach((b) => b.addEventListener('click', async () => {
            if (b.disabled || b.dataset.env === env) return;
            b.disabled = true;
            toast('Switching to ' + (b.dataset.env === 'sandbox' ? 'Sandbox' : 'Live') + '…');
            const error = await PlaygroundSession.switchEnvironment();
            if (error) {
                b.disabled = false;
                $('dvEnvError').textContent = error;
                $('dvEnvError').hidden = false;
            }
        }));
    }

    function wireMenu(buttonId, menuId) {
        const button = $(buttonId);
        const menu = $(menuId);
        if (!button || !menu) return;
        button.addEventListener('click', (event) => {
            event.stopPropagation();
            const open = menu.hidden;
            document.querySelectorAll('.dv-menu').forEach((m) => { m.hidden = true; });
            document.querySelectorAll('[aria-haspopup="menu"]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
            menu.hidden = !open;
            button.setAttribute('aria-expanded', String(open));
        });
        menu.addEventListener('click', (event) => { if (event.target.closest('a')) menu.hidden = true; });
    }

    function mount(current) {
        const h = $('dvHeader');
        const n = $('dvNav');
        if (h) {
            h.className = 'dv-header';
            h.innerHTML = header();
            wireMenu('dvDocsBtn', 'dvDocsMenu');
            wireMenu('dvUserBtn', 'dvUserMenu');
            const copy = $('dvCopyDocs');
            if (copy) copy.addEventListener('click', () => { copyText(llmsUrl, 'Link copied.'); $('dvDocsMenu').hidden = true; });
            if (envCall.cached) renderOrg(envCall.cached);
            envReady.then(renderOrg);
        }
        if (n) {
            n.className = 'dv-nav';
            n.setAttribute('aria-label', 'Main');
            n.innerHTML = nav(current);
        }
        document.addEventListener('click', (event) => {
            if (event.target.closest('.dv-menu')) return;
            document.querySelectorAll('.dv-menu').forEach((m) => { m.hidden = true; });
        });
        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') document.querySelectorAll('.dv-menu').forEach((m) => { m.hidden = true; });
        });
    }

    /** Keeps "2/4" for the Get started item in the menu (this tab only). */
    function setProgress(done, total) {
        try { sessionStorage.setItem(PROGRESS_KEY, done + '/' + total); } catch (e) { /* storage blocked */ }
        const item = document.querySelector('.dv-nav a[href="index.html"]');
        if (!item) return;
        let badge = item.querySelector('.nv-count');
        if (!badge) {
            badge = document.createElement('span');
            badge.className = 'nv-count';
            item.appendChild(badge);
        }
        badge.textContent = done + '/' + total;
    }

    let toastTimer = 0;
    function toast(message, type) {
        let el = $('dvToast');
        if (!el) {
            el = document.createElement('div');
            el.id = 'dvToast';
            el.setAttribute('role', 'status');
            document.body.appendChild(el);
        }
        el.className = 'toast' + (type === 'error' ? ' err' : '');
        el.textContent = message;
        el.hidden = false;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { el.hidden = true; }, 3500);
    }

    async function copyText(text, done) {
        try {
            await navigator.clipboard.writeText(text);
            toast(done || 'Copied.');
            return true;
        } catch (e) {
            console.warn('Playground: clipboard not available', e);
            toast('Copy did not work here. Select the text and press Ctrl+C.', 'error');
            return false;
        }
    }

    /** The "sign in" card, inside the element with this id. */
    function signedOut(containerId, state, what) {
        const el = $(containerId);
        if (!el) return;
        el.innerHTML = '<div class="card signin">'
            + '<h2>Sign in to EZOFIS to ' + esc(what) + '</h2>'
            + '<p>' + (state === 'expired'
                ? 'Your EZOFIS sign-in has expired. Sign in again.'
                : 'Use your normal EZOFIS sign-in. You come back here afterwards.') + '</p>'
            + '<a class="btn" href="' + esc(PlaygroundSession.signInUrl()) + '">Sign in to EZOFIS</a></div>';
        el.hidden = false;
    }

    function errorOf(res, fallback) {
        return (res && res.data && (res.data.message || res.data.error)) || fallback;
    }

    function day(value) {
        return value ? new Date(value).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
    }
    function time(value) {
        return value ? new Date(value).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
    }
    function dateTime(value) {
        return value ? new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
    }
    function ago(value) {
        if (!value) return '';
        const s = Math.round((Date.now() - new Date(value).getTime()) / 1000);
        if (s < 60) return 'just now';
        if (s < 3600) return Math.round(s / 60) + ' min ago';
        if (s < 86400) return Math.round(s / 3600) + ' h ago';
        if (s < 86400 * 30) return Math.round(s / 86400) + ' days ago';
        return day(value);
    }

    function isMcpScope(scope) {
        return scope === 'mcp' || scope === 'mcp-read';
    }
    /** What a key may do, in words. */
    function scopeLabel(scope) {
        return ({
            read: 'View only',
            'read-write': 'View and change',
            'mcp-read': 'AI tool: view only',
            mcp: 'AI tool: view and change'
        })[scope] || scope || '';
    }

    /** Who made a logged call: the AI tool for MCP calls, otherwise the key's name. */
    function callerOf(call, keysById) {
        if (call.client) return call.client;
        const key = keysById && keysById[call.apiKeyId];
        return (key && key.keyLabel) || call.keyHint || 'API key';
    }
    /** What a logged call did: the MCP tool, otherwise method and path. */
    function callOf(call) {
        return call.tool || (call.httpMethod + ' ' + call.endpoint);
    }

    window.DevShell = {
        mount: mount,
        /** Resolves to the organization's /api/sandbox/status (environment, tenantName, subscriptionStatus…) or null. */
        environment: () => envReady,
        cachedGet: cachedGet,
        setProgress: setProgress,
        toast: toast,
        copyText: copyText,
        signedOut: signedOut,
        errorOf: errorOf,
        esc: esc,
        day: day,
        time: time,
        dateTime: dateTime,
        ago: ago,
        isMcpScope: isMcpScope,
        scopeLabel: scopeLabel,
        callerOf: callerOf,
        callOf: callOf,
        aiPrompt: aiPrompt,
        llmsUrl: llmsUrl,
        openApiUrl: openApiUrl
    };

    /**
     * The app's tooltip, not the browser's, for any element with a title (same as TitleTooltips in the app):
     * the title is moved to data-app-title while the pointer rests on it and put back when it leaves.
     */
    (function titleTooltips() {
        const HELD = 'data-app-title';
        let current = null;
        let tip = null;
        let timer = 0;
        function release() {
            clearTimeout(timer);
            if (current) {
                const held = current.getAttribute(HELD);
                if (held !== null && !current.hasAttribute('title')) current.setAttribute('title', held);
                current.removeAttribute(HELD);
            }
            current = null;
            if (tip) { tip.remove(); tip = null; }
        }
        function show(element, text) {
            tip = document.createElement('div');
            tip.className = 'dv-tip';
            tip.setAttribute('role', 'tooltip');
            tip.textContent = text;
            document.body.appendChild(tip);
            const r = element.getBoundingClientRect();
            const t = tip.getBoundingClientRect();
            const left = Math.min(Math.max(8, r.left + r.width / 2 - t.width / 2), window.innerWidth - t.width - 8);
            const above = r.top - t.height - 8;
            tip.classList.toggle('below', above < 8);
            tip.style.left = left + 'px';
            tip.style.top = (above < 8 ? r.bottom + 8 : above) + 'px';
            tip.style.setProperty('--arrow', (r.left + r.width / 2 - left) + 'px');
        }
        document.addEventListener('pointerover', (event) => {
            if (event.pointerType === 'touch') return;
            const element = event.target instanceof Element ? event.target.closest('[title], [' + HELD + ']') : null;
            if (element === current) return;
            release();
            if (!element || element.tagName === 'IFRAME') return;
            const text = (element.getAttribute('title') || '').trim();
            if (!text) return;
            element.setAttribute(HELD, element.getAttribute('title'));
            element.removeAttribute('title');
            current = element;
            timer = setTimeout(() => { if (current === element && element.isConnected) show(element, text); }, 300);
        }, true);
        document.addEventListener('pointerout', (event) => {
            if (current && !(event.relatedTarget instanceof Node && current.contains(event.relatedTarget))) release();
        }, true);
        ['pointerdown', 'keydown'].forEach((type) => document.addEventListener(type, release, true));
        window.addEventListener('scroll', release, true);
        window.addEventListener('blur', release);
    })();
})();
