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

    /** The token's "exp" in milliseconds, or 0 when it can't be read. */
    function tokenExpiry(token) {
        try {
            const part = token.split('.')[1] || '';
            const json = atob(part.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((part.length + 3) % 4));
            const exp = JSON.parse(json).exp;
            return typeof exp === 'number' ? exp * 1000 : 0;
        } catch (e) {
            console.warn('Playground: sign-in token could not be read', e);
            return 0;
        }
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
        const session = readStored('session') || {};
        const name = session.name || [session.firstName, session.lastName].filter(Boolean).join(' ');
        return {
            state: 'signed-in',
            accessToken: identity.accessToken,
            tenantId: session.tenantId || identity.tenantId || '',
            email: session.email || '',
            name: name || session.email || ''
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

    window.PlaygroundSession = { current: current, signInUrl: signInUrl, apiFetch: apiFetch };
})();
