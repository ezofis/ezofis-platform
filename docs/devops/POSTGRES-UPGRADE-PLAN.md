# PostgreSQL major version upgrade plan

Status: **done on 2026-11-11.** Nonprod and prod are both on PostgreSQL 18.6, back on B1ms. Written 2026-11-10 from read-only `az` queries; results are in section 11.
No secrets, connection strings or passwords are in this file.

## 1. Finding

Seth's belief is **correct for nonprod and prod**: both run PostgreSQL **16** (minor 16.15), while Azure supports up to **18** in Canada Central (`az postgres flexible-server list-skus -l canadacentral` lists 11–18, and the Microsoft Learn major-version-upgrade page, updated 2026-09, lists 18, 17, 16, 15, 14, 13, 12, 11).

The older shared V6 server is **already on 18** (18.6). So the "older" claim does not apply to it.

## 2. Servers (from Azure, 2026-11-10)

| | ezofis-nonprod-pg | ezofis-prod-pg | postgrev6southinddb |
|---|---|---|---|
| Subscription | ezofis-nonprod | ezofis-prod | ezofistrial |
| Resource group | ezofis-nonprod-rg | ezofis-prod-rg | rg-v6 |
| Region | Canada Central | Canada Central | South India |
| Version | **16** (minor 15) | **16** (minor 15) | **18** (minor 6) |
| SKU | Burstable B1ms | Burstable B1ms | Burstable B1ms |
| Storage | 32 GB, auto-grow on | 32 GB, auto-grow on | 32 GB, auto-grow **off** |
| Used (24h max) | 15% | 13% | 25% |
| HA | disabled | disabled | disabled |
| Backup retention | 7 days, no geo | 7 days, no geo | 7 days, no geo |
| Created | 2026-11-03 | 2026-11-05 | 2026-09-08 |
| Public access | enabled, firewall | enabled, firewall | enabled, firewall |
| `azure.extensions` allow-list | VECTOR | VECTOR | VECTOR, UUID-OSSP, PGCRYPTO |
| `shared_preload_libraries` | pg_cron, pg_stat_statements | same | same |
| Databases | catalog, orchestrator, 7 tenant DBs + 1 tenant_copy | catalog, orchestrator, 1 tenant DB | catalog, orchestrator, about 50 tenant DBs |
| Peak memory / CPU / connections (24h) | 91% / 33% / 31 | 90% / 19% / 38 | 92% / 33% / 84 |

Notes:
- Prod is **not shared with V5 or other systems**: it was created for the V6 prod stamp and is referenced only by `ezofis-prod-app` (production and `staging` slots; the slot points at the same server and database). A swap therefore does not change the database.
- The V6 shared server is referenced by `ezofis-app-v6` in `rg-v6` and used by dev machines/agents. It is out of scope for the upgrade, but it is evidence that the V6 stack already runs on 18.
- Other servers in the user's subscriptions (`burgr-pg-ezofis`, `watchfox-pg-ezofis`, `revenue-crm-db`) are other products and are not part of this plan.
- Memory is at about 90% on all B1ms servers. That is steady-state, so there is no headroom for `pg_upgrade` (see risks).
- Extensions: only `vector` (pgvector 0.8.2 on 16, 17 and 18, so no version change) is allow-listed on nonprod/prod. `pg_cron` 1.6 and `pg_stat_statements` are preloaded; both exist on 18 (pg_stat_statements goes 1.10 to 1.12). **Not yet confirmed from inside the databases** which extensions are actually created per database; the validation check in step 1 does this.
- The bicep in `infra/` takes `postgresVersion` as a parameter. After the upgrade, set it to the new value so a redeploy does not try to downgrade (this also needs to be checked at that time).

### Who connects

