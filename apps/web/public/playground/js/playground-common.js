/**
 * Shared helpers for the API Playground pages.
 * Every call goes to the real API (/api/...) with the X-API-Key header; the API swaps the key
 * for its owner's sign-in itself, so no token is ever kept in the browser.
 */
(function () {
    const STORAGE = {
        apiKey: 'v6PgApiKey',
        tenantId: 'v6PgTenantId',
        email: 'v6PgLastEmail'
    };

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

    function saveSession(data) {
        if (data.apiKey) localStorage.setItem(STORAGE.apiKey, data.apiKey);
        if (data.tenantId) localStorage.setItem(STORAGE.tenantId, data.tenantId);
        if (data.email) localStorage.setItem(STORAGE.email, data.email);
        if (data.userName) localStorage.setItem(STORAGE.email, data.userName);
    }

    function restoreFields(ids) {
        ids = ids || {};
        const apiKeyEl = document.getElementById(ids.apiKey || 'apiKey');
        const tenantEl = document.getElementById(ids.tenantId || 'tenantId');
        if (apiKeyEl && !apiKeyEl.value) apiKeyEl.value = localStorage.getItem(STORAGE.apiKey) || '';
        if (tenantEl && !tenantEl.value) tenantEl.value = localStorage.getItem(STORAGE.tenantId) || '';
    }

    function currentApiKey(options) {
        return ((options && options.apiKey) || (document.getElementById('apiKey') || {}).value || localStorage.getItem(STORAGE.apiKey) || '').trim();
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

    function getSession() {
        return {
            apiKey: localStorage.getItem(STORAGE.apiKey) || '',
            tenantId: localStorage.getItem(STORAGE.tenantId) || '',
            email: localStorage.getItem(STORAGE.email) || ''
        };
    }

    /** Sign out: forget the saved key, organization and email in this browser. The key itself stays valid until it is revoked or expires. */
    function clearSession() {
        Object.keys(STORAGE).forEach(function (k) { localStorage.removeItem(STORAGE[k]); });
        localStorage.removeItem('v6PgTenantName');
    }

    window.PlaygroundCommon = {
        STORAGE: STORAGE,
        showToast: showToast,
        prettyJson: prettyJson,
        saveSession: saveSession,
        restoreFields: restoreFields,
        getSession: getSession,
        clearSession: clearSession,
        apiFetch: apiFetch,
        asList: asList,
        findIdByName: findIdByName
    };
})();
