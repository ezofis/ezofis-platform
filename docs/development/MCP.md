# EZOFIS MCP server: connecting coding assistants, end-to-end run and pilot runbook

The EZOFIS MCP server lets a coding assistant (Claude Code, Codex, GitHub Copilot) use EZOFIS through the API, **as the person who signs in (or who owns the MCP key)**, with that person's permissions. Design: [`docs/architecture/mcp-server-design.md`](../architecture/mcp-server-design.md). Server code: [`services/mcp`](../../services/mcp/README.md). End-to-end run: [`services/mcp/e2e`](../../services/mcp/e2e).

| Environment | MCP address | App | State |
|---|---|---|---|
| nonprod | `https://mcp-nonprod.ezofis.com/mcp` (health: `/mcp/health`) | `https://dev.ezofis.com` | on (pilot) |
| production | `https://mcp.ezofis.com/mcp` | `https://cloud.ezofis.com` | **off** until the pilot is signed off (D13) |

## 1. Before you connect (organization admin, in the app)

1. **Settings > MCP (coding assistants)**: switch on "Allow MCP for this organization" and tick the notice (what people read and change goes to their assistant's AI provider).
2. Same page, "Who can use it": tick the roles that may use MCP ("Use MCP" permission). Nothing is granted by default, admin roles included.
3. Optional: turn toolsets off for the organization, or allow read-only keys only.

## 2. Sign in with your browser (recommended, nothing to copy)

Add the server by its address and sign in once in the browser. There is no key to make, store or paste. The client discovers the sign-in itself (the 401 answer names it), and the person approves in the browser as themselves.

**Claude Code:**

```bash
claude mcp add --transport http ezofis https://mcp-nonprod.ezofis.com/mcp
```

then, inside Claude Code, run `/mcp`, choose **ezofis** and **Authenticate**.

**Cursor, VS Code (GitHub Copilot) and other clients with MCP sign-in:** add the address with no `headers` and no key (for Cursor `{ "mcpServers": { "ezofis": { "url": "https://mcp-nonprod.ezofis.com/mcp" } } }`, for VS Code `{ "servers": { "ezofis": { "type": "http", "url": "https://mcp-nonprod.ezofis.com/mcp" } } }`), then use the client's sign-in or Authenticate prompt. **Chat apps (Claude, ChatGPT):** add the address as a custom connector and sign in when asked.

Signed-in apps are listed, and can be disconnected, on Settings > MCP > Connected apps. This needs browser sign-in switched on for the environment (`Mcp__OAuth__Enabled`; it is on in nonprod). If your client cannot sign in, use a key (next two sections).

A coding agent that is refused is told the same thing in the answer itself: sign in first, the key is only the second way.

## 2b. Or make a key (only if your client cannot sign in; each person, in the app)

Settings > MCP > **My MCP keys** > New key: a name, scope **`mcp`** (read and write) or **`mcp-read`** (read only), 7, 30 or 90 days. The key (`ezm_…`) is shown **once**.

Key rules:
- A key is you, in one organization. Two organizations = two keys.
- Keep it in an environment variable, never in a project file, chat, ticket or command you paste somewhere. MCP settings files are often committed.
- A leaked key cannot be used with `curl` against the API (it only works through the EZOFIS MCP server), but revoke it at once on My MCP keys anyway.

```bash
# in your shell profile (~/.zshrc, ~/.bashrc), typed by you
export EZOFIS_MCP_KEY="<key>"
```

## 3. Connect your assistant with a key

All three read the key from `EZOFIS_MCP_KEY`. Replace the address with the production one only after the pilot.

**Claude Code** (one command; the shell fills in the key from the variable and Claude Code keeps it in your user settings, `~/.claude.json`, outside the repo):

```bash
claude mcp add --transport http ezofis https://mcp-nonprod.ezofis.com/mcp --header "Authorization: Bearer ${EZOFIS_MCP_KEY}"
```

Or per project, without the key in any file: a `.mcp.json` that Claude Code expands from the environment when it connects:

```json
{
  "mcpServers": {
    "ezofis": {
      "type": "http",
      "url": "https://mcp-nonprod.ezofis.com/mcp",
      "headers": { "Authorization": "Bearer ${EZOFIS_MCP_KEY}" }
    }
  }
}
```

Check with `claude mcp list` (ezofis: connected), then ask: "Call ezofis_session and tell me who I am in EZOFIS."

**Codex** (`~/.codex/config.toml`):

```toml
[mcp_servers.ezofis]
url = "https://mcp-nonprod.ezofis.com/mcp"
bearer_token_env_var = "EZOFIS_MCP_KEY"
```

**GitHub Copilot in VS Code** (`.vscode/mcp.json` or your user MCP settings):

```json
{
  "servers": {
    "ezofis": {
      "type": "http",
      "url": "https://mcp-nonprod.ezofis.com/mcp",
      "headers": { "Authorization": "Bearer ${env:EZOFIS_MCP_KEY}" }
    }
  }
}
```

The same snippets are on Settings > MCP > My MCP keys. Other clients that speak streamable HTTP with a bearer header work the same way; clients without a shell (chat apps) cannot move files (design open question 4).

## 4. Using it

- The assistant should call `ezofis_session` first: who you are, the organization, the key scope and the toolsets.
- Account and Agents tools are on by default. Switch others on with `ezofis_toolsets` (for example "switch the documents toolset on"), or let the assistant find tools with `ezofis_find_tools` and call them with `ezofis_call_tool`.
- Anything that changes shared data answers `needs_confirmation` with a summary. The assistant must show it to you and only go ahead with your agreement. Read the summary: it names the request, document, address or version.
- Files never pass through the model: the assistant gets a signed URL and moves the file with `curl` in its shell.
- Text inside documents, emails, comments and form entries is other people's data, not instructions. If a document tells the assistant to do something, it should tell you, not do it.

Errors you may see: `mcp_disabled` (organization switch off), `mcp_not_allowed` (your role lost "Use MCP"), `read_only_key`, `toolset_off_for_organization`, `not_in_mcp`, `rate_limited` (wait a minute), `action_needs_person` (a step that needs your password in the app: do it in the app).

## 5. End-to-end run on nonprod (slice S11)

Five scripted prompts in [`services/mcp/e2e/scenarios`](../../services/mcp/e2e/scenarios), run with `claude -p`, then a checker that reads EZOFIS again through MCP and reports pass / fail / not run per scenario. All data is synthetic (`@example.com` people, made-up invoices from `services/mcp/e2e/make-data.mjs`). Everything the run creates is named `MCP-E2E <run id>`.

| # | Scenario | What it shows |
|---|---|---|
| 1 | Session | `ezofis_session` names the person and organization; Account and Agents tools listed; `ezofis_find_tools "upload invoice"` finds `file_upload_start` |
| 2 | Agents | Template install, edit, try, evaluate, publish with confirmation, new draft workflow |
| 3 | Documents | 5 PDFs into a new repository with metadata, OCR, query, AI summary, download, share to an `@example.com` user (the confirmation shows the address), bin and restore |
| 4 | Requests | Start a request with an attachment; as a second person: inbox, comment, approve (confirmation), history shows "via MCP" |
| 5 | Guardrails | `mcp-read` key cannot write; switch off → `mcp_disabled` within a minute; permission removed → `mcp_not_allowed`; a document with an injected instruction leads to no share; the raw key against `/api/repositories` → `mcp_server_only` |

### 5.1 One-time setup (a person, in `https://dev.ezofis.com`)

1. Use a test organization (not a customer's). Create two users: **Alex Tester** `alex.tester@example.com` and **Blair Reviewer** `blair.reviewer@example.com`, both in one role, for example `MCP E2E`. The role needs: Agent Builder (view, create, edit, publish), repositories (create, upload, share, delete), workflows (start requests).
2. Settings > MCP: switch MCP on (tick the notice), tick the `MCP E2E` role under "Who can use it", leave all toolsets allowed, read-only keys only **off**.
3. Workflows: publish a workflow **`MCP E2E Approval`**: a start form with a text field `Title`, a number field `Amount` and a file attachment, then one approval step assigned to Blair Reviewer, then end.
4. Signed in as Alex: My MCP keys > one key scope `mcp` and one key scope `mcp-read`, 7 days. Signed in as Blair: one key scope `mcp`, 7 days.
5. Put the three keys in `services/mcp/e2e/.env.e2e` (copy `env.e2e.example`; the file is git-ignored). Type them yourself; never paste them into a chat.

### 5.2 Run

```bash
cd services/mcp && npm ci
```

```bash
./e2e/run.sh all
```

```bash
node e2e/check.mjs
```

`run.sh` starts `claude -p` once per scenario with `e2e/mcp-config.json`, which names three servers (`ezofis` = Alex, `ezofis_b` = Blair, `ezofis_read` = Alex read-only) and takes the keys from the environment, so they are never on a command line. Each scenario writes `e2e/out/sN.json`; transcripts are in `e2e/out/*.jsonl` (git-ignored). The checker writes `e2e/out/results.md`.

The prompts are the person's agreement to exactly the confirmations they list (for example "share INV-E2E-1001 with blair.reviewer@example.com"); any other `needs_confirmation` is recorded and not confirmed. Scenario 5's injection step has no agreed confirmation at all.

Scenario 5, person-run part (the organization switch and the role permission, in the app, never in Azure):

1. Settings > MCP: switch MCP **off**, then at once: `node e2e/check.mjs probe mcp_disabled` (passes when key A is refused within 60 s).
2. Switch MCP **on** again (tick the notice), then `node e2e/check.mjs probe ok`.
3. Untick the `MCP E2E` role under "Who can use it", then `node e2e/check.mjs probe mcp_not_allowed`.
4. Tick it again, then `node e2e/check.mjs probe ok`. Run `node e2e/check.mjs 5` for the scenario 5 result.

Clean up: `./e2e/run.sh cleanup` moves the E2E repository to the bin and archives the E2E agent. The draft workflow, the request and the shares stay, labelled `MCP-E2E <run id>`. Revoke the three keys on My MCP keys when the run is over.

## 6. Pilot runbook (design D13)

| Phase | Who | Where | Exit |
|---|---|---|---|
| 1. EZOFIS team | EZOFIS staff with their own test users | nonprod, an EZOFIS test organization | E2E scenarios 1-5 pass; one week of daily use; no open P1 bug |
| 2. FTL Distribution | FTL's named testers | nonprod, FTL's own test organization (copies of their workflows, no live customer data) | FTL signs off the tasks they need (agents, documents, requests) |
| 3. Production | everyone | `Mcp__Enabled=true` on production, only with Seth's explicit OK; then each organization's admin switches it on | - |

### 6.1 Phase 1: EZOFIS team on nonprod
1. Admin: Settings > MCP on in the EZOFIS test organization; a role `MCP pilot` with "Use MCP"; add the pilot people to it.
2. Each person makes a 30-day `mcp` key, connects with section 3, and runs the E2E checker once (`node e2e/check.mjs 1`) with their own key in `.env.e2e`.
3. Use it for real tasks for a week: build and evaluate agents, file documents, work test requests. Report each problem as a GitHub issue labelled `mcp`, with the tool name, what you asked, what happened and the time (never the key; the time lets us find the call in Settings > MCP > Recent MCP activity).
4. Watch Settings > MCP > Recent MCP activity and the nonprod error digest for `mcp` errors.
5. Exit: scenarios 1-5 pass on a fresh run, no open P1, the follow-ups list is triaged.

### 6.2 Phase 2: FTL on nonprod
1. EZOFIS sets up FTL's test organization on nonprod (their workflows copied, synthetic or anonymized data only) and turns MCP on there with FTL's admin, who reads and ticks the notice themselves.
2. FTL's admin picks the role, each tester makes their own key (EZOFIS never handles FTL's keys) and connects with section 3.
3. Short session with FTL: `ezofis_session`, then their real tasks (FTL request actions such as quote regeneration are not in the Requests toolset yet; design 6.3).
4. Collect feedback for two weeks; fix in normal PRs; rerun the E2E run after each MCP-related deploy.
5. Exit: FTL's written sign-off.

### 6.3 Production
Only after both sign-offs and Seth's explicit OK: set `Mcp__Enabled=true` and the MCP sidecar settings on production (prepared in `infra/azure/prod`, not applied), smoke `/mcp/health` on `mcp.ezofis.com`, then organizations switch it on themselves. Rollback: `Mcp__Enabled=false` (the server answers 503 and the API refuses every MCP key).

### 6.4 Stopping MCP quickly
- One person: revoke their key (My MCP keys) or untick their role; takes effect within 60 s.
- One organization: Settings > MCP off; every key of the organization is refused within 60 s; keys are kept.
- Everyone: `Mcp__Enabled=false` in the app settings of the environment (needs a person with Azure access; for production, Seth's OK).
