# Settings and publish rules API (Agents module, slice A1b)

What the **Settings > Agent Builder** page, the gate bar and the agent's pass-rules panel read and write: the account's default publish rules, the evaluation gate, the first-version minimum, the per-agent pass rules (tighten only) and the role split that makes "admin only" true. Design: Agents module design, sections 3.5, 5, 6 and decisions 1, 3, 4 (Seth, 2026-11-24). Fixtures: `contracts/agent-builder/fixtures/settings/*.json` (a test, `services/agents/tests/agent_builder/test_a1b_settings.py`, pins the live answers to them). Bodies are JSON, **snake_case**, passed through unchanged by the .NET API like the draft API.

## 1. Decisions this implements
1. **Gate default.** Agents created or imported through the Agents module are saved as drafts until their evaluation passes (the gate is **on** for them). Agents that were already live (for example the FTL ones) keep the setting they have today until an admin turns the gate on in Settings; `gate.agents_without_gate` and `gate_off_for_agent` let the UI show a banner that suggests it.
3. **Roles.** Out of the box only admin roles hold `manage` and `delete`; see section 6.
4. **Thresholds.** The account has default pass rules (correct decisions 90%, important cases 100%, at least 5 test cases for a first version). An agent may ask for **more** than the account default, never less.

## 2. Wording (the UI never shows the field names)
| Plain words | Field here | Meaning in the evaluation |
|---|---|---|
| correct decisions | `correct_decisions` / `min_overall_match` | share of the judged cases the agent got right overall (`judge()` `overall match`) |
| important cases | `important_cases` / `min_critical_pass_rate` | share of the cases marked important (critical) that must be right, per case kind |
| test cases for a first version | `min_cases` | the evaluation of the **first** version of an agent must have run at least this many cases |

Rates are numbers from 0 to 1 (0.9 = 90%). `min_cases` is a whole number from 1 to 500.

## 3. Account settings (new)
| Web route (`/api/agent-builder/...`) | Route key (default action) | Agents service route (`/internal/agent-builder/tenants/{tenant}/...`) | Route key |
|---|---|---|---|
| `GET settings` | `settings.read` (`view`) | `GET settings` | `settings_read` |
| `PUT settings` | `settings.write` (`manage`) | `PUT settings` | `settings_write` |

**GET** answer (`fixtures/settings/settings.get.json`; the same for everyone who may read, see "Who sees what"):
* `gate`: `enabled` (the account switch as it applies to agents that were live before: the tenant value, else the server default), `source` (`tenant` when an admin set it, else `default`), `new_agents` (false only when an admin switched the gate off on purpose; otherwise agents created through the module start gated), `agents_without_gate` (how many agents that are not archived save straight to live; 0 means no banner).
* `thresholds`: `correct_decisions`, `important_cases`, `min_cases`, each `{value, source}` with `source` `tenant` or `default`.
* `can_change`: true when the caller may write (holds `manage`). The UI shows the page read-only with a notice otherwise (`fixtures/settings/settings.get.viewer.json`).
* `updated_at`, `updated_by`, and for callers who can change settings `recent_changes` (newest first, at most 10: `{at, actor, changes: {field: {from, to}}}`).

**PUT** `{gate_enabled?, correct_decisions?, important_cases?, min_cases?}` (`fixtures/settings/settings.put.request.json`): send only the fields you change; `null` puts a field back to the default. Answer: the same as GET (`settings.put.response.json`). Errors: `422 invalid` with `issues[{path, message}]` (`error.invalid.json`), `403 forbidden`.
* `gate_enabled` true/false sets the account switch **for every agent** and removes the "started gated" mark of agents created through the module, so the switch alone decides from then on. `null` removes the account value (the default returns; marks stay).
* Every change is audited: a log line and a durable entry (`recent_changes`; the actor is the signed-in user, set by the .NET API).

### Who sees what
`GET settings` needs only `view` because every user must be able to read the rules their agent is judged by. **Cost and token limits are not part of this API** (they come with the usage slice); anything of that kind is admin-only and the server removes it for callers without `manage`.

## 4. Per-agent pass rules (tighten only)
| Web route | Route key (default) | Agents service route | Route key |
|---|---|---|---|
| `GET agents/{slug}/publish-policy` | `policy.read` (`manage`) | `GET agents/{slug}/publish-policy` (existing) | `policy_read` |
| `PUT agents/{slug}/publish-policy` | `policy.write` (`manage`) | `PUT agents/{slug}/publish-policy` (existing) | `policy_write` |

