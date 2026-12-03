# MCP end-to-end run (slice S11)

How to set up and run it: [`docs/development/MCP.md`](../../../docs/development/MCP.md) section 5. nonprod only.

| File | What |
|---|---|
| `scenarios/0N-*.md` | One scripted prompt per scenario of design 12.2 (1-5), with `_rules.md` put in front by `run.sh`; `99-cleanup.md` removes what can be removed |
| `run.sh` | Runs a scenario with `claude -p`, keys from `.env.e2e` via `mcp-config.json` environment expansion |
| `check.mjs` | Reads EZOFIS again through MCP (mostly with the read-only key) and reports pass / fail / not run; `probe <code>` for the person-run switches of scenario 5 |
| `lib.mjs`, `make-data.mjs`, `data/` | Synthetic data (`@example.com` people, 5 invoices, a request PDF, an injection note) and the tiny PDF writer; `test/e2e-lib.test.ts` checks the committed files match |
| `env.e2e.example` | Variable names; copy to `.env.e2e` (git-ignored) and type the keys yourself |
| `out/` | Run output (git-ignored) |
