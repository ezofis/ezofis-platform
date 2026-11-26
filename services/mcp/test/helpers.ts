import { createServer, type IncomingMessage, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ElicitRequestSchema, ToolListChangedNotificationSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { Catalog } from '../src/catalog.js';
import { loadConfig, type Config } from '../src/config.js';
import { hmacHex, keyHash } from '../src/crypto.js';
import { Logger } from '../src/log.js';
import { createApp, listen } from '../src/server.js';

/** Fake HMAC key for tests only (32+ characters, like the real setting). */
export const SECRET = 'not-a-real-value-'.repeat(3);
/** Fake keys, built so they are obviously not real (and the secret scan agrees). */
export const KEY = 'ezm_' + 'test'.repeat(9) + 'a1b2';
export const OTHER_KEY = 'ezm_' + 'other'.repeat(8);
const here = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURE = path.resolve(here, '..', 'generated', 'tools.json');

export interface Recorded {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: IncomingMessage['headers'];
  body: unknown;
  /** Whether X-Ezofis-Mcp verified with SECRET (as the API middleware will). */
  attested: boolean;
}

export interface FakeReply {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  delayMs?: number;
}
export type Handler = (req: Recorded) => FakeReply | Promise<FakeReply>;

export function sessionBody(overrides: Record<string, unknown> = {}) {
  return {
    person: { name: 'Jordan Lee', email: 'jordan@example.com' },
    organization: { name: 'Example Org', environment: 'app' },
    key: { scope: 'mcp', expires_at: '2027-01-01T00:00:00Z', hint: 'a1b2' },
    toolsets: { allowed: null, chosen: null },
    permissions: { is_admin: false, agent_builder_actions: ['view', 'edit'], categories: ['mcp'] },
    features: { agent_builder: true },
    ...overrides,
  };
}

/** Verifies the attestation header exactly as design section 4.2 specifies. */
export function verifyAttestation(header: string | undefined, method: string, pathName: string, key: string | undefined): boolean {
  if (!header || !key) return false;
  const m = /^v1;ts=(\d+);client=([A-Za-z0-9._ -]+);sig=([0-9a-f]{64})$/.exec(header);
  if (!m) return false;
  const [, ts, client, sig] = m;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 120) return false;
  return hmacHex(SECRET, [ts, client, method, pathName, keyHash(key)].join('|')) === sig;
}

/** A small stand-in for the EZOFIS API: routes are `METHOD /path` with exact paths. Unknown routes answer 404. */
export class FakeApi {
  readonly requests: Recorded[] = [];
  readonly routes = new Map<string, Handler>();
  chosen: string[] | null = null;
  session: Record<string, unknown> = sessionBody();
  private server?: HttpServer;
  url = '';

  constructor() {
    this.on('GET /api/mcp/session', () => ({
      body: { ...this.session, toolsets: { ...(this.session['toolsets'] as object), chosen: this.chosen } },
    }));
    this.on('PUT /api/mcp/me/toolsets', (r) => {
      this.chosen = (r.body as { toolsets: string[] }).toolsets;
      return { body: { toolsets: this.chosen } };
    });
  }

  on(route: string, handler: Handler): this {
    this.routes.set(route, handler);
    return this;
  }

  calls(route: string): Recorded[] {
    const [method, p] = route.split(' ');
    return this.requests.filter((r) => r.method === method && r.path === p);
  }

  async start(): Promise<void> {
    this.server = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://fake');
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const text = Buffer.concat(chunks).toString('utf8');
      const key = req.headers['x-api-key'] as string | undefined;
      const rec: Recorded = {
        method: req.method ?? 'GET',
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        headers: req.headers,
        body: text ? JSON.parse(text) : undefined,
        attested: verifyAttestation(req.headers['x-ezofis-mcp'] as string | undefined, req.method ?? '', url.pathname, key),
      };
      this.requests.push(rec);
      const handler = this.routes.get(`${rec.method} ${rec.path}`);
      const reply: FakeReply = handler ? await handler(rec) : { status: 404, body: { error: 'not_found' } };
      if (reply.delayMs) await new Promise((r) => setTimeout(r, reply.delayMs));
      const status = reply.status ?? 200;
      if (reply.body === undefined) {
        res.writeHead(status, reply.headers);
        res.end();
      } else if (typeof reply.body === 'string') {
        res.writeHead(status, { 'content-type': 'text/plain', ...reply.headers });
        res.end(reply.body);
      } else {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...reply.headers });
        res.end(JSON.stringify(reply.body));
      }
    });
    await new Promise<void>((r) => this.server!.listen(0, '127.0.0.1', () => r()));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((r) => this.server?.close(() => r()));
  }
}

export interface Harness {
  api: FakeApi;
  url: string;
  logs: string[];
  config: Config;
  catalog: Catalog;
  stop(): Promise<void>;
}

export async function startHarness(env: Record<string, string> = {}): Promise<Harness> {
  const api = new FakeApi();
  await api.start();
  const config = loadConfig({
    Mcp__ServerSecret: SECRET,
    EZOFIS_API_INTERNAL: api.url,
    EZOFIS_PUBLIC_BASE: 'https://app.example.com',
    MCP_TOOLS_PATH: FIXTURE,
    MCP_POLL_INTERVAL_MS: '20',
    MCP_SESSION_CACHE_MS: '1',
    ...env,
  });
  const catalog = Catalog.fromFile(config.toolsPath);
  const logs: string[] = [];
  const { app, close } = createApp({ config, catalog, logger: new Logger((l) => logs.push(l), 'debug') });
  const http = await listen(app, 0);
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  return {
    api,
    url,
    logs,
    config,
    catalog,
    async stop() {
      await close();
      http.closeAllConnections();
      await new Promise<void>((r) => http.close(() => r()));
      await api.stop();
    },
  };
}

export interface ConnectOptions {
  key?: string;
  query?: string;
  elicit?: (message: string) => ElicitResult;
  name?: string;
}

export async function connect(h: Harness, opts: ConnectOptions = {}) {
  const client = new Client(
    { name: opts.name ?? 'Test Client', version: '1.0.0' },
    { capabilities: opts.elicit ? { elicitation: {} } : {} },
  );
  const listChanged: number[] = [];
  client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
    listChanged.push(Date.now());
  });
  if (opts.elicit) {
    const elicit = opts.elicit;
    client.setRequestHandler(ElicitRequestSchema, async (req) => elicit(req.params.message));
  }
  const transport = new StreamableHTTPClientTransport(new URL(`${h.url}/mcp${opts.query ?? ''}`), {
    requestInit: { headers: { Authorization: `Bearer ${opts.key ?? KEY}` } },
  });
  await client.connect(transport);
  return { client, transport, listChanged };
}

export function structured(result: unknown): Record<string, unknown> {
  return (result as { structuredContent: Record<string, unknown> }).structuredContent;
}

export async function waitFor(check: () => boolean, ms = 2000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}