**GET** (`policy.get.json`): `{policy: {min_critical_pass_rate, min_overall_match}, tenant_defaults: {min_critical_pass_rate, min_overall_match}, effective: {min_critical_pass_rate, min_overall_match, max_failed_rate}}`, each effective value `{value, source}` with `source` `agent` (the agent asks for more than the account), `tenant`, `default` or `server default`. `effective` is what the publish gate uses (the larger of the agent's value and the account value).
**PUT** `{min_critical_pass_rate, min_overall_match}` (both fields replaced; `null` = follow the account): a number **below the account value** is `422 looser_than_tenant` with `field` and `minimum` (`error.looser_than_tenant.json`); nothing is stored. A value that an older version stored below the account value is not an error to read: `effective` simply shows the account value.

## 5. The gate for one agent and the publish rules
* `GET agents/{slug}/draft/settings` (existing) now also returns `gate_off_for_agent` (true when Save is live for this agent, so the UI can show "Saves go live without an evaluation. Turn the gate on.") and `gate_scope` (`agent` = started gated, `tenant`, or `default`); `fixtures/settings/draft-settings.get.json`. `save.*` on the draft view carries the same two fields. `mode` and `evaluation_gate` keep their meaning, now **per agent**.
* `judge()` (`publish.py`) is backward compatible. New optional argument `rules={"min_cases": N, "first_version": true}`: for the **first** version of an agent (no version of it has ever been published) the evaluation must have run at least `min_cases` cases and every case must have run without runner or validator failures (the summary field `validator_failures`, when present, must be 0). The answer is a plain reason (`publish.error.min_cases.json`): "the first version needs at least 5 test cases and this evaluation used 3; add 2 more test cases and run it again". The publish route (409 `publish_gate_failed`) and the readiness slice use the same function, so they give the same reasons.
* Agents created or imported through the module are marked as started gated by `settings_api.stamp_new_agent(repo, agent_id)` (called by `POST agents/import`; the create route of the lifecycle slice must call it too). It marks only while the account has no explicit gate value, so an admin who switched the gate off on purpose is respected.

## 6. Built-in role split (decision 3)
Target: the built-in profiles hold **TenantAdmin and Admin: all seven actions; TenantUser: `view, create, edit, export` and `approve`, but not `manage` or `delete`.** `manage` guards thresholds, the gate, pass rules and cost figures; `delete` guards archive/delete. Accounts that exist today have all seven on every role, so a staff-run, one-time data change applies the split. (New-account provisioning still grants all seven; changing it also changes the Postgres-only role tests, so it is a follow-up that needs a database run.)

* Dry run (changes nothing): `GET /api/agent-builder/staff/role-split` (staff only; the account is the one in the caller's token or `X-Tenant-Id` as for other staff calls) answers exactly what would change per role (`fixtures/settings/role-split.dry-run.json`: `current`, `after`, `remove`, `action` and a plain `reason` for each role, and a `summary`).
* Apply: `POST /api/agent-builder/staff/role-split` with `{"apply": true}`; without `apply: true` it is the dry run. It is **idempotent** and **once per role**: a role is recorded in the grant log (`users."BuiltinRoleCategoryGrants"`, key `agent-builder.split`), so an admin who gives an action back later is not overruled by a re-run.
* It **never removes an action from a custom role** and never touches admin roles; only built-in non-admin roles lose `manage` and `delete`. `approve` is left as it is (the optional reviewer approval is off).
* Roles are judged by name only here (this is a one-time data migration, not enforcement): admin roles are `Admin` and `TenantAdmin`, editor is `TenantUser`. Enforcement stays role-data driven.
* Not applied automatically anywhere: it runs only when staff call it. Release note text: `docs/operations/agents-module-roles-release-note.md`.

## 7. .NET and agents-service notes
* `AgentBuilderController.Settings.cs` (partial class) holds the five routes above plus the staff role-split routes. New route keys are added to `AgentBuilderRoutes` and `DefaultActions` (`settings.read` view, `settings.write` manage, `policy.read` manage, `policy.write` manage, `staff.role-split` staff only).
* Errors use the existing shape `{error, ...}` with the existing codes (`forbidden`, `invalid`, `publish_gate_failed`); new: `looser_than_tenant`.
* The agents service stores the account values in `agents.tenant_setting` (keys `publishing`, the existing `evaluation_gate`, `agent_gate:<agent id>`, `settings_log`); no new table.