| Client | Library | Server |
|---|---|---|
| `services/api` (container in the web apps) | Npgsql 10.0.3, EF Core 10.0.14, Npgsql.EntityFrameworkCore.PostgreSQL 10.0.3, Hangfire.PostgreSql 1.21.1 | nonprod / prod, via `ConnectionStrings__DefaultConnection` |
| `services/agents` (container in the web apps) | asyncpg 0.29.0, SQLAlchemy 2.0.36, psycopg2-binary 2.9.13, pgvector | `DATABASE_URL`, `CATALOG_DATABASE_URL` |
| Slots | `ezofis-nonprod-app`; `ezofis-prod-app` production and `staging` | same server per stamp |
| Developers | pgAdmin / psql from firewall-listed IPs | |

## 3. Target version

**Recommend PostgreSQL 18** for nonprod then prod.

Why 18 and not 17:
- Azure supports it and in-place upgrade can skip versions (`pg_upgrade`), so 16 to 18 is one step.
- The shared V6 server already runs 18 with the same code and extensions, which is the strongest available compatibility evidence.
- Community support for 16 ends November 2028; 18 runs to November 2030. This is the longest runway for the least work.
- 17 is the fallback if validation or the nonprod soak shows a problem on 18.

Version-specific extension blocks on the Learn page (`azure_ai`, `azure_storage`, `pg_diskann`, `pg_failover_slots`, `azure_local_ai`, `pgrouting`, `semver`, `anon`, `age`, `session_variable`) are **not in our allow-lists**, so none applies. Non-persistent utilities (`pg_repack`, `hypopg`, `pg_partman`) are also not allow-listed.

## 4. Client compatibility (what is verified and what is not)

- **pgvector**: the same version (0.8.2) ships for 16, 17 and 18 on Azure. Indexes carry over. Low risk. Verified from Microsoft Learn.
- **pg_cron**: 1.6 on all versions. Low risk. Verified.
- **Npgsql 10 / EF Core 10**: current major, newer than PG 18. PG 18 still speaks wire protocol 3.0 by default, so no driver change is expected. Not verified against release notes; prove it with the nonprod smoke tests.
- **Hangfire.PostgreSql 1.21.1**: **not verified** for 18. It uses plain SQL on its own schema; the real test is a job running on nonprod 18. The shared V6 server on 18 has not necessarily exercised Hangfire, so do not assume.
- **asyncpg 0.29.0**: **not verified** for 18 and is an old release (agents are changing soon; do not touch agents code as part of this). asyncpg also reads server version strings, so test agents health and a vector query on nonprod. If it fails, bumping asyncpg is a separate agents change.
- **psycopg2-binary / SQLAlchemy**: use libpq, which handles 18 with protocol 3.0. Low risk.
- Known upgrade side effects: after the upgrade, run `ANALYZE` in each database (planner statistics are not carried over), as Microsoft documents.

## 5. Risks

| Risk | Likelihood | Mitigation |
|---|---|---|
| B1ms (2 GB RAM, 90% used) runs out of memory/CPU during `pg_upgrade`; Microsoft says small Burstable servers may need a temporary larger SKU | Medium | Temporarily scale to B2ms or General Purpose D2ds_v5 before the upgrade, scale back after (each scale is a restart of about a minute or two; needs your approval) |
| Precheck fails (event triggers, replication slots, prepared transactions, `pg_stat_statements`-dependent views) | Low | `--validate-only` first on each server; it does not change anything or cause downtime |
| App incompatibility on 18 (Hangfire, asyncpg) | Low to medium | Nonprod soak before prod; fallback target 17 |
| Failed or bad upgrade; no automatic way back | Low | PITR restore to a time before the upgrade into a **new** server (the upgrade also takes an implicit backup); keep the old server's connection strings ready |
| Slow queries after the upgrade because statistics are missing | Medium | `ANALYZE` in every database straight after |
| Storage: Microsoft wants 10-20% free | Low | Currently 13-15% used, so about 85% free |
| Upgrade runs during business use; `staging` slot and production both hit the same DB | Medium | Maintenance window; stop traffic (see rollback) |
| Prod swap or deploy during the work | Low | Freeze deploys to prod, and pause merges to `main` (merge to main deploys nonprod) during the nonprod window |

