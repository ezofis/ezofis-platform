/**
 * EZOFIS Developers: the public API endpoints, read from /api/playground/endpoints (OpenAPI, only [PublicApi]
 * endpoints). Shared by the Console and the API reference.
 */
(function () {
    const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
    const LOOKUP = 'x-ezofis-lookup';

    /** Friendlier names for the API's tags, like the app's menus. */
    const GROUPS = {
        requests: { label: 'Workflows', hint: 'Requests, My Inbox and history' },
        workflow_design: { label: 'Workflow builder', hint: 'Create, change and publish workflows' },
        documents: { label: 'Folders', hint: 'Repositories, files and documents' },
        forms: { label: 'Forms', hint: 'Forms, fields and entries' },
        connectors: { label: 'Integrations', hint: 'Connectors and connections' },
        reports: { label: 'Reports', hint: 'Reports and dashboards' },
        sign: { label: 'E-sign', hint: 'Signature requests' },
        portals: { label: 'Portals', hint: 'Public portals' },
        agents: { label: 'AI agents', hint: 'Agents and their runs' }
    };

    /** Shown first in their group, in this order. */
    const FIRST = [
        'GET /api/workflows', 'GET /api/workflows/{id}', 'POST /api/workflows/{id}/start', 'POST /api/workflows/{id}/start/json',
        'GET /api/workflows/inbox', 'POST /api/workflows/instances/{instanceid}/move-next',
        'GET /api/repositories', 'GET /api/repositories/{id}', 'GET /api/repositories/{id}/items',
        'POST /api/repositories/{id}/items/query', 'POST /api/repositories/{id}/items/upload', 'GET /api/repositories/{id}/items/{itemid}/file',
        'GET /api/form/all', 'GET /api/form/{id}', 'POST /api/form/{id}/entry/all', 'POST /api/form/{id}/entry/{entryid}',
        'GET /api/connector/all', 'GET /api/connector/{id}',
        'POST /api/workflows', 'PUT /api/workflows/{id}', 'POST /api/workflows/{id}/publish',
        'GET /api/report-builder', 'GET /api/report-builder/{id}', 'POST /api/report-builder/{id}/run',
        'GET /api/sign-requests/pending-for-me', 'GET /api/portals', 'GET /api/portals/{id}',
        'GET /api/agent-builder/agents/overview', 'GET /api/agent-builder/agents/{slug}'
    ];

    /** The older [PublicApi] endpoints have no catalogue group: their controller decides. */
    const TAG_GROUP = { Workflows: 'requests', Repositories: 'documents', UploadAndIndex: 'documents' };

    function create(spec) {
        function resolve(schema) {
            let s = schema;
            for (let i = 0; i < 10 && s && s.$ref; i++) {
                const name = s.$ref.split('/').pop();
                s = (spec.components && spec.components.schemas && spec.components.schemas[name]) || {};
            }
            return s || {};
        }

        /** A small example value for a schema, so a JSON body starts filled in. */
        function example(schema, depth) {
            const s = resolve(schema);
            if (s.example !== undefined) return s.example;
            if ((depth || 0) > 4) return null;
            if (s.enum && s.enum.length) return s.enum[0];
            if (s.type === 'object' || s.properties) {
                const o = {};
                Object.keys(s.properties || {}).forEach((k) => { o[k] = example(s.properties[k], (depth || 0) + 1); });
                return o;
            }
            if (s.type === 'array') return [example(s.items || {}, (depth || 0) + 1)];
            if (s.type === 'integer' || s.type === 'number') return 0;
            if (s.type === 'boolean') return false;
            if (s.format === 'uuid') return '00000000-0000-0000-0000-000000000000';
            if (s.format === 'date-time') return new Date().toISOString();
            return s.type === 'string' ? '' : null;
        }

        function typeOf(schema) {
            const s = resolve(schema || {});
            if (s.type === 'array') return 'array of ' + (resolve(s.items || {}).type || 'object');
            return (s.type || (s.properties ? 'object' : '')) + (s.format && s.format !== 'binary' ? ' (' + s.format + ')' : s.format === 'binary' ? ' (file)' : '');
        }

        const endpoints = [];
        Object.keys(spec.paths || {}).forEach((path) => {
            const item = spec.paths[path];
            METHODS.forEach((m) => {
                if (!item[m]) return;
                const op = item[m];
                const content = (op.requestBody && op.requestBody.content) || {};
                const json = content['application/json'] || content['text/json'] || content['application/*+json'] || null;
                const form = json ? null : (content['multipart/form-data'] || content['application/x-www-form-urlencoded'] || null);
                const formSchema = form ? resolve(form.schema || {}) : null;
                endpoints.push({
                    id: m.toUpperCase() + ' ' + path,
                    method: m.toUpperCase(),
                    path: path,
                    tag: op['x-ezofis-group'] || TAG_GROUP[op.tags && op.tags[0]] || (op.tags && op.tags[0]) || 'Other',
                    summary: op.summary || path.replace(/^\/api\//i, ''),
                    hasSummary: !!op.summary,
                    description: (op.description || '').replace(/\*\*/g, '').replace(/`/g, ''),
                    op: op,
                    params: (item.parameters || []).concat(op.parameters || []).filter((p) => p.in === 'path' || p.in === 'query'),
                    json: json,
                    form: form ? Object.keys(formSchema.properties || {}).map((name) => {
                        const s = resolve(formSchema.properties[name]);
                        const isFile = s.format === 'binary' || (s.type === 'array' && resolve(s.items || {}).format === 'binary');
                        return { name: name, required: (formSchema.required || []).includes(name), file: isFile, type: typeOf(s), description: s.description || '' };
                    }) : null,
                    responses: op.responses || {}
                });
            });
        });
        // The everyday calls first (the first public API), then by path.
        const firstRank = (e) => { const i = FIRST.indexOf(e.method + ' ' + e.path.toLowerCase()); return i < 0 ? FIRST.length : i; };
        endpoints.sort((a, b) => a.tag.localeCompare(b.tag) || firstRank(a) - firstRank(b) || a.path.localeCompare(b.path)
            || METHODS.indexOf(a.method.toLowerCase()) - METHODS.indexOf(b.method.toLowerCase()));

        function groups(filter) {
            const words = String(filter || '').toLowerCase().split(/\s+/).filter(Boolean);
            const out = {};
            endpoints.forEach((e) => {
                const text = (e.method + ' ' + e.path + ' ' + e.tag + ' ' + e.summary + ' ' + groupOf(e.tag).label).toLowerCase();
                if (!words.every((w) => text.includes(w))) return;
                (out[e.tag] = out[e.tag] || []).push(e);
            });
            return Object.keys(out).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
                .map((tag) => Object.assign({ tag: tag, items: out[tag] }, groupOf(tag)));
        }

        function find(id) {
            const wanted = String(id || '').toLowerCase();
            return endpoints.find((e) => e.id.toLowerCase() === wanted) || null;
        }

        /** The first endpoint whose method matches and whose path contains all the given words. */
        function findLike(method, words) {
            return endpoints.find((e) => e.method === method && words.every((w) => e.path.toLowerCase().includes(w))) || null;
        }

        /** An example JSON body for the endpoint, as text. */
        function bodyExample(e) {
            if (!e.json) return '';
            return JSON.stringify(e.json.example || example(e.json.schema || {}, 0), null, 2);
        }

        /** The success response's example (or one made from its schema), as text, with its status. */
        function responseExample(e) {
            const codes = Object.keys(e.responses).sort();
            const code = codes.find((c) => /^2/.test(c)) || codes[0];
            if (!code) return null;
            const r = e.responses[code] || {};
            const c = (r.content && (r.content['application/json'] || r.content['text/json'] || r.content['text/plain'])) || null;
            const value = c ? (c.example !== undefined ? c.example : (c.schema ? example(c.schema, 0) : null)) : null;
            return { code: code, description: r.description || '', text: value == null ? '' : JSON.stringify(value, null, 2) };
        }

        return {
            spec: spec,
            endpoints: endpoints,
            groups: groups,
            find: find,
            findLike: findLike,
            resolve: resolve,
            example: example,
            typeOf: typeOf,
            lookupOf: (p) => p[LOOKUP] || (p.schema && p.schema[LOOKUP]) || null,
            bodyExample: bodyExample,
            responseExample: responseExample
        };
    }

    /** Groups in the order of the app's menus; other tags after them. */
    function rank(tag) {
        const i = Object.keys(GROUPS).indexOf(tag);
        return i < 0 ? 99 : i;
    }

    function groupOf(tag) {
        return GROUPS[tag] || { label: tag, hint: '' };
    }

    /**
     * Loads the endpoints with the EZOFIS sign-in, or else with the API key kept in this tab.
     * Returns { api } or { error, needsSignIn }.
     */
    async function load() {
        const signedIn = PlaygroundSession.current().state === 'signed-in';
        if (!signedIn && !PlaygroundCommon.savedKey()) return { needsSignIn: true, error: 'Sign in to EZOFIS, or enter an API key, to see the endpoints.' };
        const res = signedIn
            ? await PlaygroundSession.apiFetch('/api/playground/endpoints')
            : await PlaygroundCommon.apiFetch('/api/playground/endpoints');
        if (!res.ok) {
            return {
                needsSignIn: res.status === 401,
                error: (res.data && (res.data.error || res.data.message)) || ('The endpoints could not be loaded (' + res.status + ').')
            };
        }
        return { api: create(res.data || {}) };
    }

    window.DevEndpoints = { load: load, groupOf: groupOf };
})();
