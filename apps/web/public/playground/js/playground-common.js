/**
 * Shared helpers for the API Playground pages.
 * Every call goes to the real API (/api/...) with the X-API-Key header; the API swaps the key
 * for its owner's sign-in itself, so no token is ever kept in the browser.
 * The key is kept for this tab only (sessionStorage): it is gone when the tab closes, like on other developer portals.
 */
(function () {
    const KEY_STORAGE = 'pgApiKey';
    // Older versions kept the key (and more) in localStorage for good; remove that copy.
    const LEGACY_KEYS = ['v6PgApiKey', 'v6PgTenantId', 'v6PgLastEmail', 'v6PgTenantName'];
    try {
        LEGACY_KEYS.forEach(function (k) { localStorage.removeItem(k); });
    } catch (e) {
        console.warn('Playground: browser storage is blocked', e);
    }

    /** The key saved for this tab, or ''. */
    function savedKey() {
        try {
            return sessionStorage.getItem(KEY_STORAGE) || '';
        } catch (e) {
            console.warn('Playground: browser storage is blocked', e);
            return '';
        }
    }

    /** Keeps a key for this tab only; an empty value forgets it. */
    function rememberKey(apiKey) {
        const value = String(apiKey || '').trim();
        try {
            if (value) sessionStorage.setItem(KEY_STORAGE, value);
            else sessionStorage.removeItem(KEY_STORAGE);
        } catch (e) {
            console.warn('Playground: browser storage is blocked', e);
        }
    }

    function showToast(message, type) {
        const toast = document.getElementById('toast');
        const content = document.getElementById('toastContent');
        const msg = document.getElementById('toastMessage');
        if (!toast || !content || !msg) return;
        msg.textContent = message;
        content.className = 'bg-white rounded-lg shadow-xl p-3 border-l-4 ' + (type === 'error' ? 'border-red-500' : 'border-green-500');
        toast.classList.remove('hidden');
        setTimeout(function () { toast.classList.add('hidden'); }, 3500);
    }

    function prettyJson(value) {
        try {
            if (typeof value === 'string') {
                const t = value.trim();
                if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
                    return JSON.stringify(JSON.parse(t), null, 2);
                }
            }
            return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
        } catch (_) {
            return String(value ?? '');
        }
    }

    /** Fills the page's API key box from this tab and keeps what the user types there. */
    function restoreFields(ids) {
        const el = document.getElementById((ids && ids.apiKey) || 'apiKey');
        if (!el) return;
        if (!el.value) el.value = savedKey();
        el.addEventListener('change', function () { rememberKey(el.value); });
    }

    function currentApiKey(options) {
        return ((options && options.apiKey) || (document.getElementById('apiKey') || {}).value || savedKey() || '').trim();
    }

    /**
     * Calls a real API endpoint with the X-API-Key header (and no Authorization header: the API refuses both).
     * Returns { ok, status, data, text }, or the raw Response when options.raw is true (for file downloads).
     */
    async function apiFetch(path, options) {
        options = options || {};
        const headers = Object.assign({}, options.headers || {});
        const isForm = typeof FormData !== 'undefined' && options.body instanceof FormData;
        if (options.body && !isForm && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
        const apiKey = currentApiKey(options);
        if (apiKey) headers['X-API-Key'] = apiKey;
        const response = await fetch((window.PlaygroundBase ? PlaygroundBase.apiUrl(path) : (window.location.origin + path)), {
            method: options.method || 'GET',
            headers: headers,
            body: options.body
        });
        if (options.raw) return response;
        const text = await response.text();
        let data;
        try { data = text ? JSON.parse(text) : null; } catch (_) { data = text; }
        return { ok: response.ok, status: response.status, data: data, text: text };
    }

    /** Lists come back as an array, or wrapped in items/data/value; returns the array either way. */
    function asList(data) {
        if (Array.isArray(data)) return data;
        if (data && typeof data === 'object') {
            for (const k of ['items', 'Items', 'data', 'Data', 'value', 'workflows', 'repositories']) {
                if (Array.isArray(data[k])) return data[k];
            }
        }
        return [];
    }

    /**
     * Finds an id by name (case-insensitive) in a list endpoint such as /api/workflows or /api/repositories.
     * Returns { id, name } or { error } shaped like an apiFetch result.
     */
    async function findIdByName(listPath, name, label) {
        const res = await apiFetch(listPath);
        if (!res.ok) return { error: res };
        const wanted = String(name || '').trim().toLowerCase();
        const match = asList(res.data).find(function (x) {
            return String(x.name || x.Name || '').trim().toLowerCase() === wanted;
        });
        if (!match) return { error: { ok: false, status: 404, data: { error: label + ' "' + name + '" not found.' } } };
        return { id: match.id || match.Id, name: match.name || match.Name };
    }

    window.PlaygroundCommon = {
        showToast: showToast,
        prettyJson: prettyJson,
        savedKey: savedKey,
        rememberKey: rememberKey,
        restoreFields: restoreFields,
        apiFetch: apiFetch,
        asList: asList,
        findIdByName: findIdByName
    };
})();