## 6. Safe order

Every step marked **[approval]** needs Seth's explicit yes for that exact step in chat. Prod needs a separate go-ahead and a maintenance window.

### Phase A: read-only readiness (no change)
1. Run `az postgres flexible-server upgrade --validate-only --version 18` on **nonprod** **[approval]** (non-modifying, no downtime, but it is an Azure operation). Resolve any findings.
2. Same on **prod** **[approval]**; it can be done in business hours (no downtime), but at low load.
3. List installed extensions per database (`SELECT extname, extversion FROM pg_extension`) and event triggers/replication slots with a read-only session from an allow-listed IP **[approval]**, and note the results here.

### Phase B: nonprod upgrade
4. Announce a short window; pause merges to `main` so nonprod does not redeploy mid-upgrade.
5. **Safety net:** Azure refuses on-demand backups on Burstable servers (`CustomerOnDemandBackupCannotBePerformedOnBurstableServer`), so `backup create` does not work here. Rely on the automatic backups plus point-in-time restore and the implicit pre-upgrade backup; record the current UTC time as the PITR target.
6. Scale nonprod to B2ms (or larger) for the duration **[approval]**.
7. Stop the nonprod web app (`az webapp stop`) so nothing holds connections or runs Hangfire jobs **[approval]**.
8. Run `az postgres flexible-server upgrade --version 18` on `ezofis-nonprod-pg` **[approval]**.
9. Run `ANALYZE` in every database (catalog, orchestrator, each tenant), check `azure.extensions`, `shared_preload_libraries` and `CREATE EXTENSION vector` still present.
10. Start the web app. Run the verification checklist below.
11. Scale back to B1ms **[approval]** if it was scaled up (needs a restart).
12. Soak on nonprod for **at least 3 working days** with normal use and a Hangfire recurring job cycle.

### Phase C: prod upgrade (separate go-ahead, maintenance window)
13. Seth sets the window (suggest outside Canadian and Indian business hours, 60 minutes) and notifies users.
14. Confirm no deploy is in flight and the prod build is the one that passed nonprod.
15. Safety net: same as nonprod step 5 (no on-demand backup on Burstable); note the UTC time as the PITR target.
16. Scale to B2ms **[approval]**.
17. Stop `ezofis-prod-app` production and `staging` slot **[approval]**; this is the user-visible downtime.
18. Upgrade `ezofis-prod-pg` to 18 **[approval]**.
19. `ANALYZE`, extension check, start the apps, run the checklist.
20. Scale back to B1ms **[approval]**.
21. Watch the error-watch alert emails and the smoke route for 24 hours. Keep the pre-upgrade restore point; retention is 7 days, so decide within that time.

## 7. Verification checklist (nonprod and prod)

- [ ] `SELECT version();` shows 18.x on the server; `az postgres flexible-server show` shows `version: 18`.
- [ ] API smoke route returns the expected response (not 5xx): `GET /api/auth/tenants?email=smoke-check@example.com`.
- [ ] Sign in with a real nonprod user (prod: a staff account), open a tenant, and read a list page and a document.
- [ ] Hangfire: dashboard loads; enqueue or wait for a recurring job; it reaches Succeeded with no new failures; no errors mentioning Npgsql in the API log.
- [ ] Agents health endpoint returns OK, and one request that uses a vector query (RAG or search) returns results. (No change to agents code.)
- [ ] pgvector: `SELECT extversion FROM pg_extension WHERE extname='vector'` unchanged (0.8.2); one similarity query returns rows.
- [ ] pg_cron still lists its jobs (`SELECT * FROM cron.job`) if any are used.
- [ ] Azure metrics: CPU, memory, connections and storage back in their normal range; no connection errors in app logs.
- [ ] Error-watch alerts: no new error class appears in the next 3-hour run.

