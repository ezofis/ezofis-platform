/**
 * EZOFIS Developers: setup for AI tools that connect to the EZOFIS MCP server.
 * Keep the address and the key variable in step with apps/web/src/pages/settings/components/mcp/mcpModel.ts.
 * No snippet ever contains a key: with a key, each one reads it from EZOFIS_MCP_KEY.
 */
(function () {
    const SERVER_URL = 'https://mcp.ezofis.com/mcp';
    /** The pilot server of dev.ezofis.com (docs/development/MCP.md). */
    const NONPROD_URL = 'https://mcp-nonprod.ezofis.com/mcp';
    const KEY_ENV = 'EZOFIS_MCP_KEY';
    const SERVER_CACHE_KEY = 'pgMcpServer';

    const TOOLS = [
        { id: 'claude-code', name: 'Claude Code', kind: 'Terminal agent', mark: 'CC', oauth: true, where: 'Run this in your project folder, then type /mcp.' },
        { id: 'claude-desktop', name: 'Claude Desktop', kind: 'Desktop and claude.ai', mark: 'CD', oauth: true, keyless: true,
            where: 'In Claude, open Settings › Connectors › Add custom connector, and paste this address.',
            oauthHow: 'After you add the connector, click Connect and sign in with your EZOFIS account.' },
        { id: 'cursor', name: 'Cursor', kind: 'Code editor', mark: 'Cu', oauth: true, where: 'Add this to .cursor/mcp.json in your project (or ~/.cursor/mcp.json for every project).' },
        { id: 'vscode', name: 'VS Code Copilot', kind: 'Code editor', mark: 'VS', oauth: true, where: 'Add this to .vscode/mcp.json in your project.' },
        { id: 'windsurf', name: 'Windsurf', kind: 'Code editor', mark: 'Ws', oauth: true, where: 'Add this to ~/.codeium/windsurf/mcp_config.json.' },
        { id: 'opencode', name: 'OpenCode', kind: 'Terminal agent', mark: 'OC', oauth: true, where: 'Add this to opencode.json in your project.' },
        { id: 'codex', name: 'Codex', kind: 'Terminal agent', mark: 'Cx', oauth: false, where: 'Add this to ~/.codex/config.toml.' }
    ];

    /** True on a developer's own machine, where no MCP server runs: setup points at dev, keys come from dev. */
    const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(window.location.hostname) || /\.(localhost|test)$/i.test(window.location.hostname);

    /**
     * The MCP server and sign-in for this site, from /api/playground/info (the API's Mcp:OAuth:Resource) or the OAuth
     * metadata; else by host name: production (cloud.ezofis.com) uses mcp.ezofis.com, everything else the nonprod server.
     * Resolves to { url, signIn, local }.
     */
    async function server() {
        let info = null;
        try {
            const res = await fetch('/api/playground/info');
            info = res.ok ? await res.json() : null;
        } catch (e) {
            info = null;
        }
        const metaUrl = await signInUrl();
        const byHost = /(^|\.)cloud\.ezofis\.com$/i.test(window.location.hostname) ? SERVER_URL : NONPROD_URL;
        const url = (info && info.mcpServerUrl) || metaUrl || byHost;
        // A developer running the MCP server on this machine (services/mcp, Mcp:PublicUrl = http://localhost:8100/mcp).
        const localServer = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\//i.test(url);
        const result = {
            url: url,
            // Locally without an MCP server the setup points at dev, where sign-in works; a local server takes keys only
            // unless the local API has OAuth on.
            signIn: localServer ? !!(info && info.mcpSignIn) : (!!((info && info.mcpSignIn) || metaUrl) || isLocal),
            local: isLocal,
            localServer: localServer
        };
        try { sessionStorage.setItem(SERVER_CACHE_KEY, JSON.stringify(result)); } catch (e) { /* storage blocked */ }
        return result;
    }

    /** The last server() answer in this tab, to draw the setup at once on the next page (or null). */
    function cachedServer() {
        try {
            return JSON.parse(sessionStorage.getItem(SERVER_CACHE_KEY) || 'null');
        } catch (e) {
            return null;
        }
    }

    function tool(id) {
        return TOOLS.find((t) => t.id === id) || TOOLS[0];
    }

    /** The setup for one tool. withKey: send the MCP key (from EZOFIS_MCP_KEY); otherwise the tool signs in in the browser. */
    function snippet(id, url, withKey) {
        const u = url || SERVER_URL;
        const json = (value) => JSON.stringify(value, null, 2);
        switch (id) {
            case 'claude-code':
                return 'claude mcp add --transport http ezofis ' + u
                    + (withKey ? ' \\\n  --header "Authorization: Bearer ${' + KEY_ENV + '}"' : '\n\n# then type /mcp and sign in to EZOFIS');
            case 'claude-desktop':
                return u;
            case 'cursor':
                return json({ mcpServers: { ezofis: Object.assign({ url: u }, withKey ? { headers: { Authorization: 'Bearer ${env:' + KEY_ENV + '}' } } : {}) } });
            case 'vscode':
                return json({ servers: { ezofis: Object.assign({ type: 'http', url: u }, withKey ? { headers: { Authorization: 'Bearer ${env:' + KEY_ENV + '}' } } : {}) } });
            case 'windsurf':
                return json({ mcpServers: { ezofis: Object.assign({ serverUrl: u }, withKey ? { headers: { Authorization: 'Bearer ${env:' + KEY_ENV + '}' } } : {}) } });
            case 'opencode':
                return json({ $schema: 'https://opencode.ai/config.json', mcp: { ezofis: Object.assign({ type: 'remote', url: u }, withKey ? { headers: { Authorization: 'Bearer {env:' + KEY_ENV + '}' } } : {}) } });
            case 'codex':
                return ['# ~/.codex/config.toml', '[mcp_servers.ezofis]', 'url = "' + u + '"', 'bearer_token_env_var = "' + KEY_ENV + '"'].join('\n');
            default:
                return u;
        }
    }

    /** How to put the key in the environment variable (macOS/Linux and Windows), without the key itself. */
    function envSnippet() {
        return '# macOS / Linux\nexport ' + KEY_ENV + '="paste-your-key-here"\n\n# Windows (PowerShell)\n$env:' + KEY_ENV + ' = "paste-your-key-here"';
    }

    /**
     * The MCP server address when browser sign-in (OAuth) is on for this site, else null.
     * It comes from the OAuth metadata, which answers 404 while OAuth is off (like useMcpSignInUrl.ts).
     */
    async function signInUrl() {
        try {
            const res = await fetch('/.well-known/oauth-authorization-server');
            if (!res.ok) return null;
            const meta = await res.json();
            const list = meta && meta.protected_resources;
            const url = Array.isArray(list) ? list[0] : null;
            return typeof url === 'string' && url ? url : null;
        } catch (e) {
            return null;
        }
    }

    window.DevMcp = { server: server, cachedServer: cachedServer, isLocal: isLocal, SERVER_URL: SERVER_URL, KEY_ENV: KEY_ENV, TOOLS: TOOLS, tool: tool, snippet: snippet, envSnippet: envSnippet, signInUrl: signInUrl };
})();
