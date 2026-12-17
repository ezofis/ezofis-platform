import { randomUUID } from 'node:crypto';
import type { Server as HttpServer } from 'node:http';
import express, { type NextFunction, type Request, type Response } from 'express';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  GetPromptRequestSchema,
  isInitializeRequest,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { ApiClient, type Caller, type FetchLike } from './api.js';
import { challenge, isAccessToken, METADATA_PATHS, refusedCredentialMessage, resourceMetadata, signInRequired } from './auth/oauth.js';
import type { Catalog } from './catalog.js';
import type { Config } from './config.js';
import { GUIDE, PROMPTS, serverInstructions } from './content.js';
import { ALIASES, CORE_NAMES, CORE_TOOLS, callCoreTool, toolsetRows, type Host } from './core.js';
import { cleanClientName, keyHash, keyHint } from './crypto.js';
import { errorResult, toolError, type ToolError } from './errors.js';
import { Executor, type CallContext, type ElicitAnswer, type ExecResult } from './executor.js';
import { ToolFinder } from './finder.js';
import { callFileTool, FILE_BY_NAME, FILE_TOOLS, listedFileTools } from './guided/files.js';
import { withGuidedTools } from './guided/index.js';
import { Logger } from './log.js';
import { activeToolsets, whyNotCallable, SessionCache, type EzofisSession } from './session.js';

export interface AppDeps {
  config: Config;
  catalog: Catalog;
  logger?: Logger;
  /** Replaced in tests by a fetch that reaches the fake API. */
  fetch?: FetchLike;
}

/** Resources backed by API reads (design 5.7). Routes that do not exist yet answer an error until their slice lands. */
const API_RESOURCES = [
  { uri: 'ezofis://schemas/workflow-step-types', name: 'workflow-step-types', title: 'Workflow step types', route: '/api/workflows/design/step-types' },
  { uri: 'ezofis://schemas/form-field-types', name: 'form-field-types', title: 'Form field types', route: '/api/forms/design/field-types' },
  { uri: 'ezofis://schemas/portal-page-kinds', name: 'portal-page-kinds', title: 'Portal page kinds', route: '/api/portals/page-kinds' },
];
const API_TEMPLATES = [
  { uriTemplate: 'ezofis://workflows/{id}/design', name: 'workflow-design', title: 'Workflow design', pattern: /^ezofis:\/\/workflows\/([^/]+)\/design$/, route: (id: string) => `/api/workflows/${id}/design` },
  { uriTemplate: 'ezofis://forms/{id}/design', name: 'form-design', title: 'Form design', pattern: /^ezofis:\/\/forms\/([^/]+)\/design$/, route: (id: string) => `/api/forms/${id}/design` },
  { uriTemplate: 'ezofis://agents/{slug}/definition', name: 'agent-definition', title: 'Agent definition', pattern: /^ezofis:\/\/agents\/([^/]+)\/definition$/, route: (id: string) => `/api/agent-builder/agents/${id}/definition` },
];

const ELICIT_TIMEOUT_MS = 180_000; // Below the App Service front end's 230 s request limit.

interface Connection {
  id?: string;
  server: Server;
  transport: StreamableHTTPServerTransport;
  key: string;
  keyHash: string;
  /** Set for OAuth: the connection the session belongs to, whatever its current access token. */
  connectionId: string | null;
  clientName: string;
  clientVersion: string;
  pinned: string[] | null;
  lastSeen: number;
}

function bearerKey(req: Request, oauth: boolean): string | null {
  const auth = req.header('authorization') ?? '';
  const m = /^Bearer\s+(\S+)$/i.exec(auth.trim());
  const key = m?.[1];
  return key && (key.startsWith('ezm_') || (oauth && isAccessToken(key))) ? key : null;
}

function rpcError(res: Response, status: number, code: number, message: string, data?: unknown): void {
  res.status(status).json({ jsonrpc: '2.0', error: { code, message, ...(data ? { data } : {}) }, id: null });
}

