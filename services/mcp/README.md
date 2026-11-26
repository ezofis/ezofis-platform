# EZOFIS MCP server (`services/mcp`)

Lets coding agents (Claude Code, Codex, Copilot, Cursor, …) use EZOFIS through the existing API, as the person who owns the
MCP key. Design: [`docs/architecture/mcp-server-design.md`](../../docs/architecture/mcp-server-design.md). This is slice S3
(server core). It is a thin layer: every tool calls an EZOFIS API route as the person; the API keeps every check.

## Run

```bash
cd services/mcp
npm install
npm test            # against a fake API on localhost; no real network, no real key
npm run type-check
npm run lint
npm run build && Mcp__ServerSecret=<32+ chars> EZOFIS_API_INTERNAL=http://localhost:5000 npm start   # :8100
docker build -t ezofis-mcp .
```

Connect a client (the key stays in an environment variable):

```bash
claude mcp add --transport http ezofis http://localhost:8100/mcp --header "Authorization: Bearer ${EZOFIS_MCP_KEY}"
```

## Settings (environment, design 3.4)

| Name | Default | |
|---|---|---|
| `Mcp__ServerSecret` | required (32+ chars) | HMAC key of the attestation header and confirmation tokens. Same value as the API's |
| `EZOFIS_API_INTERNAL` | `http://127.0.0.1:5000` | API address (sidecar hop) |
| `EZOFIS_PUBLIC_BASE` | empty | App address used in links |
| `Mcp__Enabled` | `true` | Platform kill switch: `false` answers 503 on `/mcp` |
| `Mcp__AllowedOrigins` | empty | Comma-separated browser origins allowed; empty refuses every `Origin` header |
| `PORT` | `8100` | |
| `MCP_TOOLS_PATH` | `generated/tools.json` | Tool catalogue, baked into the image |
| `LOG_LEVEL` | `info` | |

## Layout

| File | What |
|---|---|
| `src/server.ts` | Express app: `/mcp` (streamable HTTP, sessions, origin check, key check), `/health` and `/mcp/health`; per-connection MCP server (tools, resources, prompts) |
| `src/api.ts` | The only HTTP client to the API: `X-API-Key`, `X-Ezofis-Mcp` attestation, `X-Ezofis-Tool`, `X-Correlation-ID` |
| `src/session.ts` | `GET /api/mcp/session` (cached 30 s per key), toolset and visibility rules |
| `src/core.ts` | The six core tools: `ezofis_session`, `ezofis_toolsets`, `ezofis_find_tools`, `ezofis_describe_tool`, `ezofis_call_tool`, `job_wait` (+ alias `evaluation_wait`) |
| `src/executor.ts` | Generated-tool executor: request mapping, confirmation (token + elicitation), idempotency key, untrusted marking |
| `src/jobs.ts`, `src/finder.ts`, `src/errors.ts`, `src/crypto.ts`, `src/log.ts` | `job_wait`, BM25 finder, error mapping, HMACs, redacting logger |
| `generated/tools.json` | The catalogue baked into the image. **Hand-written fixture** (from `scripts/make-fixture.py`) until S2's `contracts/mcp/generated/tools.json` is on main; then `npm run catalog` copies it here (commit the copy; `test/contract-catalog.test.ts` fails when they differ) |

## Wire format (what S1 and S2 rely on)

- Attestation: `X-Ezofis-Mcp: v1;ts=<unix>;client=<name>;sig=<hex>`, `sig = HMAC-SHA256(secret, ts|client|METHOD|path|key-hash)`,
  `key-hash` = lowercase hex SHA-256 of the trimmed key, `path` without query string, `client` limited to `[A-Za-z0-9._ -]` (64).
- Writes carry `Idempotency-Key: sha256(key-hash|tool|canonical args|confirm token)`; `etag` input → `If-Match`.
- Confirmation token: `v1.<expiry ms>.<facts-hash>.<base64url HMAC(secret, key-hash|tool|sha256(args)|facts-hash|expiry)>`, 10 minutes.
- `tools.json`: `{version, toolsets?, tools: [MCP Tool + _meta["ezofis/mcp"]], polls: {kind: {route, state_field, done_states, progress_field?, total_field?}}}`.
  `_meta["ezofis/mcp"]` fields are typed in `src/catalog.ts` (`ToolMeta`): `method`, `route`, `toolset`, `safety`, `confirm`
  (`never` / `always` / `if_live`), `path_params`, `query_params`, `body_param`, `rename_params` (`{route_name: input_name}`),
  `hidden_params`, `confirm_summary` (`{facts.x}` / `{args.x}` placeholders), `confirm_facts` (`"GET /route"` or `{as, route}`),
  `live_check` (`{route, field, live_values}` for `if_live`), `poll`, `uses_model_tokens`, `admin_only`, `required_action`,
  `untrusted_paths`, `tags`, `example`. `Catalog` refuses a file that breaks the safety rules at start-up.
- The S2 generator's shape is accepted as is and normalized at load (`normalizeCatalog`): `params[{name, in, api_name}]`,
  `body {mode: fields|whole}` / `null`, the #616 confirm words (`when_save_is_live` reads the agent's gate mode;
  `when_target_is_live` lets the API refuse with `409 …_is_live` and then asks, setting `confirmLive` only after the person
  confirms), Agent Builder path rules (`{tables|rules}` from `kind`, `{id}` from the one required `*_id`), and `confirm`
  becomes the token string on every confirming tool. Tools with no single API route (#616 `agent_get`) are skipped and
  logged at start (S7). `job_wait` kinds: the manifest's `polls`, else the built-in ones of design 10.2 (`DEFAULT_POLLS`).
