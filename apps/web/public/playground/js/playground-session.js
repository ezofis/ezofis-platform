/**
 * API Playground: your normal EZOFIS sign-in.
 *
 * The playground runs on the same site as the EZOFIS app, so it reuses the app's sign-in instead of asking for a
 * password. The app keeps it in localStorage as base64 JSON: "identity" (accessToken, tenantId) and "session"
 * (email, name, tenantId); see apps/web/src/stores/authUserStore.ts and utils/local-storage.ts. Only the V6 shape
 * (an accessToken) counts; an old Classic (V5) identity is ignored, like the app does.
 * If the app changes how it stores the sign-in, change it here only.
 */
(function () {
    const EXPIRY_MARGIN_MS = 30 * 1000;

    function readStored(key) {
        let raw;
        try {
            raw = localStorage.getItem(key);
        } catch (e) {
            console.warn('Playground: browser storage is blocked', e);
            return null;
        }
        if (!raw) return null;
        try {
            return JSON.parse(decodeURIComponent(escape(atob(raw))));
        } catch (e) {
            console.warn('Playground: saved EZOFIS sign-in could not be read (' + key + ')', e);
            return null;
        }
    }

    /** The token's claims, or {} when it can't be read. */
    function claims(token) {
        try {
            const part = token.split('.')[1] || '';
            return JSON.parse(decodeURIComponent(escape(atob(part.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((part.length + 3) % 4))))) || {};
        } catch (e) {
            console.warn('Playground: sign-in token could not be read', e);
            return {};
        }
    }

    /** The token's "exp" in milliseconds, or 0 when it can't be read. */
    function tokenExpiry(token) {
        const exp = claims(token).exp;
        return typeof exp === 'number' ? exp * 1000 : 0;
    }

    /** Saves a value the way the app does (base64 of the UTF-8 text). */
    function writeStored(key, value) {
        localStorage.setItem(key, btoa(unescape(encodeURIComponent(typeof value === 'string' ? value : JSON.stringify(value)))));
    }

    /**
     * { state: 'signed-in', accessToken, tenantId, email, name } when signed in to EZOFIS,
     * { state: 'expired' } when the sign-in has run out, or { state: 'signed-out' }.
     */
    function current() {
        const identity = readStored('identity');
        if (!identity || typeof identity.accessToken !== 'string' || !identity.accessToken) {
            return { state: 'signed-out' };
        }
        const expiresAt = tokenExpiry(identity.accessToken);
        if (expiresAt && expiresAt - EXPIRY_MARGIN_MS <= Date.now()) {
            return { state: 'expired' };
        }
        // Right after a Sandbox/Live switch the app has not saved the new session yet: the token says who it is.
        const stored = readStored('session') || {};
        const session = stored.tenantId && identity.tenantId && stored.tenantId !== identity.tenantId ? {} : stored;
        const c = claims(identity.accessToken);
        const email = session.email || c.email || c['http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress'] || '';
        const name = session.name || [session.firstName, session.lastName].filter(Boolean).join(' ') || c.name || '';
        return {
            state: 'signed-in',
            accessToken: identity.accessToken,
            tenantId: identity.tenantId || session.tenantId || '',
            email: email,
            name: name || email
        };
    }

    /** The EZOFIS sign-in page, coming back to this page afterwards. */
    function signInUrl() {
        return '/sign-in?redirect=' + encodeURIComponent(window.location.pathname + window.location.search);
    }

    /**
     * Calls the API as the signed-in user. Returns { ok, status, data }. A 401 means the sign-in is no longer valid:
     * the caller should show the sign-in button again.
     */
    async function apiFetch(path, options) {
        const opts = options || {};
        const me = current();
        if (me.state !== 'signed-in') return { ok: false, status: 401, data: { error: 'Sign in to EZOFIS first.' } };

        const headers = Object.assign({ Authorization: 'Bearer ' + me.accessToken }, opts.headers || {});
        if (me.tenantId) headers['X-Tenant-Id'] = me.tenantId;
        let body = opts.body;
        if (body !== undefined && typeof body !== 'string') {
            headers['Content-Type'] = 'application/json';
            body = JSON.stringify(body);
        }

        const res = await fetch(path, { method: opts.method || 'GET', headers: headers, body: body });
        const text = await res.text();
        let data = null;
        if (text) {
            try {
                data = JSON.parse(text);
            } catch (e) {
                // Not JSON (for example an HTML error page from a proxy): show a plain message, not the page.
                data = { error: /^\s*</.test(text) ? 'Unexpected response from the server (' + res.status + ').' : text };
            }
        }
        return { ok: res.ok, status: res.status, data: data };
    }

    /**
     * Moves the sign-in to the paired organization (Sandbox <-> Live), like the app's own switch
     * (apps/web/src/features/sandbox/useSandboxStore.ts switchTo), then reloads this page there.
     * Returns an error text, or never returns (the page reloads).
     */
    async function switchEnvironment() {
        const res = await apiFetch('/api/sandbox/switch', { method: 'POST', body: {} });
        if (!res.ok || !res.data || !res.data.login) {
            return (res.data && (res.data.error || res.data.message)) || 'Could not switch.';
        }
        try {
            writeStored('identity', Object.assign({}, res.data.login, { tenantId: res.data.tenantId }));
            writeStored('tenantId', String(res.data.tenantId));
            localStorage.removeItem('session');
            // Everything this tab keeps (the API key, open pages) belongs to the organization it was in.
            sessionStorage.clear();
        } catch (e) {
            console.error('Playground: could not save the switched sign-in', e);
            return 'Could not switch: browser storage is blocked.';
        }
        window.location.reload();
        return '';
    }

    window.PlaygroundSession = { current: current, signInUrl: signInUrl, apiFetch: apiFetch, switchEnvironment: switchEnvironment };
})();