function parsePinned(value: unknown): string[] | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  return value.split(',').map((t) => t.trim()).filter(Boolean);
}

/** The listed form of a generated tool: route details stay on the server. */
function listed(tool: Tool & { _meta?: Record<string, unknown> }, catalog: Catalog): Tool {
  const m = (catalog.byName.get(tool.name) ?? FILE_BY_NAME.get(tool.name)!)._meta['ezofis/mcp'];
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: tool.inputSchema,
    ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
    annotations: tool.annotations,
    _meta: { 'ezofis/mcp': { toolset: m.toolset, safety: m.safety, confirm: m.confirm, uses_model_tokens: m.uses_model_tokens ?? false } },
  };
}

export function createApp(deps: AppDeps) {
  const { config } = deps;
  const catalog = withGuidedTools(deps.catalog);
  const logger = deps.logger ?? new Logger();
  const api = new ApiClient({ base: config.apiBase, secret: config.serverSecret, timeoutMs: config.apiTimeoutMs, fetch: deps.fetch });
  const sessions = new SessionCache(api, config.sessionCacheMs);
  const executor = new Executor({ api, catalog, secret: config.serverSecret, confirmTtlMs: config.confirmTtlMs });
  // The finder also knows the guided file tools (they are in no generated toolset).
  const finder = new ToolFinder([...catalog.tools, ...FILE_TOOLS]);
  const connections = new Map<string, Connection>();
  const inFlight = new Map<string, number>();

  function sessionError(e: ToolError): { status: number; message: string } {
    return { status: e.status === 401 || e.status === 403 || e.status === 429 ? e.status : 503, message: `${e.message} (${e.error})` };
  }

  function buildServer(conn: Omit<Connection, 'server' | 'transport'>, session: EzofisSession): Server {
    const server = new Server(
      { name: 'ezofis', title: 'EZOFIS', version: config.version },
      {
        capabilities: { tools: { listChanged: true }, resources: {}, prompts: {}, logging: {} },
        instructions: serverInstructions(session.person.name || session.person.email || 'the key owner', session.organization.name || 'the organization'),
      },
    );
    const state = { pinned: conn.pinned };

    const host: Host = {
      catalog,
      finder,
      executor,
      api,
      sessions,
      publicBase: config.publicBase,
      secret: config.serverSecret,
      confirmTtlMs: config.confirmTtlMs,
      pollIntervalMs: config.pollIntervalMs,
      get pinned() {
        return state.pinned;
      },
      setPinned(toolsets) {
        state.pinned = toolsets;
      },
      notifyListChanged: () => server.sendToolListChanged().catch(() => undefined),
    };

    const caller = (): Caller => ({ key: conn.key, clientName: conn.clientName, correlationId: randomUUID() });

    server.setRequestHandler(ListToolsRequestSchema, async () => {
      const got = await sessions.get(caller());
      if ('error' in got) return { tools: CORE_TOOLS };
      const active = activeToolsets(catalog, got.session, state.pinned);
      const generated = catalog.tools.filter((t) => active.includes(catalog.meta(t).toolset) && !whyNotCallable(catalog, got.session, t));
      const files = listedFileTools(active, got.session);
      return { tools: [...CORE_TOOLS, ...generated.map((t) => listed(t, catalog)), ...files.map((t) => listed(t, catalog))] };
    });

    server.setRequestHandler(CallToolRequestSchema, async (request, extra): Promise<CallToolResult> => {
      const started = Date.now();
      const c = caller();
      let name = request.params.name;
      let args = (request.params.arguments ?? {}) as Record<string, unknown>;
      let via: string | undefined;
      if (name === 'ezofis_call_tool') {
        via = name;
        name = String(args['name'] ?? '');
        args = (args['arguments'] && typeof args['arguments'] === 'object' ? args['arguments'] : {}) as Record<string, unknown>;
      }
      if (ALIASES[name]) {
        // #616 evaluation_wait {slug, evaluation_id} → job_wait {kind: evaluation}.
        args = { kind: 'evaluation', id: args['evaluation_id'] ?? args['id'], params: { slug: args['slug'] }, max_seconds: args['max_seconds'] };
        name = ALIASES[name]!;
      }

      const finish = (r: ExecResult, toolset?: string): CallToolResult => {
        logger.info('tool_call', {
          correlation_id: c.correlationId,
          session_id: extra.sessionId,
          key_hint: keyHint(conn.key),
          client: conn.clientName,
          client_version: conn.clientVersion,
          tool: name,
          via,
          toolset,
          duration_ms: Date.now() - started,
          outcome: r.outcome,
          http_status: r.httpStatus,
        });
        return r.result;
      };

      // Fixed for the whole call: an OAuth session may get a new access token meanwhile.
      const slot = conn.connectionId ?? conn.keyHash;
      const limit = inFlight.get(slot) ?? 0;
      if (limit >= config.maxParallelPerKey) {
        const e = toolError(429, 'too_many_parallel_calls', `At most ${config.maxParallelPerKey} calls at the same time per key.`);
        return finish({ result: errorResult(e), outcome: 'error:too_many_parallel_calls', httpStatus: 429 });
      }
      inFlight.set(slot, limit + 1);
      try {
        const got = await sessions.get(c, name);
        if ('error' in got) return finish({ result: errorResult(got.error), outcome: `error:${got.error.error}`, httpStatus: got.error.status });

        const progressToken = extra._meta?.progressToken;
        const ctx: CallContext = {
          caller: c,
          session: got.session,
          signal: extra.signal,
          listChanged: () => server.notification({ method: 'notifications/tools/list_changed' }, { relatedRequestId: extra.requestId }).catch(() => undefined),
          progress:
            progressToken !== undefined
              ? (progress, total, message) =>
                  extra.sendNotification({ method: 'notifications/progress', params: { progressToken, progress, total, message } })
              : undefined,
          elicit: server.getClientCapabilities()?.elicitation
            ? async (message: string): Promise<ElicitAnswer> => {
                try {
                  const r = await server.elicitInput(
                    {
                      message,
                      requestedSchema: {
                        type: 'object',
                        properties: { confirm: { type: 'boolean', title: 'Go ahead', description: 'Tick to go ahead. Leave it to cancel.' } },
                        required: ['confirm'],
                      },
                    },
                    { timeout: ELICIT_TIMEOUT_MS, signal: extra.signal, relatedRequestId: extra.requestId },
                  );
                  if (r.action === 'accept') return r.content?.['confirm'] === true ? 'accept' : 'decline';
                  return r.action;
                } catch {
                  return 'unsupported';
                }
              }
            : undefined,
        };

        if (via && (name === 'ezofis_call_tool' || !name)) {
          return finish({ result: errorResult(toolError(422, 'invalid', 'ezofis_call_tool needs the name of another tool.')), outcome: 'error:invalid', httpStatus: 422 });
        }
        if (CORE_NAMES.has(name)) return finish(await callCoreTool(host, name, args, ctx));
        const fileTool = FILE_BY_NAME.get(name);
        if (fileTool) return finish(await callFileTool(executor, fileTool, args, ctx), catalog.meta(fileTool).toolset);
        const tool = catalog.byName.get(name);
        if (!tool) {
          return finish({ result: errorResult(toolError(404, 'unknown_tool', `No tool named "${name}". Use ezofis_find_tools.`)), outcome: 'error:unknown_tool', httpStatus: 404 });
        }
        return finish(await executor.execute(tool, args, ctx), catalog.meta(tool).toolset);
      } finally {
        const n = (inFlight.get(slot) ?? 1) - 1;
        if (n <= 0) inFlight.delete(slot);
        else inFlight.set(slot, n);
      }
    });

    server.setRequestHandler(ListResourcesRequestSchema, async () => ({
      resources: [
        { uri: 'ezofis://guide', name: 'guide', title: 'Using EZOFIS through MCP', mimeType: 'text/markdown' },
        { uri: 'ezofis://toolsets', name: 'toolsets', title: 'Toolsets', mimeType: 'application/json' },
        ...API_RESOURCES.map(({ uri, name, title }) => ({ uri, name, title, mimeType: 'application/json' })),
      ],
    }));

    server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({
      resourceTemplates: [
        { uriTemplate: 'ezofis://toolsets/{name}', name: 'toolset', title: 'Tools of one toolset', mimeType: 'application/json' },
        ...API_TEMPLATES.map(({ uriTemplate, name, title }) => ({ uriTemplate, name, title })),
      ],
    }));

    server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
      const uri = request.params.uri;
      const json = (body: unknown) => ({ contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(body, null, 2) }] });
      if (uri === 'ezofis://guide') return { contents: [{ uri, mimeType: 'text/markdown', text: GUIDE }] };

      const got = await sessions.get(caller(), 'ezofis_resource');
      if ('error' in got) throw new McpError(ErrorCode.InvalidRequest, got.error.message);
      const s = got.session;
      if (uri === 'ezofis://toolsets') return json({ toolsets: toolsetRows(host, s) });
      const ts = /^ezofis:\/\/toolsets\/([a-z_]+)$/.exec(uri);
      if (ts) {
        const tools = catalog.toolsIn(ts[1]!).filter((t) => !whyNotCallable(catalog, s, t));
        return json({ toolset: ts[1], tools: tools.map((t) => ({ name: t.name, title: t.title, safety: catalog.meta(t).safety })) });
      }

      let route: string | undefined = API_RESOURCES.find((r) => r.uri === uri)?.route;
      for (const t of API_TEMPLATES) {
        const m = t.pattern.exec(uri);
        if (m) route = t.route(encodeURIComponent(decodeURIComponent(m[1]!)));
      }
      if (!route) throw new McpError(ErrorCode.InvalidParams, `Unknown resource ${uri}`);
      const res = await api.call(caller(), { method: 'GET', path: route, tool: 'ezofis_resource', retryRead: true });
      if (!res.ok) throw new McpError(ErrorCode.InvalidRequest, `EZOFIS answered ${res.status} for ${uri}`);
      if (typeof res.body === 'string') return { contents: [{ uri, mimeType: res.headers.get('content-type') ?? 'text/plain', text: res.body }] };
      return json(res.body);
    });

    server.setRequestHandler(ListPromptsRequestSchema, async () => ({
      prompts: PROMPTS.map(({ name, title, description, arguments: a }) => ({ name, title, description, arguments: a })),
    }));

    server.setRequestHandler(GetPromptRequestSchema, async (request) => {
      const p = PROMPTS.find((x) => x.name === request.params.name);
      if (!p) throw new McpError(ErrorCode.InvalidParams, `Unknown prompt ${request.params.name}`);
      const steps = p.steps(request.params.arguments ?? {});
      const text = [
        `${p.title}. Follow these steps with the EZOFIS tools. Check each answer before the next step and ask the person before anything that needs confirmation.`,
        ...steps.map((s, i) => `${i + 1}. ${s}`),
      ].join('\n');
      return { description: p.description, messages: [{ role: 'user', content: { type: 'text', text } }] };
    });

    return server;
  }

  const app = express();
  app.disable('x-powered-by');

  const health = (_req: Request, res: Response) => {
    res.json({ status: 'ok', version: config.version, catalog: catalog.version, tools: catalog.tools.length + CORE_TOOLS.length + FILE_TOOLS.length, enabled: config.enabled });
  };
  app.get('/health', health);
  app.get('/mcp/health', health);

  const oauth = config.oauth;
  if (oauth && config.enabled) {
    app.get(METADATA_PATHS, (_req: Request, res: Response) => {
      res.json(resourceMetadata(oauth));
    });
  }

  // DNS-rebinding protection (MCP spec): browser Origins are refused unless listed.
  app.use('/mcp', (req: Request, res: Response, next: NextFunction) => {
    const origin = req.header('origin');
    if (origin && !config.allowedOrigins.includes(origin)) return rpcError(res, 403, -32000, 'Origin not allowed.');
    if (!config.enabled) return rpcError(res, 503, -32000, 'The EZOFIS MCP server is switched off.');
    next();
  });

  /**
   * Finds the connection of a request and checks it is used with the same key. An OAuth session also accepts a newer
   * access token of the same connection, and answers 401 when its token stops working, so the client refreshes it.
   */
  async function existing(req: Request, res: Response, key: string): Promise<Connection | null> {
    const sid = req.header('mcp-session-id');
    if (!sid) {
      rpcError(res, 400, -32000, 'Mcp-Session-Id header is required.');
      return null;
    }
    const conn = connections.get(sid);
    if (!conn) {
      // Another instance or an expired session: the client initializes again (design 3.2).
      rpcError(res, 404, -32001, 'Session not found. Initialize again.');
      return null;
    }
    const hash = keyHash(key);
    const otherSession = () => rpcError(res, 403, -32000, 'This session belongs to another key.');
    if (conn.connectionId && isAccessToken(key)) {
      const got = await sessions.get({ key, clientName: conn.clientName, correlationId: randomUUID() });
      if ('error' in got) {
        if (got.error.status === 401) unauthorized(res, true);
        else if (conn.keyHash !== hash) otherSession();
        else return touch(conn); // The tool call reports the refusal, as it does for a key.
        return null;
      }
      if (got.session.connection_id !== conn.connectionId) {
        otherSession();
        return null;
      }
      conn.key = key;
      conn.keyHash = hash;
    } else if (conn.keyHash !== hash) {
      otherSession();
      return null;
    }
    return touch(conn);
  }

  function touch(conn: Connection): Connection {
    conn.lastSeen = Date.now();
    return conn;
  }

  /**
   * The SDK opens the GET event stream with headers only and writes its first bytes at its 15 s keep-alive. Azure's front
   * end holds a response's headers until body bytes arrive, so clients saw the stream open after 15 s, and some (the
   * official TypeScript client) stalled until then. An SSE comment right after the headers opens the stream at once;
   * clients ignore comments.
   */
  function primeEventStream(res: Response): void {
    const writeHead = res.writeHead.bind(res) as (...args: unknown[]) => Response;
    res.writeHead = ((...args: unknown[]) => {
      const out = writeHead(...args);
      if (res.statusCode === 200 && isEventStream(res, args)) res.write(': open\n\n');
      return out;
    }) as Response['writeHead'];
  }

  function isEventStream(res: Response, writeHeadArgs: unknown[]): boolean {
    const fromArgs = writeHeadArgs.find((a): a is Record<string, unknown> => typeof a === 'object' && a !== null && !Array.isArray(a));
    const type = fromArgs
      ? Object.entries(fromArgs).find(([k]) => k.toLowerCase() === 'content-type')?.[1]
      : res.getHeader('content-type');
    return String(type ?? '').includes('text/event-stream');
  }

  function unauthorized(res: Response, invalidToken = false): void {
    res.setHeader('WWW-Authenticate', challenge(oauth, invalidToken));
    if (oauth) {
      const { message, data } = signInRequired(oauth, invalidToken);
      return rpcError(res, 401, -32000, message, data);
    }
    rpcError(res, 401, -32000, 'Send an EZOFIS MCP key: Authorization: Bearer ezm_…');
  }

  app.post('/mcp', express.json({ limit: '4mb' }), async (req: Request, res: Response) => {
    const key = bearerKey(req, oauth !== null);
    if (!key) return unauthorized(res);

    if (req.header('mcp-session-id')) {
      const conn = await existing(req, res, key);
      if (conn) await conn.transport.handleRequest(req, res, req.body);
      return;
    }
    if (!isInitializeRequest(req.body)) return rpcError(res, 400, -32000, 'No session: send initialize first.');

    const info = (req.body as { params?: { clientInfo?: { name?: string; version?: string } } }).params?.clientInfo;
    const base = {
      key,
      keyHash: keyHash(key),
      connectionId: null as string | null,
      clientName: cleanClientName(info?.name),
      clientVersion: String(info?.version ?? '').slice(0, 32),
      pinned: parsePinned(req.query['toolsets']),
      lastSeen: Date.now(),
    };
    sessions.invalidate(key); // A new connection always reads the current session.
    const got = await sessions.get({ key, clientName: base.clientName, correlationId: randomUUID() });
    if ('error' in got) {
      const e = sessionError(got.error);
      logger.warn('connect_refused', { key_hint: keyHint(key), client: base.clientName, outcome: `error:${got.error.error}`, http_status: got.error.status });
      if (e.status === 401) res.setHeader('WWW-Authenticate', challenge(oauth, true));
      const message = e.status === 401 ? refusedCredentialMessage(oauth, key, e.message) : e.message;
      return rpcError(res, e.status, -32000, message, {
        ...(e.status === 401 && oauth ? signInRequired(oauth, true).data : {}),
        error: got.error.error,
      });
    }

    if (isAccessToken(key)) base.connectionId = got.session.connection_id ?? null;
    // One object: the handlers read the key from it, and an OAuth refresh replaces it.
    const conn = base as Connection;
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (sid) => {
        conn.id = sid;
        connections.set(sid, conn);
      },
    });
    const server = buildServer(conn, got.session);
    Object.assign(conn, { server, transport });
    transport.onclose = () => {
      if (conn.id) connections.delete(conn.id);
    };
    await server.connect(transport);
    logger.info('connect', { key_hint: keyHint(key), client: base.clientName, client_version: base.clientVersion, pinned: base.pinned });
    await transport.handleRequest(req, res, req.body);
  });

  const streamOrEnd = async (req: Request, res: Response) => {
    const key = bearerKey(req, oauth !== null);
    if (!key) return unauthorized(res);
    const conn = await existing(req, res, key);
    if (!conn) return;
    if (req.method === 'GET') {
      if (!config.standaloneStream) {
        // The standalone stream is optional (spec: answer 405). See Config.standaloneStream for why it is off.
        res.setHeader('Allow', 'POST, DELETE');
        return rpcError(res, 405, -32000, 'This server has no standalone event stream. Send requests with POST; replies, progress and prompts arrive on the POST response.');
      }
      primeEventStream(res);
    }
    await conn.transport.handleRequest(req, res);
  };
  app.get('/mcp', streamOrEnd);
  app.delete('/mcp', streamOrEnd);

  // Never leak a stack trace (express' default handler would in development).
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    logger.error('http_error', { error: error instanceof Error ? error.name : 'unknown' });
    if (!res.headersSent) rpcError(res, (error as { status?: number })?.status === 400 ? 400 : 500, -32603, 'Request failed.');
  });

  const sweeper = setInterval(() => {
    const cutoff = Date.now() - config.sessionIdleMs;
    for (const [sid, conn] of connections) {
      if (conn.lastSeen < cutoff) {
        connections.delete(sid);
        void conn.transport.close().catch(() => undefined);
      }
    }
  }, 60_000);
  sweeper.unref();

  async function close(): Promise<void> {
    clearInterval(sweeper);
    await Promise.all([...connections.values()].map((c) => c.transport.close().catch(() => undefined)));
    connections.clear();
  }

  return { app, close, connections };
}

export function listen(app: express.Express, port: number): Promise<HttpServer> {
  return new Promise((resolve) => {
    const s = app.listen(port, () => resolve(s));
  });
}