## 8. Expected downtime

**Measured on nonprod, 2026-11-11:** the `upgrade --version 18` command took about 15 minutes (02:16:46 to 02:31:59 UTC) on B2ms with 9 databases. The CLI needs `--yes` when run without a terminal; scaling to B2ms took about 6 minutes. `--validate-only` takes about 10-15 minutes per server and all 21 checks passed on both nonprod and prod.

- Microsoft says duration depends on size, number of objects and extensions. These databases are small (about 5 GB or less used on 32 GB), but there are many tenant databases on nonprod (9) and the shared server (about 50).
- Plan on **10-30 minutes of full database downtime** for each server (service stop, implicit backup, `pg_upgrade`, restart), plus a restart for each scale operation. This is an estimate, not a Microsoft figure; **nonprod's measured time is the figure to use for prod.**
- Budget a 60-minute window for prod including verification.

## 9. Rollback

- There is **no in-place revert** after a successful upgrade.
- **If the upgrade fails during precheck**: nothing changed; fix and retry.
- **If the upgrade fails in progress**: Azure uses its implicit pre-upgrade backup to restore the server; check the operation result and `PG_Upgrade_Logs` (set `logfiles.download_enable` on beforehand **[approval]**).
- **If the upgrade works but the app is broken**: do a PITR restore to the time just before the upgrade into a **new** server (for example `ezofis-prod-pg-restore`, still on 16), then repoint `DATABASE_URL`, `CATALOG_DATABASE_URL` and `ConnectionStrings__DefaultConnection` on the app (both slots) to it **[approval for each step]**. Data written after the upgrade is lost, so keep the downtime window with the apps stopped until verification passes. This is why the apps stay stopped until the checklist is green.
- Firewall rules, `azure.extensions` and server parameters do not come with a PITR restore automatically for every setting; re-check them on the restored server.
- Decision point: if the checklist is not green within the window, restore rather than debug live.

## 10. What I need from Seth

1. OK to run `--validate-only` on nonprod (step 1), then prod (step 2).
2. Target: 18 (recommended) or 17.
3. Nonprod window date. Prod window date only after nonprod soaks cleanly.

## Sources

- Microsoft Learn, Major version upgrades: https://learn.microsoft.com/en-us/azure/postgresql/configure-maintain/concepts-major-version-upgrade
- Microsoft Learn, Extensions by name: https://learn.microsoft.com/en-us/azure/postgresql/extensions/concepts-extensions-versions
- Azure CLI: `az postgres flexible-server upgrade -h` (supports `--version` and `--validate-only`), `backup create`, `restore`.

## 11. Outcome (2026-11-11, UTC)

| | Nonprod | Prod |
|---|---|---|
| Validation (`--validate-only`, 21 checks) | passed | passed |
| Restore target (PITR) | 02:08 | 02:56:28 |
| Scale B1ms to B2ms | about 6 min | about 6 min |
| Upgrade 16 to 18.6 | 02:16:46 to 02:31:59 (about 15 min) | 03:02:55 to 03:18:14 (about 15 min) |
| App down | 02:16 to about 02:33 | 03:02 to about 03:19 (about 17 min) |
| Scale back to B1ms | about 6 min | 03:23 to 03:29 |
| Smoke route | 200 | 200 |

What differed from the plan:
- No soak: prod was upgraded about an hour after nonprod, on the owner's explicit instruction. Nonprod checks were smoke route, sign-in, Hangfire and agents health done by hand.
- On-demand backup is not available on Burstable, so point-in-time restore was the safety net.
- `ANALYZE` in each database was left to a person with database logins; tick here when done: [ ] nonprod [ ] prod.
- Prod sign-in, Hangfire and agents health were checked by hand; the staging slot was started but not tested on its own.
- Infra default set to 18 in a separate PR (`infra/azure/lean/main.bicep`).

Watch for 24 hours: error-watch alerts, CPU and memory. PITR backups are kept 7 days.
