# EZOFIS V6 — Repo, DevOps and Team-Flow Plan

Prepared 31 Oct 2026 from a read-only review of `ezofis-app-v6` (the merged repo), `v6api` and `AIorchestrator`, plus GitHub Actions history.
Nothing was run against production. I could not see Azure portal settings or GitHub org settings, so those items are marked **Confirm**.

---

## 1. Short answers to your questions

| Your question | Answer |
|---|---|
| Is one repo for app + api + agents a sound practice? | **Yes, at your size, if it is run as a monorepo with independent pipelines.** Merging the folders alone does not give you that. About 530k lines, 3 runtimes, one product. Splitting it into 3 repos only moves the coordination cost into cross-repo PRs and sync bots. |
| Did the team's merge cover everything you listed? | **Part of it.** They did the hard physical step (history preserved, copy bots switched off 30 Oct, approval-gated deploys, PR checks, secret clean-up). They did **not** touch the things that cause the waiting: batched `testing` → `main` releases, no shared API contract, no staging environment, whole-app restarts on deploy, and weak monitoring across services. |
| Is the front end → API → orchestrator chain redundant? | **Partly.** It is not "every call". Most calls go browser → nginx → API. The waste is in four specific places (section 3). |
| Why does one change wait for the next team? | Three causes: the batch release flow, no written contract between layers, and one shared deploy unit. All three are fixable without changing the team's tools. |

## 2. What I found (evidence)

**History.** From Aug to Oct 2026 the "monorepo" was a mirror. Bot commits `v6api-sync` (162) and `aiorchestrator-sync` (139) copied code into it in both directions. That explains most of the mess: 3 repos, 2 sync bots, 167 remote branches in the new repo, and 37 files still differing between `v6api/src` and `ezofis-app-v6/api/src`. The docs say the old repos are retired. `docs/ai/CONVENTIONS.md` also says AIorchestrator "still copies into v6local/agents". Those two statements disagree.

**Size.**

| Part | Lines of code | Test files | Run in CI today |
|---|---|---|---|
| `app/` (React 19, Vite) | ~332k | 30 | yes, minus 6 excluded files |
| `api/` (.NET 8, 8 modules, 35 controllers) | ~120k | 18 | build + test |
| `agents/` (FastAPI) | ~84k | 118 | yes, minus 4 deselected tests |
| `mobile/` | ~6k | e2e mocks | no |

**Pipeline (works, but thin).**
- `PR checks` runs per changed folder. 28 of the last 32 runs passed.
- Deploy runs only for a merge approved by `tech-ezofis-git` on the PR's final commit. 28 of 30 deploys succeeded, in about 3.5 minutes on average.
- Deploy is clever: path-filtered, one image per service pinned to `sha-<commit>`.
- Gaps: no automated rollback script, no staging environment (the smoke check hits **production**, `cloud.ezofis.com`), and `testing` is a branch that people pull and test on laptops, not a deployed environment.

**Ownership of the repo.** `tech-ezofis-git` is a **personal GitHub user account, not an organization** (GitHub API says owner type `User`). `main` has no branch protection (the API returned 404). The deploy workflow blocks deploys instead of blocking merges, which the docs say is a free-plan workaround. One account is also the only approver.

## 3. Where the redundant hops really are

1. **Agents call the API through the front-end container.** `EZOFIS_API_BASE=http://app/api` sends agent → nginx → API instead of agent → API. It also logs in as a pilot user (`EZOFIS_LOGIN_EMAIL`/password) to get tokens per tenant. Fragile and an extra hop.
2. **Hangfire calls the agents over the public internet.** `FormMasterFileImportOptions` points at `https://cloud.ezofis.com/api/ezDataImport`. Inside one deployment this should be `http://agents:8000`.
3. **API ↔ agents both ways.** The API calls agents for chat (`Agents:ChatUrl`), report agent and dashboard (`ReportAgentPythonClient`, `DashboardPythonClient`). Agents call the API back for workflows, forms and repositories. A single AP invoice flow crosses the boundary several times. Fine for a monolith-sized product, but every hop needs a contract and a timeout.
4. **The browser holds LLM keys.** `VITE_GEMINI_API_KEY` and `VITE_QWEN_API_KEY` exist in the front end (`app/src/services/ai/qwen.ts`). Anything `VITE_*` is public to users.

Also: nginx publishes the agents' `/metrics`, `/docs`, `/openapi.json`, `/health` and `/console` on the public domain. **Confirm** whether Azure blocks these upstream.

## 4. Root causes of "slow and messy"

| Symptom | Cause |
|---|---|
| Front end waits for API, API waits for agents | No contract. There is no OpenAPI file, generated client or contract test anywhere in the repo, so each team learns what changed by running it. |
| One broken feature blocks the release | Rule in `CONVENTIONS.md`: "Everything in `testing` goes to `main` together." That is a release train. |
| Deploying agents also disturbs API | All 4 containers live in one App Service. `az webapp restart` in the deploy script restarts the whole site. **Confirm** with a test on staging. |
| Hard to debug in production | `X-Correlation-ID` exists in API and agents, but I found no code that forwards it between them. Each service logs separately. |
| Schema surprises | 56 loose SQL files in `api/scripts/postgres/` plus "ensure schema" middleware that alters tenant DBs on first use. No version table. 13 more in `agents/db/migrations`. |
| Slow reviews | Single approver. No `CODEOWNERS`, no PR template, no Dependabot in the new repo. |
| Noise | 19 tracked junk files (`tsc-errors.txt`, `dev-server.log`, …), `.vite/` and `.tanstack/` committed, 167 branches. |

## 5. Target design

### 5.1 Repo layout (keep the monorepo, add boundaries)
```
ezofis-app-v6/
  app/  api/  agents/  mobile/
  contracts/            # OpenAPI for api and agents, generated + committed
  infra/                # compose files, Azure scripts, nginx, runbooks
  .github/
    workflows/          # one pipeline per service + shared checks
    CODEOWNERS
    pull_request_template.md
    dependabot.yml
  docs/                 # architecture, ADRs, runbooks, on-call
```

### 5.2 Branching: trunk-based, not batched
- Short-lived branches (`feature/…`, under ~2 days) → PR into **`main`**.
- `main` always deployable. Every merge deploys to **staging** automatically.
- **Production** deploys from the same commit after the approver clicks approve on a GitHub *Environment* ("production"). No second PR needed.
- Unfinished work ships dark behind a **feature flag**. A broken feature is switched off, not reverted from a shared branch.
- Retire the `testing` branch. Its job (shared pre-prod testing) moves to a real **staging** environment.

### 5.3 Contract-first, so teams stop waiting
- API publishes `contracts/api.openapi.json` from Swagger on each build. Agents publish theirs from FastAPI.
- The front end generates its typed client from that file (`openapi-typescript` or `orval`). A breaking change turns the front-end **type-check red in the same PR**.
- Contract rule: add fields freely, never remove or rename without a deprecation window (one release).
- Front-end work starts against the contract with mocks (MSW). The API team does not have to finish first.
- Agents ↔ API: same approach, plus a small **contract test** in CI on both sides.

### 5.4 Service-to-service calls
- Agents → API: `http://api:5000` on the internal network, authenticated with a **service credential** (client-credentials token or signed service JWT with a tenant claim), not a pilot user's email and password.
- Hangfire → agents: internal URL.
- Every call forwards `traceparent` and `X-Correlation-ID`; timeouts and retries are set in one shared policy.
- Long jobs (OCR, AP runs, imports): the API enqueues, agents report back by callback or queue, so no request waits minutes.

### 5.5 Deployment
- **Phase A (cheap):** keep Azure App Service but add a **staging slot** and swap on success. Rollback = swap back or pin the previous `sha-` tag. Script it as `rollback.yml`.
- **Phase B (when ready):** one deployable unit per service (separate App Service or Azure Container Apps for `app`, `api`, `agents`) so a deploy of one never restarts another. Redis and Postgres stay shared.
- Database changes: adopt one migration tool per store (EF Core migrations or DbUp for .NET; Alembic for agents) with a version table, applied by the pipeline **before** the new image starts. Make changes backward compatible (expand → migrate → contract).

### 5.6 CI/CD gates
Required on every PR (path-filtered so a front-end change does not run the agent tests):
1. Build + unit tests for the touched part, **no deselected tests** (fix the 10 excluded ones, or track each as an issue with an owner).
2. Contract diff check (breaking-change detector).
3. Lint, type-check, secret scan (gitleaks), dependency audit.
4. Agents only: offline eval smoke set (fixed prompts, mocked model) on prompt/skill changes. Full paid evals nightly with a budget cap.
5. Staging smoke test after merge; production promotion only if green.

### 5.7 Monitoring and support
- **One trace per user action** across nginx → API → agents using OpenTelemetry (API already has Application Insights; add the Python exporter).
- Dashboards: request rate/error/latency per service; Hangfire queue depth and failures; agent runs by intent; **LLM cost, tokens and latency per tenant and agent**; guardrail rejections.
- Alerts with owners: 5xx rate, p95 latency, failed jobs, LLM error/timeout rate, cost spike.
- Support: a runbook per alert, a status/health page, and a `support` label on issues. Put `/metrics`, `/docs`, `/console`, `/swagger` and `/hangfire` behind auth or an IP allow-list.

### 5.8 AI-platform standards (specific to an agentic product)
- **Prompts and skills are code.** `AGENT_PACKS_FROM_DB` lets them change without a deploy. Add versions, a change log, who/when, and a one-click rollback for each pack.
- **Real permission provider.** `MockPermissionProvider` currently allows every intent. Replace it with the EZOFIS role model before more agents go live.
- **Tenant isolation tests** for every agent that touches data (a test that fails if tenant A's token can read tenant B).
- **Side effects need confirmation** (Mail already does). Make "draft, then confirm" the rule for any agent that writes.
- **Model gateway.** Keep all model calls server-side behind `litellm`, with per-tenant budgets and a kill switch. Remove browser-side LLM calls.
- **Eval gate.** A small fixed set must pass before a prompt or model change reaches staging.

### 5.9 Team ownership
- `CODEOWNERS`: `app/` → front-end team, `api/` → API team, `agents/` → AI team, `infra/` and `.github/` → platform owner. A PR needs approval from the **owning team**, not one person.
- Move the repo into a **GitHub Organization**. Today the personal account `tech-ezofis-git` is both the owner and the only approver. That is a bus-factor and audit risk.
- GitHub Team plan (about $4 per user per month) unlocks branch protection, required checks, required reviewers and environment approvals for private repos. It replaces the "block the deploy" workaround.
- Vertical slices: a feature owner changes `app`, `api` and `agents` in **one PR** when a feature spans them. That is the main benefit of the monorepo.
- Definition of done: tests, contract updated, flag in place, dashboard/alert for new failure modes, runbook line.

## 6. Plan

| Phase | When | Work | Done when |
|---|---|---|---|
| **0. Safety** | Week 1 | Rotate the Gemini/Qwen and pilot-user credentials still listed as open. Make `v6api` private, then **archive** it and `AIorchestrator` with a README pointing to the monorepo. Purge secrets from history if the old repo was ever public. Remove the 19 junk files; add them to `.gitignore`. Delete merged branches. | No live secret in any repo; old repos read-only |
| **1. Governance** | Weeks 1–2 | Create the GitHub Organization and transfer the repos. Upgrade plan. Branch protection on `main`: required checks, required review, no direct pushes. Add `CODEOWNERS`, PR template, Dependabot, secret scanning. Replace the single approver with named approvers per area. | Merge to `main` impossible without checks + owner review |
| **2. Trustworthy CI** | Weeks 2–4 | Fix the 10 excluded tests. Add contract-diff, lint, secret scan. Add API tests for auth, multi-tenancy, Repository/DMS (the gaps). Enable build caching. Add mobile checks. | PR checks are green on `main`; no skipped tests |
| **3. Staging + safe deploy** | Weeks 3–6 | Staging slot + test tenant + seeded data. Auto-deploy `main` to staging; production via Environment approval. `rollback.yml`. Smoke tests against staging first. Stop smoke-testing production as the first check. | One-click deploy and one-click rollback, rehearsed |
| **4. Contracts + internal calls** | Weeks 4–8 | Publish OpenAPI for api and agents. Generate the TS client. Switch agents → API to `http://api:5000` with a service token. Switch Hangfire to the internal agents URL. Forward correlation/trace IDs. Move browser LLM calls behind the API. Stop public exposure of `/metrics`, `/docs`, `/console`. | Breaking change fails CI; no pilot-user login, no hairpin call |
| **5. Trunk-based + flags** | Weeks 6–9 | Introduce a simple flag mechanism (config or DB, per tenant). Retire `testing`. Write the new branching doc; update `CLAUDE.md` and `CONVENTIONS.md`. | No long-lived branch except `main` |
| **6. Observability** | Weeks 6–10 | OpenTelemetry end-to-end. Dashboards and alerts from 5.7. Runbooks. LLM cost per tenant. | A support person can follow one request across all 3 services |
| **7. Independent deploy + data** | Weeks 9–14 | Split deploy units per service. Introduce migration tooling and a version table; baseline the 56 SQL files. | Deploying agents never restarts API |
| **8. AI standards + upgrades** | Weeks 8–16 | Versioned prompt packs, real permission provider, tenant-isolation tests, eval gate. **Upgrade .NET 8 → 10 before .NET 8 support ends in Nov 2026** (flagged in `UPGRADE_NOTES.md`). Then `pdfjs-dist`, `xlsx`, FastAPI. | Eval gate in CI; supported runtime |

## 7. How we will know it worked (measure monthly)
- **Lead time** from PR open to production: target under 1 day for small changes.
- **Deploy frequency:** several per week per service instead of per batch.
- **Change failure rate** (deploys needing a rollback or hotfix): under 10%.
- **Time to restore:** under 30 minutes (rollback rehearsed).
- **PR wait time** for an owner review: under 4 working hours.
- **Cross-team blocked days** per change request (today: the chain you described).
- **LLM cost per tenant** and **agent error rate**.

## 8. Risks and decisions for you
1. **Org transfer and plan upgrade** need the account owner and a billing decision.
2. **Trunk-based + flags** changes habits. Start with one team and one service, then extend.
3. **Rollback of DB changes** is the hardest part. Until Phase 7, keep all schema changes backward compatible.
4. **Free-plan workaround** (deploy gate) is solid but blocks the deploy, not the merge. Phase 1 closes that gap.
5. **Open item to Confirm:** whether `v6api` is still the repo of record for anything (37 files differ), and whether anything still copies from `AIorchestrator` into `v6local`.

## 9. What I could not verify
- Azure: restart behaviour, staging slot availability, what is exposed outside nginx, the App Insights setup, backups and database sizing.
- GitHub: org settings, secrets list, who has admin, Actions minutes.
- Runtime behaviour: I read code and config only. I did not run the stack against these repos' real services.

---

## 10. Companion services: `ez-ocr` and `ezofis-office-viewer` (added 31 Oct 2026)

### 10.1 What they are
| | `ez-ocr` | `ezofis-office-viewer` |
|---|---|---|
| Purpose | HTTP API: OCR (Tesseract, PaddleOCR 2.7) and `.eml` → PDF (Playwright/Chromium) | WOPI host (Node/Express, 570-line `server.js`) in front of Collabora Online; documents in Azure Blob |
| Runs on | Azure Container App (Azure Functions container, Python 3.11), image ~2 GB | WOPI host on App Service `ez-officeviewer-wopi`; **Collabora on a separate Container App** (not defined in this repo) |
| Deploy | **Manual.** Image built by hand and pushed to a personal Docker Hub namespace. No CI. The deploy script is out of date versus the live app (its own notes say so) | GitHub Actions → App Service with a publish-profile secret. Collabora deployment is not in git |
| Tests / CI | None | None |
| Repo visibility | **Public** | **Public** |
| Commits | 10 | 8 |

How they connect: the agents call OCR through `OCR_EXTRACT_URL` (the public `*.azurecontainerapps.io` address), and the front end opens Collabora through the WOPI host.

### 10.2 Findings
1. **OCR endpoint has no authentication.** `http_auth_level=ANONYMOUS` plus external ingress means anyone with the URL can submit files and use your CPU. No upload size limit. (From `ez-ocr/docs/ai/UPGRADE_NOTES.md`, which matches the code.)
2. **Both repos are public** and contain Azure resource names. `ez-ocr`'s own `CLAUDE.md` forbids this; the office-viewer `README.md` and `server.js` hard-code the Collabora and App Service hostnames.
3. **Office viewer token check is off by default.** `REQUIRE_TOKEN` defaults to false, so WOPI file endpoints can be called without a token unless the live setting says otherwise. **Confirm** the live value.
4. **OCR deploys are not reproducible.** Docker Hub image `arasuezofis/ocr-app`, a script that would downgrade resources, and settings that live only in the portal.
5. **Base image is end-of-life.** Debian 11 support ended in August 2026. Paddle 2.x pins (numpy<2, protobuf 3.20) block upgrades.
6. **Tesseract calls hung in Azure** (documented on 31 Oct; root cause unconfirmed, a timeout workaround was added). Only one Paddle request can run at a time per replica (`_PADDLE_LOCK`), so throughput is one-at-a-time per container.
7. **Collabora is a runtime risk with no code in git.** Image, version, licence and settings are unknown to the repo. **Confirm** whether it is the free "CODE" build, which has document and connection limits and is not meant for production use.
8. **Dependabot is open on the WOPI repo** and nobody owns it.

### 10.3 ACA → VM: does it save money?
I cannot see your Azure bill, so the numbers below are **estimates from public list prices** and need checking in the Azure pricing calculator and Cost Management.

- **ez-ocr on ACA:** the deploy script sets 2 vCPU and 4 GiB with **minimum 1 replica**. A minimum replica never scales to zero, so you pay for it all month. Roughly **$50 to $160 per month** for that one app, depending on how much of the time it is busy (ACA bills a lower "idle" rate when it is not serving requests), plus the ACR registry and a storage account.
- **Collabora on ACA:** similar or larger, because it needs more memory per open document.
- **One VM running both in Docker:** a general-purpose 2 vCPU / 8 GiB VM is roughly **$60 to $80 per month** pay-as-you-go, and about 30 to 40 percent less with a 1- or 3-year reservation or a savings plan. A 4 vCPU / 16 GiB VM is about double.

So **the saving is real if both services are always on** (which a minimum of 1 replica means). It is not real if traffic is rare, because ACA can scale to zero. Check this first with Azure Monitor for the last 30 days: requests per day, peak concurrent requests, CPU and memory use. If peak memory is under about 2 GB and requests are under a few thousand per day, a small VM is enough.

### 10.4 What you give up on a VM
- **No autoscale.** Burst traffic queues instead of adding replicas. Mitigate with 2 to 3 worker containers and a request queue.
- **Single point of failure.** One VM down = OCR and viewer down. Mitigate with a health probe, auto-restart (`restart: always`), a daily snapshot, and a documented rebuild script (target under 30 minutes).
- **You own patching.** OS updates, Docker updates, certificates, disk space. Budget about 2 hours per month and automate with unattended upgrades.
- **You own TLS and routing.** Collabora must be reachable by browsers over HTTPS with WebSockets. Use Caddy (automatic certificates) or nginx.

### 10.5 Recommended design
```
Internet
   │ 443 (only Collabora + WOPI host)
   ▼
 VM (Ubuntu LTS, Docker Compose, NSG allow 443 only)
  ├─ caddy         → TLS, routes by hostname
  ├─ collabora     → public via caddy (browser iframe)
  ├─ wopi          → public via caddy, token required
  └─ ocr           → NOT public: reachable only on the private VNet
App Service (api/agents) ──VNet integration──► ocr:private-ip
```
- Put the VM in the same VNet as the App Service and use **VNet integration**, so `OCR_EXTRACT_URL` becomes a private address. This also fixes finding 1 without writing auth first, and you still add an API key as defence in depth.
- Replace the **Azure Functions host** in `ez-ocr` with plain **FastAPI + uvicorn**. It only serves HTTP endpoints, so the Functions host and its `AzureWebJobsStorage` account add cost and the "host restarts on file change" problems for no benefit. Keep the route paths so callers do not change.
- Run `ocr` with 2 uvicorn workers (each loads its own Paddle model). Memory guide: about 2 to 3 GB per worker, so size the VM to match. Set an upload limit and a request timeout.
- Pull the base image from bookworm (Debian 12) and Tesseract 5 as a separate, tested step, not during the move.

### 10.6 Migration steps (about 2 to 3 weeks of part-time work)
1. **Measure** 30 days of ACA CPU, memory, requests and the current monthly cost of both apps plus ACR and storage. Decide VM size from the data.
2. **Create** the VM with an NSG (443 only), managed identity, daily snapshots and Azure Monitor agent. Put its definition in `infra/` as Bicep or Terraform.
3. **Containerise cleanly:** FastAPI version of ez-ocr, a `docker-compose.vm.yml` with `ocr`, `wopi`, `collabora`, `caddy`, and health checks.
4. **Build and publish images in CI** (GHCR), never by hand. Deploy to the VM from GitHub Actions over SSH or a self-hosted runner, with a rollback step that re-runs the previous image tag.
5. **Dry run on the VM:** run old (ACA) and new (VM) side by side. Send the same test PDFs, images and `.eml` files to both and compare the text. Run a load test with 3 and 8 parallel calls.
6. **Cut over** by changing `OCR_EXTRACT_URL` and the Collabora/WOPI URLs in App Settings, in staging first. Keep ACA for one week as a fallback.
7. **Shut down** the Container Apps, the ACR registry and the unused storage account. Delete, do not just stop.

### 10.7 Bring them into the monorepo
Recommended once Phase 1 and Phase 2 are done: move both into `services/ocr` and `services/office-viewer` (or `ocr/` and `viewer/`). They get the same CODEOWNERS, PR checks, secret scanning and deploy standard, and their images build only when their folders change, so the 2 GB OCR image does not slow other deploys. It also solves the "public repo with Azure names" problem, because the monorepo is private. Keep history with `git subtree` or `git filter-repo`.

### 10.8 Added to the phase plan
| Phase | Addition |
|---|---|
| 0. Safety | Make `ez-ocr` and `ezofis-office-viewer` private. Rotate anything exposed. Confirm the live `REQUIRE_TOKEN` value. Restrict OCR ingress (IP allow-list or key) now. |
| 3. Staging + safe deploy | CI that builds and pushes OCR and WOPI images. Remove the manual Docker Hub push. |
| 7. Independent deploy | The ACA → VM migration (10.6). Costs measured before and after. |
| 8. AI standards + upgrades | OCR base image and Tesseract upgrade. PaddleOCR 3.x as its own project with before/after comparisons. |

### 10.9 Decisions for you
1. **Is the saving worth the extra ops work?** Get the 30-day numbers, then decide. If the combined ACA bill is under about $100 per month, the time spent on the move may cost more than it saves.
2. **VM only for OCR and the viewer, or the whole platform?** The same approach could run `app`, `api` and `agents` too, but that is a larger risk and not recommended until staging, rollback and monitoring exist.
3. **Collabora licence.** If it is the free build, check its limits before moving it.

---

## 11. Azure: a new, clean foundation, then migrate (added 31 Oct 2026)

Decision: do **not** tidy the current Azure estate in place. Build a new, small, code-defined set of resources, move the V6 platform into it environment by environment, then retire the old resources. The old environment stays untouched as the rollback until the new one has proven itself.

### 11.1 Why
The current subscription (`ezofistrial`) mixes production, test and unrelated experiments across three regions and many resource groups (examples from the portal: `apagent-uat`, `ezlinuxapp1`, `ezTenantAuditReport_group`, `activepieces-rg`, `rg-ez-officeviewer`, `rg-4omin-ez`). Moving resources in place is risky, some types cannot move, and it keeps the history of how it got messy. A parallel build is cleaner and reversible.

### 11.2 Scope: what moves and what does not
Only the **V6 platform** moves: web, API, agents, OCR, office viewer, their databases, Redis, Blob storage, Application Insights, and the Azure OpenAI deployments they use. Everything else (other products, customer demos, experiments) gets an owner and a decision first: keep as is, move later, or retire. **Nothing is deleted because it "looks unused".**

### 11.3 Target structure
```
Management group: ezofis
 ├─ Subscription: ezofis-prod      (paid; production only)
 └─ Subscription: ezofis-nonprod   (paid; staging, dev, UAT)
```
Resource groups, one set per environment (`<env>` = `prod`, `staging`, `dev`):

| Resource group | Holds |
|---|---|
| `rg-ezofis-<env>-network` | VNet, subnets, NSGs, private DNS, optional Front Door or Application Gateway |
| `rg-ezofis-<env>-data` | PostgreSQL (catalog + tenant DBs + agents DB), Redis, storage accounts |
| `rg-ezofis-<env>-compute` | web app / App Service plan(s) for `app`, `api`, `agents` (or Container Apps) |
| `rg-ezofis-<env>-ai` | Azure OpenAI, OCR and Collabora/WOPI host (VM or container), model deployments |
| `rg-ezofis-<env>-observability` | Log Analytics, Application Insights, dashboards, alerts |
| `rg-ezofis-<env>-shared` | Key Vault, managed identities |

Keep prod and non-prod in different subscriptions so a wrong click, a runaway cost or a permission mistake in staging cannot touch production.

### 11.4 Naming standard
`<type>-<workload>-<env>-<region>-<nn>` using Microsoft's usual short type codes. Keep names lowercase. Storage accounts and some others disallow hyphens, so drop them there.

| Resource | Example |
|---|---|
| Resource group | `rg-ezofis-prod-data` |
| App Service plan | `asp-ezofis-prod-sin-01` |
| Web app | `app-ezofis-prod-web-sin-01` |
| PostgreSQL flexible server | `psql-ezofis-prod-sin-01` |
| Redis | `redis-ezofis-prod-sin-01` |
| Storage account | `stezofisprodsin01` |
| Key Vault | `kv-ezofis-prod-sin-01` |
| Application Insights | `appi-ezofis-prod-sin` |
| Azure OpenAI | `oai-ezofis-prod-eus-01` |
| VM (OCR/viewer) | `vm-ezofis-prod-ocr-sin-01` |

Region codes: `sin` South India, `cac` Canada Central, `eus` East US. **Decision needed:** pick the primary region from where your users are, where the data must stay, and where the Azure OpenAI models you use are available.

### 11.5 Tag standard (enforced by Azure Policy)
Required on every resource group and resource: `env` (`prod|staging|dev`), `app` (`web|api|agents|ocr|viewer|data|shared`), `owner` (a named person or team mailbox), `cost-center`, `managed-by` (`bicep` or `manual`). Optional: `data-class` (`public|internal|confidential`), `expires` (for temporary resources). A policy denies creation of resources without the required tags.

### 11.6 Guard rails from day one
- **Infrastructure as code:** Bicep (or Terraform) in `infra/azure/` of the new repo, one parameter file per environment. Staging is the same code with smaller sizes. Hand-made resources are tagged `managed-by=manual` and expire.
- **Budgets and alerts:** a monthly budget per subscription and per environment, alerts at 50, 80 and 100 percent to the owner.
- **Locks:** `CanNotDelete` on production databases, storage and Key Vault.
- **Backups:** PostgreSQL point-in-time restore on, with a restore test each quarter; Blob soft delete and versioning on.
- **Access (RBAC):** production access for a few named people through groups; Reader for everyone else; no shared logins. One narrowly scoped deploy identity (OIDC federated credential) for GitHub Actions instead of a long-lived secret.
- **Network:** databases and Redis reachable only on the private network; OCR is private; only the web app, the WOPI host and Collabora face the internet.
- **Secrets:** all in Key Vault, referenced by the apps. Rotate during migration.
- **Monitoring:** one Log Analytics workspace per environment, a W3C trace ID across web → API → agents, alerts with an owner and a runbook for each.

### 11.7 Migration sequence and gates
| Step | Work | Gate before moving on |
|---|---|---|
| 0. Inventory | Export all resources, 30 days of cost, config names (no secrets). Classify each as V6, other product, test, or unknown, with an owner | Every resource has a classification and an owner |
| 1. Subscriptions and foundation | Create `ezofis-prod` and `ezofis-nonprod`, management group, policy, budgets, RBAC groups, Bicep repo, deploy identity. **Request Azure OpenAI access and quota now** (can take days) | Policy blocks an untagged test resource; budget alert fires in a test |
| 2. Non-prod (staging) | Deploy the full platform from Bicep. Staging runs `EZOFIS_ENV=trial`, own databases, sandbox integrations | Platform works end to end on synthetic data |
| 3. Data migration rehearsal | Copy a sanitized tenant into staging: Postgres (dump/restore or logical replication), Blob (`azcopy`), update the catalog's per-tenant connection strings | Rehearsal repeatable by script; time and downtime measured |
| 4. Production build | Same code, prod parameters. Pre-sync data continuously (replication) | Smoke and acceptance tests pass on the new prod with a copy of live data |
| 5. Cutover window | Lower DNS TTL days before; freeze writes; final sync; switch `cloud.ezofis.com`; update Entra ID/Auth0 redirect URIs and webhook URLs; smoke tests | Health, login, one workflow, one AP run, one document view all pass |
| 6. Stabilise | Old environment **stopped, not deleted**, for 2 to 4 weeks. Watch cost, errors, support tickets | No rollback needed for 2 clean weeks |
| 7. Retire | Final backup of anything with data, then delete the old V6 resources and empty resource groups. Cancel an old subscription only when it is empty or every remaining item has a documented owner | Written sign-off from the owner |

### 11.8 Data-migration risks
- **Per-tenant connection strings** live in the catalog database. A missed update points a tenant at the old server.
- **Hangfire schema:** do not run two Hangfire servers against the same schema. Pause jobs at cutover.
- **Blob URLs** stored in records may include the old storage account name. Check and rewrite if so.
- **Secrets and keys** change (JWT signing key, storage keys, LLM keys); users may need to sign in again.
- **Quotas** for Azure OpenAI and VM sizes differ per subscription and region.
- **Parallel-run cost:** both environments are billed for 2 to 4 weeks.
- **Integrations** (SAP/HANA, QuickBooks, email ingest, WatchFox) hold callback URLs and allow-lists that must be updated at cutover.

### 11.9 How it fits the earlier phases
| Earlier phase | Change |
|---|---|
| 3. Staging + safe deploy | Staging is built **in the new non-prod subscription** from Bicep, not in the old one |
| 7. Independent deploy + data | Per-service deploy units and the ACA to VM move are done **inside the new foundation**, not in the old estate |
| 0. Safety | Still first: rotate credentials and make the public repos private |

### 11.10 Decisions
1. Primary region and any data-residency rules.
2. Subscription owners and billing contact for `ezofis-prod` and `ezofis-nonprod`.
3. Bicep or Terraform (Bicep is Azure-native and enough for this scope).
4. Who is the named owner for each tag value.
5. Which unrelated resources in the old subscription are kept, moved or retired.

---

## 12. Context update: V6 pilot, V5 customer migration, and on-prem (added 31 Oct 2026)

New facts from the product owner that change the plan:
1. V6 has **no real customers yet**, but the **sales team shows live demos** on the V6 pilot (`cloud.ezofis.com`). The pilot is called "production" to mimic the future.
2. Almost everything else in the Azure production subscription is **V5** and serves live customers.
3. V6 will launch on **`app.ezofis.com`**, which V5 currently serves. **All V5 clients will move to V6.**
4. The **same repository is used for on-prem (non-Azure) deployments.**

### 12.1 What this changes

| Area | Change |
|---|---|
| Scope of the Azure scan | Do a **scoped V6 scan**, not a full inventory. V5 is not touched. Add a light "V5 overlap" check (shared OpenAI accounts, database servers, storage, Application Insights, V5 hosts that V6 still calls). |
| V6 migration to the new foundation | Lower risk: no real customer data, so probably no live-data migration or write freeze for V6 itself. Confirm what data the pilot holds. |
| Environments | Dev, staging, **demo**, prod (see 12.2). |
| Domain and customers | The real migration is **V5 customers to V6**, tenant by tenant (see 12.3). |
| Production standards | The new foundation will carry all customers eventually, so build it to production standards from day one (see 12.4). |
| Release process | Versioned releases and a support window for on-prem (see 12.5). |
| Repo structure | Add on-prem deployment assets and a cloud-neutral configuration layer (see 12.6). |

### 12.2 Environments

| Environment | Purpose | Deploys from | Data |
|---|---|---|---|
| dev | Developer testing | any branch, manual | synthetic |
| staging | Integration and regression testing | every merge to `main`, automatic | synthetic, resettable |
| **demo** | Sales demos. Must be stable | a **tagged release**, deployed by approval | seeded demo tenant, resettable on schedule |
| prod | Customers (pilot now, all customers later) | a tagged release, approval | real |

*Superseded on 5 Nov 2026 (section 25): demo is now a tenant inside the prod web app, not a separate environment.*

Demo is customer-facing. Give it production-grade monitoring and a "demo is down" alert to the sales lead, but keep it in the non-prod subscription so a demo reset can never touch production data.

The existing `cloud.ezofis.com` pilot is kept running until the new demo and prod environments replace it. Tell sales before it moves, and move it during a quiet window with the demo tenant restored from the seed script.

### 12.3 V5 to V6 customer migration (separate project)
- **V6 launches on its own hostname** in the new foundation first (the code already references `v6app.ezofis.com`).
- **`app.ezofis.com` stays on V5** until every V5 customer has moved, or it is switched per tenant through Azure Front Door or the V5 gateway if per-tenant routing is needed.
- **Migrate tenants in waves.** Each wave: pre-checks, data import, verification by the customer, go-live, support hypercare, and a **per-tenant rollback** (keep V5 read-only for the tenant for N days).
- **Reuse before building.** The code has `services/agents/app/data_import`, the `ezDataImport` endpoint, and a legacy transaction sync in the API. Assess how complete they are before writing new tooling.
- **Decide and publish:** a wave schedule, a customer communication plan, a V5 end-of-life date, and who owns support for each wave.
- **V6 must keep calling V5** during the transition (`eztapi.ezofis.com`, `trial.ezofis.com` for the classic viewer and apps, the V5 gateway). Allow-lists, CORS, DNS and network paths from the new foundation to those hosts must be tested.

### 12.4 Production standards for the new foundation
Because it will carry every customer, build in from the start:
- Backups with restore tests every quarter, point-in-time restore for databases, geo-redundant backup, soft delete on storage.
- High availability for the database (zone redundancy) and at least 2 instances of the web, API and agents tiers before the first V5 wave.
- A defined disaster-recovery target (recovery time and recovery point), written down and rehearsed once.
- Service level objectives per service, alerts with owners, runbooks, an on-call rota, and a status page.
- Size small now, scale with each migration wave. Infrastructure is code, so scaling is a parameter change.

### 12.5 Release management with on-prem in the picture
- **Versioning:** semantic version tags (`v6.MINOR.PATCH`) cut from `main`. Cloud environments deploy a tag, not "whatever merged last".
- **Release bundle (on every tag, built by CI):** container images, the reference Compose or Helm files, database migration scripts, a checksum list, release notes, and an offline image archive for air-gapped sites (`docker save`).
- **Support window:** keep a `release/6.x` branch for hotfixes. Support the current and the previous minor version for on-prem customers unless a contract says otherwise.
- **Database migrations:** versioned, ordered, repeatable scripts with a version table. This replaces "ensure schema on first request" and is a **hard requirement** for on-prem upgrades and rollbacks.
- **Backward compatibility:** the API, agents and database must tolerate the previous version during a rolling upgrade.
- **Security of the bundle:** no secrets inside, images signed, a software bill of materials (SBOM) attached, and vulnerability scan results in the release notes.

### 12.6 Making the code cloud-neutral
Today the code is Azure-first and has no explicit on-prem mode. What exists and what is missing (from a read of the repo; verify before building):

| Dependency | Today | Needed for on-prem |
|---|---|---|
| File storage | `IEzofisBlobStorageService` interface, one Azure Blob implementation | Add a local-disk and an S3-compatible (MinIO) implementation, chosen by configuration |
| LLM | LiteLLM with custom endpoints and local models | Document local-model setup (for example vLLM or Ollama), an "AI features off" switch, and timeouts that suit slower hardware |
| Sign-in | Entra ID, Auth0 and an EZOFIS JWT scheme | Confirm EZOFIS sign-in works with no external identity provider; add optional LDAP or SAML later if required |
| Telemetry | Application Insights, Serilog | OpenTelemetry exporters configurable to any collector, or a local log file default |
| Secrets | Azure Key Vault and App Settings | Environment variables and Docker or Kubernetes secrets |
| Database and Redis | PostgreSQL (pgvector for agents), Redis | Runs as-is; document minimum versions and sizing |
| OCR and Collabora | Containers | Runs as-is; document resources and the Collabora licence terms |
| Email, webhooks, SAP, QuickBooks | External | Document which are optional on-prem |
| Multi-tenancy | Per-tenant databases, catalog database | Decide: single-tenant on-prem with one tenant, or multi-tenant. The catalog and tenant-provisioning code must work in both |

Rule going forward: **every Azure-only dependency sits behind an interface and a configuration switch.** A pull request that adds a hard Azure dependency without that is not merged.

### 12.7 Repository changes
```
infra/
  azure/        Bicep for the cloud foundation
  vm/           Compose + Caddy for OCR / viewer VM
  onprem/       Reference Compose and Helm chart, sample .env, upgrade and rollback scripts
docs/
  onprem/       Install guide, sizing, backup and restore, upgrade, troubleshooting
  releases/     Release notes per version
.github/workflows/
  release.yml   Builds and publishes the release bundle on a version tag
  onprem-smoke.yml   Starts the stack with no Azure services and runs smoke tests
```
- **One reference stack:** the Compose file used on the VM, the demo environment and on-prem is the same, so there is one thing to maintain.
- **On-prem smoke test in CI:** MinIO for storage, a stub or small local model for the LLM, local sign-in. It fails the build if a change makes the code need Azure.

### 12.8 Updated phases

| Phase | Addition |
|---|---|
| 0. Safety | Unchanged. Plus: confirm what real data the pilot holds. |
| Azure scan | **Scoped V6 scan** plus V5-overlap check, from the repo's dependency list, then verified read-only in Azure. |
| 3. Staging + safe deploy | Also create the **demo** environment and its reset script. |
| 4. Contracts + internal calls | Also: configuration switches for every Azure-only dependency (12.6). |
| 7. Independent deploy + data | Replace "ensure schema" middleware with versioned migrations (needed for on-prem upgrades). |
| New A. Release management | Version tags, release bundle, support window (12.5). |
| New B. On-prem kit | Reference Compose/Helm, install and upgrade docs, on-prem smoke test (12.7). |
| New C. V5 to V6 migration | Tooling assessment, wave plan, per-tenant rollback, V5 end-of-life date (12.3). |

### 12.9 Open questions (answers change the design)
1. How many on-prem customers, and who operates them: EZOFIS or the customer's IT team?
2. Connected to the internet, or air-gapped?
3. Linux or Windows servers? Are containers acceptable?
4. Single-tenant or multi-tenant per on-prem site?
5. Do on-prem customers need the AI features (local model hardware), or can those be switched off?
6. What contractual upgrade and support commitments exist for on-prem (versions supported, response times)?
7. What real or customer-like data does the V6 pilot hold today?
8. How many V5 customers and tenants must migrate, and by when must V5 be retired?

### 12.10 On-prem answers and the decisions that follow (31 Oct 2026)

Answers from the product owner to questions 1 to 5 of 12.9:

| # | Question | Answer |
|---|---|---|
| 1 | How many on-prem customers, who runs them | None for V6 yet; expected after launch. **The customer's IT runs it.** |
| 2 | Internet or air-gapped | Mostly connected; air-gapped is rare. |
| 3 | Linux or Windows, containers | Both server types exist; containers are acceptable. |
| 4 | Single or multi-tenant | Single-tenant mostly; multi-tenant is rare. |
| 5 | AI features | Needed. Some customers bring their own API keys; some want a local model on their own hardware. |

**Decisions (recorded in ADR-0003):**

1. **Packaging: Linux containers, Docker Compose first.** One supported install shape for every customer. Kubernetes (Helm) is added later only if a customer requires it. Supported hosts: Ubuntu LTS and RHEL-compatible Linux with Docker. **Windows servers run it through a Linux VM** (Hyper-V or WSL2) rather than a native Windows build. A native Windows build would double the support matrix (the API is .NET and could run on Windows, but PostgreSQL, Redis, OCR, Collabora and the agents are Linux-first). Check that the SAP HANA client and any other native libraries have Linux builds before promising HANA on-prem.
2. **Connected-first, offline as an option.** The default install pulls images from a registry the customer can reach. The **offline bundle** (images archive plus checksums) is built on every release but treated as a premium path, tested once per release. For connected sites, give each customer a pull token for a private registry and a release channel (stable, previous).
3. **Customer IT runs it, so we ship tooling, not just code.**
   - A **pre-flight check** script (CPU, RAM, disk, ports, DNS, Docker version, time sync, outbound access).
   - A guided **install** that provisions the catalog, one tenant and the first admin.
   - **Upgrade and rollback** scripts that back up first, run migrations, and verify health.
   - **Backup and restore** scripts with a documented restore test.
   - A **support bundle** command that collects versions, health, logs and config with secrets removed, so a customer can send it to EZOFIS safely.
   - A deep health endpoint and a short troubleshooting guide.
4. **Single-tenant by default, multi-tenant by switch.** The installer creates exactly one tenant and turns off self-service tenant signup. Multi-tenant is enabled by configuration (and a licence flag) for the rare customer who needs several companies. The same code path serves both, so there is no fork. Test both in CI.
5. **AI: provider profiles, per installation.** The agents already use LiteLLM with custom endpoints and per-tenant settings, so this is configuration and documentation, not a rewrite:
   - **Profile A, bring-your-own key:** OpenAI, Azure OpenAI, Anthropic or Google. Keys are stored as secrets on the customer's server. Document exactly which data is sent to the provider.
   - **Profile B, local model:** any OpenAI-compatible server (for example vLLM or Ollama) on the customer's hardware. Publish a **tested model list**, a hardware sizing guide (GPU memory, RAM), and the results of the repo's eval harness (`python -m app.evals.run`) per supported model so quality is known before a customer buys hardware.
   - **Profile C, AI off:** every AI feature degrades cleanly with no errors.
   - **Embedding dimension is a real constraint.** The pgvector column has a fixed size (1536 for `text-embedding-3-small`). Local embedding models usually have a different size. Decide the embedding dimension **at install time** (parameterised migration) and document that changing it later means re-embedding all documents.
6. **No outbound surprises on-prem.** The web app currently references PostHog analytics, Google and Microsoft sign-in, and a browser-side Gemini key. All third-party calls must be switchable off by configuration, and the browser must never hold an LLM key. This is also needed for air-gapped sites.
7. **Identity.** EZOFIS sign-in must work with no external provider. Add an optional OIDC connection so a customer can use their own identity provider (Entra ID, Okta, Keycloak). LDAP or SAML only if a customer requires it.
8. **Versions and support.** Customer IT upgrades on its own schedule. Support the current and the previous minor release, publish a compatibility matrix (app, API, agents, database schema), and make every migration safe to run twice and tested from the previous version.

**Remaining open questions:**
6. Contractual upgrade and support commitments for on-prem (versions supported, response times).
7. What real or customer-like data the V6 pilot holds today.
8. How many V5 customers must migrate, and the date V5 must be retired.
9. How on-prem licensing is enforced (expiry, tenant count, feature flags), and whether licence checks must work offline.
10. Which languages and sizes of sites to support first, and whether the first on-prem customer is already identified. A real first customer is the best way to test this design.

### 12.11 Answers to questions 6 to 10 and what they change (31 Oct 2026)

| # | Question | Answer |
|---|---|---|
| 6 | On-prem upgrade and support commitments | Annual subscription covers **support and updates**. **Upgrades are sold as a separate upgrade package.** |
| 7 | Real data in the V6 pilot | **Demo data only.** |
| 8 | V5 customers to migrate, V5 retirement date | **Fewer than 10 customers.** V5 in Azure retires **27 Feb 2027** (assumed: 27 February 2027; to confirm). |
| 9 | On-prem licensing | Today a **DLL holds the licence and its details**, and the app behaves accordingly. |
| 10 | First on-prem customer | **Not identified.** Requests are frequent; a few proposals are out; unknown who signs first. |

**Consequences**

1. **Versioning must match the commercial model.** Use semantic versions: `6.MINOR.PATCH` releases are **updates** (included in the subscription); a new major version (`7.0`) is an **upgrade package** (sold). The licence carries two entitlements: an **updates-until date** (subscription end) and the **highest major version** the customer may run. Registry pull tokens expire with the subscription so a lapsed customer cannot pull new updates. Whether the product keeps running after a subscription ends is a business decision (see 12.13).
2. **Pilot data is demo-only, so the V6 environment can be rebuilt, not migrated.** Build the new demo and prod environments from code, seed a demo tenant with a script, switch sales to the new demo environment, and switch off the old `cloud.ezofis.com` pilot afterwards. No data-migration risk for V6 itself.
3. **The V5 retirement date sets the critical path.** From 31 Oct 2026 to 27 Feb 2027 is about **17 weeks**. With fewer than 10 customers the migration is a customer-by-customer project run by a named person, not an automated mass move. The timeline is in 12.12.
4. **Licensing: replace the DLL with a signed licence file** (ADR-0004, proposed). A DLL can be decompiled and is .NET-only, but the agents are Python. A signed file works for every service, is checked offline, and is easy for sales to generate.
5. **On-prem: build the architecture now, build the kit when a customer signs.** No customer exists yet, so do the cheap, necessary parts now (cloud-neutral interfaces, versioned migrations, release tags, licence file) and build the full install kit as a thin vertical slice, proved by one internal install on a clean VM. Sales should use the readiness statement in 12.14 in proposals until then.

### 12.12 Timeline to V5 retirement (27 Feb 2027)

| Weeks (dates) | Focus | Output |
|---|---|---|
| 1–2 (to 14 Nov) | **Safety and decisions.** Create the GitHub organization and push the new repo. Rotate credentials, make public repos private. Request Azure OpenAI quota. Create the two subscriptions. Run the **scoped V6 scan** and the V5-overlap check. Write the V5 customer list with data volumes and what each uses. Confirm the licence model. | Repo live, foundation ready to build |
| 3–6 (to 12 Dec) | **Foundation.** Bicep for staging and demo. Strengthened CI. Start the **.NET 8 to .NET 10 upgrade** (.NET 8 support ends Nov 2026). Assess the V5 to V6 import tooling and run a **dry-run migration of one sanitized V5 customer**. Switch sales to the new demo environment. | Staging and demo running from code; first dry-run result |
| 7–9 (to 2 Jan) | **Production build.** Prod environment, backups with a tested restore, monitoring and alerts, on-call, runbooks, load and acceptance tests. Holiday change freeze around 24 Dec–2 Jan. | Prod ready; go/no-go review |
| 10–15 (to mid Feb) | **Customer waves.** Two pilot customers first, then groups of 2 to 3. Each: pre-checks, import, customer verification, go-live, hypercare, per-tenant rollback. | All customers on V6 |
| 16–17 (to 27 Feb) | **Stabilise and retire V5.** V5 read-only, final backups with agreed retention, then switch off V5 resources. Repoint `app.ezofis.com` if V5 customers' URLs need it. | V5 retired |

Risks to the date: the V5 to V6 import tooling may need more work than assumed (assess in weeks 1 to 6); a customer may need more time or custom configuration; Azure OpenAI quota can take days; the .NET upgrade may uncover problems. **Protect the date** by deferring non-critical items: the OCR/viewer move to a VM, OpenAPI contracts for every endpoint, and the full on-prem kit move after 27 Feb unless the first on-prem customer signs sooner. Keep the .NET upgrade, safe deploys, backups and monitoring in scope.

### 12.13 Licensing design (summary; full text in ADR-0004)
- **A signed licence file** (for example a JSON Web Signature) mounted into the containers. The product embeds EZOFIS's **public key** and checks the signature **offline**, so air-gapped sites work.
- **Contents:** customer name and ID, licence ID, issue date, **updates-until date**, **highest major version**, **maximum tenants** (1 by default), **maximum users**, **enabled modules and AI features**, deployment type, and an installation ID.
- **Behaviour:** the API reads the licence at startup and on change, exposes the entitlements to the web app and the agents, and blocks features that are not licensed. A banner warns 60 days before the updates-until date.
- **After the subscription ends** (business decision needed): option A, the product keeps running at the last installed version and simply gets no more updates (typical for maintenance subscriptions); option B, it switches to read-only after a grace period. Recommend A, with a clear message.
- **Signing key** is kept offline or in a locked-down Key Vault with two named holders, never in the repo. A small internal tool (a script in `tools/licence/`) issues licences.
- **Limits of this approach:** a signed file stops editing but not a determined customer patching the code. Back it with the contract and an audit right.
- **Reuse:** ask engineering how the V5 licence DLL is structured (fields, who generates it) so sales can keep a familiar process and the new fields map from the old.

### 12.14 On-prem readiness statement (for proposals until a kit exists)
Say: Linux container deployment (Docker Compose); Windows servers via a Linux VM; single-tenant by default; PostgreSQL and Redis included; AI via the customer's own API keys or a local OpenAI-compatible model on the customer's hardware, or AI features off; updates included in the annual subscription; major upgrades sold separately; installation and upgrade performed by the customer's IT with EZOFIS support. **Do not yet promise:** air-gapped installs, SAP/HANA connectivity on-prem, a specific local model's quality, Kubernetes, or a go-live date. Those need the checks listed in 12.10 and a reference install.

### 12.15 Open questions after this round
1. Confirm the retirement date is **27 February 2027**.
2. After a subscription ends, should the product keep running (recommended) or go read-only?
3. How does the V5 licence DLL work (fields, generation, where it is checked)?
4. Are any V5 customers already on-prem, and if so will they also move to V6 on-prem by 27 Feb?
5. For each V5 customer: data volume (documents, workflows, forms), integrations used, and whether they need a custom configuration.
6. Who is the named owner of the V5 to V6 migration project, and who owns each customer relationship during their wave?

### 12.16 Clarifications on V5 (31 Oct 2026). These supersede 12.11 to 12.15 where they differ

New facts:
- **Many V5 customers are on-prem.** They stay on V5 unless they choose to move to V6 on-prem or V6 cloud. V5 on-prem is **not** part of the 27 Feb 2027 deadline.
- V5 on-prem customers who do not move will keep getting **V5 support for a couple more years**.
- **V5 cloud customers: fewer than 10.** All of them move to **V6 cloud by 27 Feb 2027**, then V5 cloud in Azure retires.
- **When an on-prem subscription ends, the product stops running.**

**What changes**

1. **Scope of the deadline.** The 27 Feb project is V5 **cloud** to V6 **cloud**, fewer than 10 customers. The timeline in 12.12 stands for that scope only. V5 on-prem is a separate, undated sales and support track.
2. **Check what V5 on-prem customers still call in Azure before retiring anything.** V5 cloud resources in Azure may also serve V5 on-prem customers (licence checks, update downloads, support or customer portals, mail relays, AI endpoints, `trial.ezofis.com`, `eztapi.ezofis.com`, and the sites V6 itself still proxies to). Add a **dependency check** to the V5-overlap scan: for each Azure resource planned for retirement, record "who calls this, including on-prem sites". Do not switch anything off on 27 Feb until that list is signed off. Keep V5 backups with an agreed retention period.
3. **V5 support for two or more years needs the V5 source and build pipeline kept safe.** The V5 code and build tools were not part of this review. Ask where they live and apply minimum hygiene: access control, backups, a documented build, and secret scanning. Keep them out of the V6 repo.
4. **V5 on-prem to V6 is an upgrade package, so the import tooling must run on-prem as well as in the cloud.** The data-import code in `services/agents/app/data_import` and the legacy sync in the API need to be assessed for running against an on-prem V5 database and file store, with no dependence on Azure. This turns the migration tool into a sellable product feature. Add it to the on-prem kit scope (after 27 Feb), and design it now to avoid cloud-only assumptions.
5. **Licence behaviour is decided: the product stops when the subscription ends.** Update ADR-0004 accordingly. One expiry date replaces the earlier "updates-until" idea for on-prem. Proposed safeguards (confirm with sales and legal):
   - **Renewal path that works offline:** a new licence file can be installed without internet.
   - **Warnings** from 60 days before expiry, in the admin area and by email.
   - **Short grace period** (suggested 14 to 30 days) with a banner, so a late payment does not stop a customer's work overnight.
   - **After expiry:** sign-in is blocked for normal users. A licence page and a **data export** stay available to administrators so a customer is never locked out of their own data. Decide this with legal; it affects contracts and goodwill.
   - **Clock tampering:** store the last-seen time and compare it with the system clock, so moving the clock back does not extend the licence. This stops casual attempts only.
   - **Registry access** still ends with the subscription, so updates stop as well.
   - **Cloud tenants** are not affected by this file; they follow the billing model.
6. **No change to the V5 on-prem customers' day-to-day.** V5 on-prem sites keep their current licence DLL and update process.

**Revised open questions**
1. Confirm the date: **27 February 2027** for the V5 cloud to V6 cloud move.
2. Confirm the licence expiry behaviour in item 5: grace period length, whether administrators can still export data, and who approves a renewal exception.
3. How does the V5 licence DLL work (fields, generation, where it is checked)?
4. For each V5 cloud customer: data volume, integrations used, any custom configuration.
5. Who owns the V5 cloud to V6 cloud migration, and who owns each customer relationship during its wave?
6. Where do the V5 source code and build pipeline live, and who maintains them for the next two years?
7. Which Azure resources do V5 on-prem customers depend on (licence, updates, portals, AI endpoints)?

### 12.17 Answers to the open questions (31 Oct 2026)

| Question | Answer | Effect |
|---|---|---|
| Retirement date | **27 February 2027** (confirmed) | Fixed deadline for V5 cloud to V6 cloud |
| Licence grace period | **30 days** | Written into ADR-0004 |
| Who approves a licence exception | **Seth** | Written into ADR-0004; needs a backup approver (see below) |
| Admin data export after expiry | Not answered | Still a recommendation; decide with legal |
| How the V5 licence DLL works | **Unknown.** The DLL idea was an example from past experience; a better design is welcome | ADR-0004 (signed licence file) is accepted as the V6 design |
| V5 cloud customer data, integrations, custom setups | **Small data volumes. Integrations and custom setups are already working and tested in V6** | Migration risk is low; keep a per-customer verification checklist and one dry run |
| Who owns the migration and each customer relationship | **Sales team and support team** | Needs one named accountable person (see below) |
| V5 source code and build pipeline | In a **separate repo**, maintained by the team as before. Not a concern for this plan | Out of scope; risk accepted by the product owner |
| Azure resources V5 on-prem customers depend on | **None** | The V5 on-prem dependency check in 12.16 item 2 is closed (a quick confirmation during the Azure scan is still cheap) |

### 12.18 What these answers leave open

1. **V6 still depends on V5 cloud hosts, and they disappear on 27 Feb.** The V6 web container's nginx config proxies to V5 hosts: `/v5-api/` to `eztapi.ezofis.com`, `/v5/` and `/v5app/` to `trial.ezofis.com`, and the classic viewer and tool apps (`PDFViewer`, `docsviewer`, `DocsEditor`, `DocsMerge`, `v5viewer`, `EZPORTAL`) to `trial.ezofis.com`. The code also has a V5 gateway option and a legacy transaction sync. **Before 27 Feb, each of these must be removed, replaced by a V6 feature, or re-hosted.** Make this a tracked work item with an owner: list every V5 dependency from the nginx config, the `VITE_*V5*` settings and the API's legacy sync, decide per item (remove, replace, re-host), and test with V5 cloud switched off in staging.
2. **Two teams do not make an owner.** Name one accountable person for the migration (for example a project manager or the support lead) with a sales contact and a support contact for each customer. Every customer needs a migration date, a verification sign-off and a rollback decision recorded.
3. **Licence exception approver has a single point of failure.** Name a second approver who can act when Seth is unavailable, and record every exception (customer, reason, new date, approver) in the licence tool.
4. **Data export after expiry** is still undecided. Recommendation stands: administrators keep access to a licence page and a data export after the 30-day grace period ends, so no customer is locked out of their own data. Confirm with legal before the first on-prem contract.

### 12.19 Plan adjustments

| Item | Change |
|---|---|
| V5 cloud migration risk | Lowered. Keep one dry run (a sanitized copy of the most complex customer), then migrate customers in small waves with per-customer sign-off. |
| Azure scan | Keep the V5-overlap check, but its goal is now only "what V6 shares with V5 cloud", plus a quick confirmation that nothing V5 on-prem uses is hosted in Azure. |
| Weeks 3 to 9 | Add **"Remove or replace V6's dependencies on V5 cloud"** (12.18 item 1) next to the foundation work. |
| ADR-0004 | Status: accepted. Grace period 30 days. Exception approver Seth, with a named backup. |
| V5 repo | Not changed or reviewed. Untouched by this plan. |

### 12.20 Owners and data access after expiry (31 Oct 2026)

**Decided**
- **Migration owner:** Arun is the single accountable owner of the V5 cloud to V6 cloud migration. Each customer still needs a named sales contact and a named support contact, recorded in the migration tracker.
- **Backup licence-exception approver:** Arun (Seth is the primary approver). Both are recorded in ADR-0004. Every exception is logged: customer, reason, new date, approver.
- **Data access after the grace period:** agreed. Administrators keep a licence page and a data export. In addition, EZOFIS support has a way to recover a customer's data.

**Design for data access after expiry (added to ADR-0004)**

| Who | What they can do after the 30-day grace period |
|---|---|
| Normal users | Cannot sign in. They see a plain message that the subscription has ended and who to contact. |
| Customer administrators | Sign in to a restricted area: the licence page (see status, install a renewed licence file) and **Export my data**. Nothing else. |
| EZOFIS support | Can authorise a **recovery grant** (below), for example when the customer's administrators are unavailable or the export fails. |

**Export my data:** one action produces a package with a manifest: a PostgreSQL dump of the catalog and tenant databases, the stored files, and a checksum list, in documented formats. A command-line version does the same without the web app, so it still works if the app will not start. Test an export-and-restore on every release.

**Support recovery grant.** Do **not** add a hidden master password or a code backdoor. Use the same signed-file mechanism as the licence:
- Support requests a grant for one installation. The grant is a **signed recovery licence** bound to that installation ID, with a short validity (suggest 7 days), a defined scope (**read and export only**), and the support person's name.
- **Approval:** Seth or Arun approves each grant. The customer's written consent (an email is enough) is attached to the record.
- The product shows a visible "recovery mode" banner while a grant is active and writes every action to the audit log. The log is exportable to the customer.
- The signing key is the same one used for licences, with the same custody rules, so no extra secrets exist.
- Grants cannot turn the product back on for normal use. Only a renewed licence does that.

**Open before the first on-prem contract:** have legal review the contract wording for post-expiry data access and the recovery grant (including who owns the data, how long EZOFIS keeps recovery ability, and customer consent), and confirm the 30-day grace and 7-day grant values.

**Updated owner list**

| Role | Person |
|---|---|
| V5 cloud to V6 cloud migration owner | Arun |
| Licence exception approver (primary / backup) | Seth / Arun |
| Customer relationship per wave | Sales contact + support contact per customer, named in the tracker |

### 12.21 V5 dependency trace (31 Oct 2026)
The full trace is in `docs/devops/V5-DEPENDENCIES.md`. Summary:

- **Only the web app, the office viewer and one API service reach V5 cloud hosts.** Mobile, agents and OCR do not.
- **The biggest risk is document preview (D1).** The V6 web app swaps its own origin for `trial.ezofis.com` to open the classic PDF and Office viewers. When V5 cloud retires, preview breaks on every V6 host unless a V6 viewer replaces it or the classic viewer files are re-hosted in V6.
- The classic portal and sign-in (D2) and the V5 API gateway (D3) are removable once V5 cloud customers have moved.
- The connector OAuth fallback through `ezcloudauth` (D4) must be verified and removed, and provider redirect URIs may need to move.
- The office viewer defaults to `trial.ezofis.com` (D6), and the API can proxy workflow transactions to V5 if `LegacyV5:WorkflowTransactionUrl` is set (D7); the live setting is not yet checked.
- Hard-coded customer hostnames in the sign-in code (D5) need to become configuration, which on-prem installs need anyway.
- A CI check that bans the four V5 hostnames keeps the dependency from coming back.

---

## 13. Local Linux failover server on Tailscale (added 31 Oct 2026)

Input from the product owner: a **local on-prem Linux server, on a Tailscale network, will be kept as a failover and backup for the Azure production environment.**

This is a disaster-recovery target for EZOFIS's own cloud, not a customer on-prem install. It uses the same containers and bundle as customer on-prem, so the work overlaps (13.4). Treat it as a design proposal until RPO and RTO targets are agreed.

### 13.1 Build it in stages
| Stage | What it gives | Typical RPO / RTO | Work |
|---|---|---|---|
| **1. Backup copy** | Nightly copies of the databases and files land on the local server, and a restore is tested monthly | RPO about 24 h; RTO hours to a day | Scheduled `pg_dump` (or WAL archive) plus file sync over Tailscale; a restore script; a monthly restore drill |
| **2. Warm standby** | The full container stack runs locally with continuously replicated data, but receives no users | RPO minutes; RTO about 30 to 60 min | Logical replication of each database; file replication; Compose stack; migrations applied to both sides; runbook |
| **3. Automated failover** (optional) | Health checks and DNS switch automatically | RTO minutes | Only if the business case needs it. Adds split-brain risk, so default to a manual, rehearsed switch |

RPO is how much data can be lost; RTO is how long recovery may take. **Targets to be agreed with the business.** Start with Stage 1: it is cheap, needs little code change, and covers the worst case (losing Azure data).

### 13.2 What gets copied and how
| Item | Method | Note |
|---|---|---|
| PostgreSQL catalog, tenant databases, agents database | Stage 1: scheduled dump or base backup plus WAL. Stage 2: **logical replication** (the Azure managed server can publish, but cannot feed a physical replica outside Azure) | Logical replication does not copy schema changes, so every schema change must be applied to both sides. This is a strong reason for versioned migrations |
| Files in Azure Blob | Scheduled sync (for example `azcopy` or `rclone`) to local disk or MinIO | The code only speaks Azure Blob today. For a running standby, add the storage interface from the on-prem work (13.4) |
| Redis | Start empty on failover | Holds caches, sessions and rate-limit counters. Users sign in again |
| Hangfire jobs | Stored in the database. **Standby keeps its Hangfire server off** until failover | Two Hangfire servers on one schema would process jobs twice |
| Secrets and keys | Copy the same JWT signing key and settings into the local secret store, encrypted | Tokens stay valid after failover |
| AI calls | Azure OpenAI over the internet, or a local model if configured | Failover needs outbound internet unless a local model is set up |
| Container images | Pull from the registry (GHCR) to the local server, with an offline copy kept on disk | Same images as Azure |

### 13.3 Network and access
- **Tailscale is a private network.** Use it for replication, backups, administration and monitoring between Azure and the local server. To reach the private-only Postgres (`ezv6psql`), run a **Tailscale subnet router** (a small VM) inside the Azure VNet and allow only the needed ports with Tailscale ACLs.
- **Serving users needs a public path.** Tailscale alone only reaches machines on your tailnet. Options: a public IP with port forwarding and a reverse proxy (Caddy), a Cloudflare Tunnel, or Tailscale Funnel (check its current limits and terms before relying on it for production traffic). Pick one in design review.
- **Failover switch:** keep a low DNS TTL on `app.ezofis.com` (or the V6 hostname). The failover is a DNS change (or a front-door change) plus a short checklist.
- **TLS certificates** for the failover hostname, ready in advance (for example Let's Encrypt using a DNS challenge).
- **Sign-in:** add the failover hostname to Entra ID, Auth0 and Google redirect URIs ahead of time, and to webhook and integration allow-lists (SAP, QuickBooks, WatchFox, email ingest).

### 13.4 Prerequisites in the code (shared with customer on-prem)
Storage interface with a local-disk or MinIO option; versioned database migrations; every Azure-only dependency behind a configuration switch; the full Compose stack, installer, backup and restore scripts; a standby mode (Hangfire server off, ensure-schema middleware off, read-only guard if replicating). **This server is the ideal first reference install for the on-prem kit.**

### 13.5 Risks and limits
- **One local server is a single point of failure.** Power, internet, hardware and physical security all matter. Add UPS power, disk mirroring (RAID), a second internet line if possible, and off-site backups of the backups.
- **Capacity:** size it for the real load (fewer than 10 cloud customers plus demos is small), and test with a load run.
- **Untested standbys fail.** Drill a failover and a fail-back at least quarterly, and after major releases. Record how long it took.
- **Split brain:** never let two environments accept writes at once. Make the switch one-way, with a written decision owner (Seth, backup Arun).
- **Customer data on a local server:** check customer contracts and privacy rules before copying their data out of Azure. Encrypt the disks (for example LUKS), restrict physical access, apply Tailscale ACLs, and patch automatically.
- **Version drift:** the standby must run the same release as production. Deploy it from the same tag in the same pipeline.
- **Monitoring:** alert when replication lags, a backup fails, the restore drill is overdue, or the standby falls behind.

### 13.6 Failover and fail-back outline (to become a runbook)
1. Decide to fail over (Seth or Arun). Announce.
2. Stop writes in Azure if it is reachable. Confirm replication has caught up, or note the data-loss point.
3. Promote the standby databases, start the Hangfire server and the application containers.
4. Switch DNS or the front door. Run the smoke test.
5. Watch logs and support channels. Communicate to customers.
6. **Fail-back:** repair Azure, copy data back, switch DNS, and re-establish replication in the original direction.

### 13.7 Questions to settle
1. Target RPO and RTO, and who decides when to fail over.
2. Where is the server (office or data centre), its CPU, RAM, disks and internet bandwidth, and is there a static public IP?
3. Is Tailscale already in use at EZOFIS (admin, ACLs, who owns the tailnet)?
4. Must the failover serve customers publicly, or only staff?
5. Do customer contracts allow a copy of their data outside Azure?
6. Should an Azure-side backup also exist (geo-redundant database backups), in case the local server is lost too?

### 13.8 Sequencing
This is **not on the critical path to 27 Feb 2027**. Do Stage 1 (backup copy and restore test) once the new production exists, about January 2027. Do Stage 2 after V5 retirement together with the on-prem kit, using this server as the first reference install. Stage 3 only if the business needs it.

### 13.9 Answers and decisions for the failover server (31 Oct 2026)

| Question | Answer |
|---|---|
| Recovery targets | **24 hours** (read as: lose at most 24 h of data, back in service within 24 h; confirm that both are meant) |
| Server | Dell PowerEdge R740, dual Xeon (44 cores total), 64 GB RAM, 1 TB SSD, 3 external GPUs with models already running, on Seth's Tailscale network. A separate storage server is planned |
| Internet | 1 Gbps, **no static public IP** |
| Tailscale owner | Seth |
| Must it serve customers publicly | **Yes** |
| Customer data outside Azure | Only as an **opt-in option in the contract** (for backup, recovery and failover), not by default |
| Azure geo-redundant backups | **Yes** |

**Decisions that follow**

1. **A 24-hour target is met by Stage 1.** Nightly backups copied to the local server, a prepared container stack, and a rehearsed restore are enough. **Stage 2 (warm standby with replication) is deferred**, and revisited only if a customer or contract needs less than 24 hours.
2. **Two protection tiers.**
   - **Tier A, every customer:** geo-redundant backups inside Azure (database backups in the paired region, storage with geo-redundancy). Enable them **when the servers and storage accounts are created**, because some of these options can only be set at creation (check the current Azure documentation). They go into the Bicep code from day one.
   - **Tier B, opt-in customers only:** an extra encrypted copy on the EZOFIS failover server. **At failover, only Tier B customers are served from the local server.** Other customers wait for Azure to recover, or are restored from the Azure geo-redundant backup.
3. **Opt-in must be enforced in the data, not just in the contract.**
   - Add a per-tenant flag in the catalog, for example `offsite_backup_enabled`, with who consented, when, and the contract reference.
   - The backup job copies only flagged tenants' databases and files. Each tenant already has its own database, which makes this practical.
   - **The shared databases are the hard part.** The catalog database (all tenants' registry) and the agents database (documents, chunks, memories, audit rows for all tenants) hold more than one tenant. Check whether their rows carry a tenant ID and can be exported per tenant. If not, either export only flagged rows, or rebuild the agents data on the failover from the tenants' own files.
   - Deleting a customer's copy on request or at contract end, with a record, must be a documented, tested step.
   - Ask legal to write the clause: what is copied, where it is stored, who can access it, how long, and how it is deleted.
4. **Public access with no static IP.** Do not depend on Azure for the failover path, because the failover is for when Azure is down. Options to decide in design review:
   - **Cloudflare Tunnel** (or a similar outbound tunnel): no open ports, works with a changing IP. Traffic is decrypted at the provider, so check that against customer contracts.
   - **A small relay server with a fixed public IP at another provider** (not Azure), proxying to the local server over Tailscale. You control the traffic; it costs a little and is one more thing to patch.
   - **Dynamic DNS plus port forwarding:** check the ISP does not block ports 80 and 443 or use carrier-grade NAT. The least robust.
   - **Tailscale Funnel:** check its current limits and terms before using it for production.
   - Keep the DNS for the public hostname somewhere that stays up if Azure is down, with a low TTL.
5. **The server is shared with GPU model serving.** The existing GPU workloads and a failover stack will compete for the 64 GB of RAM and CPU. Run the failover stack in its own resource-limited containers or a VM, test the two together under load, and plan to move one of them when the storage server arrives. Local models on those GPUs can also serve as the **local AI profile** for the failover, but answers will differ from Azure OpenAI, so test quality first.
6. **Storage:** 1 TB is the limit for backups plus customer files. Size it from the real data volume in Azure (measure it in the Azure scan). Use mirrored disks (RAID) or ZFS, and follow the rule of three copies: production, local failover, and an off-site or storage-server copy. Encrypt the disks and the backup files.
7. **Tailscale ownership:** Seth owns it. Add Arun as a second admin, turn on multi-factor sign-in for the tailnet, use ACL tags so the Azure relay and the failover server can reach only what they need, set key expiry and device approval, and keep the audit log.
8. **Reliability of a single site:** a server on an office or home-grade connection depends on power and an ISP. Add a UPS, remote management (iDRAC), automatic restarts, and a monitored uptime check from outside. Dual power supplies and a second connection are worth considering if customers rely on it.

**Updated stage plan**

| Stage | Status |
|---|---|
| 1. Backup copy and restore drill | **Go.** Starts after the new production exists (about January 2027) |
| 2. Warm standby | Deferred; reconsider if a contract needs under 24 hours |
| 3. Automatic failover | Not planned |
| Azure geo-redundant backups (Tier A) | **Go.** Part of the foundation build |

**Open questions**
1. Confirm 24 hours means both data loss (RPO) and downtime (RTO).
2. How large are the databases and files in Azure today, per customer?
3. Are the 1 TB SSD disks mirrored, and is there a UPS and a second power supply?
4. Does the ISP provide a public IPv4 address (not carrier-grade NAT), and what is its uptime history?
5. Who hosts the DNS for the V6 hostname?
6. Which public-access option do you prefer (tunnel, relay, or port forwarding)?
7. Which customers would be offered the opt-in first, and who drafts the contract clause?

### 13.10 Recovery targets, relay and hardware (31 Oct 2026). Supersedes 13.1 and 13.9 where they differ

**Answers**
- Recovery targets: **data loss up to 24 hours (RPO), downtime up to 2 hours (RTO)**.
- Data size: less than 1 TB (to confirm whether that is per customer or in total).
- Disks mirrored; UPS present; **one power supply only**.
- No public IP from the ISP. Preferred: a small relay VM outside Azure with Tailscale on it. Vercel was suggested (see 13.10.3).
- DNS for the V6 hostname is managed by Seth and Arun.
- The opt-in contract clause is drafted by Seth and sales. No customer has chosen it yet.

**13.10.1 Is a 2-hour downtime target realistic?**
Yes, but not with Stage 1 as first written (backup copy plus a restore when needed). A cold restore of a database that may be hundreds of gigabytes takes many hours. What can reach 2 hours:

| Approach | Typical downtime | Realistic for 2 h? | Cost and complexity |
|---|---|---|---|
| Cold restore from backup | Hours to a day, depends on size | **No**, unless the data is small (tens of GB) | Lowest |
| **Nightly restore into a ready standby** (the "Stage 1.5" below) | 30 to 90 min including DNS and checks | **Yes**, and it matches the 24 h data-loss target | Medium: needs about 2.5 times the data size in disk and a nightly job |
| Continuous logical replication (Stage 2) | 15 to 60 min | Yes | Highest: schema changes must be applied on both sides |

**Recommendation: Stage 1.5, nightly restore into a standby database.** The backup lands on the local server, is restored into a standby Postgres every night, and the application containers are installed and pre-pulled but stopped. Failover is: start the services, switch traffic, smoke test. Move to replication (Stage 2) only if the nightly restore window or the data volume makes it impractical.

What the 2 hours must also include: **detection** (an alert to Seth and Arun by phone within minutes), **the decision** (Seth, backup Arun), **traffic switch** (low DNS TTL, 60 to 300 seconds), and **smoke tests**. If nobody is reachable at 3 am, the target fails regardless of technology. Define who is on call. **Run a timed drill within the first month and after each major release; the drill result is the real answer.** I cannot promise 2 hours before a drill.

Disk rule: usable disk of at least **2.5 times the data size** (live standby copy, latest backup, growth). With under 1 TB of data and a 1 TB mirrored SSD, that does not fit if the data is large. **Measure the real size first** (it may be far smaller than 1 TB). Bring the planned storage server forward if it is large.

**13.10.2 Hardware gaps**
- Add a **second power supply** (the R740 normally has two slots; check the model and a free slot). A single supply is a single point of failure for a server that must meet a 2-hour target.
- Keep remote management (iDRAC) reachable over Tailscale, and set the server to power back on after an outage.
- The server also runs GPU models: set CPU and memory limits for the failover containers and test them together.

**13.10.3 Public access, explained, and why not Vercel**
The failover server has no fixed public address, and it must be reachable by customers even if Azure is down. Users need something with a public, fixed address in front of it.

**Vercel is not suitable for this.** As far as I know, Vercel runs web apps and short-lived serverless functions. It does not offer an always-on virtual machine you can install Tailscale on and leave running as a relay. Its short-lived sandboxes are not a durable relay. Check Vercel's current products before ruling it out for good. Vercel could still host a **status or maintenance page**.

| Option | How it works | Pros | Cons |
|---|---|---|---|
| **A. Relay VM at another provider** (recommended) | A small Linux VM with a fixed public IP, outside Azure, runs Tailscale. It forwards port 443 straight through (TCP passthrough) over Tailscale to your server, where the web server holds the TLS certificate | You control everything; the relay never sees customer data in plain text; independent of Azure; a few dollars to about ten dollars per month (check current prices) | One more machine to patch and monitor; adds a network hop |
| **B. Cloudflare Tunnel** | Your server makes an outbound connection to Cloudflare; Cloudflare receives user traffic and sends it down the tunnel | No VM to run; no open ports; free tier exists | Traffic is decrypted at Cloudflare, so check this against customer contracts and privacy terms; adds a third-party dependency |
| C. Dynamic DNS + port forwarding | Your router forwards ports 80 and 443 to the server | Cheapest | Does not work without a public IP from the ISP (you have none), is fragile, and exposes your site network |
| D. Tailscale Funnel | Tailscale publishes a service on a public Tailscale hostname | Easy | Limits on ports, hostnames and traffic; check current terms before using it for production |

**Option A design:**
- Provider: any small VM with a fixed IP at a provider other than Azure (for example Hetzner, DigitalOcean, Vultr, Linode, AWS Lightsail; pick a region near your customers, and compare prices and terms yourself).
- On the VM: Tailscale (tagged, no admin rights on the tailnet), a TCP forwarder (HAProxy or nginx `stream`) for port 443, a firewall allowing only 443 (and 80 if needed), SSH only over Tailscale, automatic security updates.
- On the server: Caddy terminates TLS with certificates issued by DNS challenge, so the relay never needs them.
- DNS: a provider with an API and low TTL, **not hosted in Azure DNS**. Keep a second relay VM image ready to start if the first fails.
- Normal operation: DNS points at Azure. Failover: change the DNS record to the relay's IP. Fail-back: change it back.

**13.10.4 Updated stage plan**

| Stage | Status |
|---|---|
| 1. Backup copy and restore drill | Go (January 2027) |
| **1.5. Nightly restore into a ready standby** | **Go.** Needed to meet the 2-hour target |
| 2. Continuous replication | Only if 1.5 proves impractical |
| 3. Automatic failover | Not planned |
| Azure geo-redundant backups | Go, in the Azure foundation |

**13.10.5 Open items**
1. Is "under 1 TB" per customer or in total, and what is the real size today?
2. Confirm option A (relay VM) and pick the provider and region; decide the DNS host.
3. Order the second power supply, and confirm whether the storage server should come first.
4. Name who is on call and how alerts reach them (phone, not just email).
5. Draft the opt-in contract clause (Seth and sales), including what is copied, where, who has access, retention, and deletion.
6. Schedule the first timed failover drill.

### 13.11 Relay region decision (31 Oct 2026)

Inputs: the R740 is in **Canada**; most opt-in customers will be in **Canada and India**.

**Decision: put the relay in Canada, not in Europe or Malaysia.** With TCP passthrough the relay does not shorten the connection for far-away users, so the total path is user to relay to server. A relay next to the server adds almost nothing on the second hop. Indian users cross the world to reach the server either way, and a relay in Canada does not make that worse. A relay in Europe or Malaysia would add a pointless detour for Canadian users.

| Choice | Provider and region (verify availability and prices) |
|---|---|
| **Primary relay** | A small VM with a fixed IP at a non-Azure provider **in Canada**: for example DigitalOcean, Linode (Akamai) or Vultr in Toronto, AWS Lightsail or EC2 in Montreal (`ca-central-1`), or OVHcloud near Montreal. Pick a city **different from the server's** if possible, so one local network or power event does not take out both |
| **Backup path** | A pre-configured **Cloudflare Tunnel** (no region, no VM), used only if the relay fails and contracts allow third-party TLS termination; or a second relay at another provider |
| **DNS** | A provider outside Azure with an API and low TTL (for example Cloudflare DNS in DNS-only mode), managed by Seth and Arun |

**Independence check:** a different company and network from Azure matters more than a different country. Keep container images stored offline on the R740, because the registry (GHCR) may itself run on Azure (not verified).

**Legal check:** opt-in copies of Indian customers' data would be stored in Canada, and Canadian customers' data stays in Canada. Have legal confirm the contract wording and the transfer rules for each customer's country before offering the option.

**Still needed:** the city of the R740 (to choose the nearest relay city), and a final provider choice by Seth.

---

## 14. Undersea cable cuts and regional connectivity loss (31 Oct 2026)

Input from the product owner: a whole Azure outage is very unlikely, but an **undersea cable cut** that disrupts services between regions is a realistic scenario. This section looks at the platform from that angle.

### 14.1 What a cable cut does
- Azure and the servers stay up. What breaks is the **path between two places**: users in one country cannot reach servers in another, or traffic is rerouted over longer routes with higher delay and packet loss. Repairs can take days to weeks. Some routes (for example through the Red Sea and Strait of Malacca) have been hit before, and India's cable landing points are concentrated; check current cable maps and recent incident reports.
- It usually degrades service (slow pages, timeouts, failed uploads) before it fully cuts it.

### 14.2 What the local Canada failover server does and does not cover
| Failure | Canada failover server | Azure geo-redundant backups |
|---|---|---|
| Azure region or service outage | Helps (opt-in customers) | Helps (all customers, slower restore) |
| Loss of Azure data | Helps (opt-in customers) | Helps |
| **Cable cut between India and Canada or the US** | **Does not help Indian users**: the path from India to Canada crosses the same oceans | Does not help |
| Cable cut that isolates India from the rest of the world | Does not help Indian users | Does not help |

Only putting **a working copy of the service close to each group of users** helps in a cable event.

### 14.3 Where the platform crosses oceans today (from hostnames in the code; verify in the Azure scan)
- The production-style database server's public name suggests **South India**; OCR and the office viewer are in **South India**.
- Azure OpenAI is used from **South India** and **East US**; a self-hosted Qwen model endpoint is in **Canada Central**.
- Other cross-border services: Microsoft Entra ID and Auth0 (global), GitHub and its container registry, PostHog analytics (US), Google Gemini called from the browser.

A user in Canada whose request needs the database in India, or an AI call to East US from India, depends on a long path in the middle of every request. A cable event breaks those requests even though every server is up.

### 14.4 Design principle: regional cells
Each region (Canada, India) runs a **cell** that can serve its own customers alone: its own web, API and agents, its own database and files, and its own AI endpoint. A thin **global layer outside Azure** handles DNS, routing, a status page and monitoring from several regions.
- No **synchronous** call between cells inside a user request.
- A tenant has a **home region** (a flag in the catalog), chosen when the customer is created; this also supports data-residency promises.
- Only **asynchronous** copies cross the ocean: backups for opted-in customers and shared reference data.
- Each cell keeps what it needs to run without help: container images in a regional registry or stored locally, a regional AI endpoint or a local model, its own secrets.

### 14.5 What to do, in order of effort
| When | Action |
|---|---|
| **Now, no cost** | List every call that crosses an ocean (in the Azure scan and from the code). Add **synthetic checks from Canada, India and Europe** so a partial outage is noticed. Host the **status page** outside Azure. Serve the static web assets from a CDN so pages still load from the nearest edge. Make the web app show a clear message and retry on timeouts, and queue uploads |
| **In the new foundation** | Add a **region parameter** in the Bicep code so a cell can be built in Canada and in India from the same files. Add a **home-region flag** per tenant in the catalog. Use a regional AI endpoint per cell. Keep container images in a regional registry or a local copy, so a deploy or failover never needs to cross an ocean |
| **After launch, if the business case is clear** | Build the **second cell** (India), with its own backup and standby. Give opted-in customers a backup copy inside their own region as well as the Canada copy |

### 14.6 What cannot be solved
A user on the wrong side of a cut cannot reach a server on the other side, whatever we do. The only fixes are moving the service closer to that user and accepting **degraded operation** while the cut lasts. Offline tolerance in the mobile app and honest communication on the status page matter most in that case.

### 14.7 Questions
1. In which region will each customer's production run? Today's pilot appears to mix India and Canada.
2. Do Indian customers need their data kept in India?
3. Which AI endpoints does each region need, and may Indian cells use a local model?
4. How long can customers tolerate degraded service during a cable event (for example 24, 72 hours)?
5. Is a second cell worth building before or after V5 retirement? (Recommended: after.)

### 14.8 Sequencing
Not on the critical path to 27 Feb 2027. Do the dependency map during the Azure scan, and put the region parameter and home-region flag into the foundation code now because they cost almost nothing. Build a second cell only after launch.

---

## 15. Single Azure region in Canada, 2-hour tolerance (31 Oct 2026). Simplifies sections 11 and 14

Input from the product owner: **all clients will access the Azure production only from Canada, and clients can tolerate 2 hours of downtime.** (To confirm: that the users, not only the data, are in Canada. See 15.5.)

### 15.1 Decisions
1. **One production region: Canada.** Primary **Canada Central** (Toronto). Disaster-recovery partner **Canada East** (Quebec City), which is also Canada Central's Azure paired region, so geo-redundant backups stay inside Canada. Region codes in names: `cac`, `cae` (replaces `sin` and `eus` in 11.4).
2. **The "India cell" in section 14 is not needed now.** Keep the region setting in the Bicep code and the tenant home-region flag (both cost almost nothing) so a second cell can be added later.
3. **Move V6's remaining India and East US resources into Canada** in the new foundation: the database server (public name suggests South India), OCR and the office viewer (South India), and the Azure OpenAI deployments (South India and East US; the Qwen endpoint is already in Canada Central). Canada to the US is overland, so a US AI endpoint is an acceptable fallback; undersea cables only matter for anything left in India.
4. **A cable cut becomes a low risk for Canadian users reaching Canadian servers.** It matters only for resources left in India, for users outside Canada, and for dependencies on services hosted overseas.
5. **The 2-hour tolerance is the platform recovery target** for any single incident, to be written into customer terms with a clear definition (see 15.4).

### 15.2 What protects against what (target: back within 2 hours)
| Event | Protection | Expected recovery |
|---|---|---|
| Bad deploy or crash | Rollback to the previous image tag (`rollback.yml`) | Minutes |
| One data centre (zone) fails in Canada Central | **Zone-redundant** database, cache and app tier where Azure offers it (verify per service) | Minutes, automatic |
| Whole Canada Central region fails | Option 1: **cross-region replica in Canada East**, promoted on failure (meets 2 h). Option 2: geo-restore from geo-redundant backups (can take hours for a large database). Opted-in customers also have the local R740 | Option 1 under 2 h; option 2 likely over 2 h |
| Azure-wide or identity outage | R740 and relay for opted-in customers; EZOFIS sign-in (not Microsoft sign-in) | Under 2 h with a rehearsed runbook |
| Local R740 site lost | Azure remains primary | None for customers |
| Cable cut | Everything in Canada, users in Canada: little effect. Customers outside Canada are affected | n/a |

**Choice to make:** a cross-region replica costs a second database server and standby capacity. If whole-region loss is accepted to take longer than 2 hours for customers who did not opt in, use geo-restore and zone redundancy only. If 2 hours must hold even then, pay for the replica. Zone redundancy and availability depend on the Azure region and service; **verify service by service that Canada Central and Canada East offer what is needed** (zones, Azure OpenAI models, Redis, App Service, database replicas, GPU if any).

### 15.3 Effect on earlier sections
- 11.3 and 11.4: use Canada Central and Canada East; drop India and East US from the region list.
- 12.12 and 12.17: Indian V5 cloud customers are moved into the Canada production. Check where their users are (15.5).
- 13: the R740 and the relay are also in Canada, so all failover paths stay in-country.
- 14: regional cells are deferred; keep the checks, the CDN for static assets, the off-Azure status page, and the in-Canada dependency list.

### 15.4 Write down what "2 hours" means
- 2 hours **per incident**, or an annual or monthly availability promise (for example 99.9 percent a month is about 43 minutes)?
- Measured from detection or from the start of the fault?
- Which events (excluding force majeure and customer-side faults)?
- Is it a target or a contractual commitment with credits?
Legal and sales should write the wording; engineering supplies what is achievable from the drills.

### 15.5 Questions
1. Do the users of every customer, including those moving from V5 cloud, sit in Canada? If some are in India or elsewhere, they cross the oceans to reach Canada and are exposed to cable events.
2. Is the 2-hour tolerance per incident for all events, or only for regional failures?
3. Should whole-region loss meet 2 hours for every customer (replica) or only for opted-in customers (R740)?
4. Does any customer require data to stay in a specific country other than Canada?

---

## 16. Users in four countries, tolerance for all events, replica in India later (31 Oct 2026). Refines section 15

**Answers**
- Users sit in **Canada, India, Malaysia and Dubai** (UAE).
- The 2-hour tolerance applies to **all events**.
- A whole-region loss must meet 2 hours **only for opted-in customers (R740)**.
- **No customer needs data kept outside Canada.**
- Plan: **start with the local backup server in Canada, add a replica in India later.**

### 16.1 What this means: the 2-hour promise cannot hold for every event with Canada-only hosting
Users in India, Malaysia and Dubai reach the Canadian servers across oceans. A cable cut on their route can last days, and no recovery action in Canada fixes their path.

| Event | Canada users | India, Malaysia, Dubai users |
|---|---|---|
| Bad deploy | 2 h met (rollback) | 2 h met |
| One data centre (zone) fails | 2 h met (zone redundancy) | 2 h met |
| Whole Canada region fails | 2 h for **opted-in** customers (R740); others restored from backup, longer | Same |
| Azure-wide or identity outage | 2 h for opted-in customers (R740 and relay) | Same |
| R740 or relay lost | No customer impact | No customer impact |
| **Cable cut on the user's route to Canada** | Not affected | **No 2-hour guarantee** until an in-region copy exists. Edge routing can help only if an alternate path exists |

So "all events" can be met for Canadian users and for most events everywhere, but **not for cable events affecting users outside Canada until the India replica exists**, and only partly then (see 16.3). Do not promise it without careful wording (16.5).

### 16.2 Do now, cheap: make the Canada service better for distant users
- **Edge acceleration in front of Canada.** A global edge network with points of presence near Mumbai or Chennai, Kuala Lumpur or Singapore and Dubai ends the user's connection nearby and carries the traffic over a persistent, optimised link to Canada. It cuts page-load times, and can reroute around a failing path if another one exists. Options: Azure Front Door or Cloudflare (verify points of presence and prices). The edge decrypts traffic, so check the privacy terms; for opted-in customers decide whether this is acceptable.
- Serve the static web files from the edge, so the app shell loads locally even when the path to Canada is slow.
- **Measure first:** run synthetic tests from India, Malaysia and Dubai against the Canada environment (load time, failure rate) before and after, and track them continuously.
- Make the web and mobile apps tolerant of slow links: clear error messages, retries, queued uploads.

### 16.3 The India replica, later
- **Purpose:** keep service for India and nearby users when the route to Canada fails, and give a second recovery copy.
- **Form:** start as a **warm standby** (database copy kept current, application ready, promoted by a DNS or edge switch), then become a real **second cell** if traffic justifies it (tenant home-region flag, own AI endpoint).
- **It may also serve Malaysia and Dubai better than Canada does**, because they are closer to India. Cable routes differ, so check each route before assuming.
- **Data rules:** copying Canadian customers' data to India needs the same opt-in contract clause as the R740 copy, plus legal review of cross-border transfer rules for each customer's country. Customers who need Canada-only storage must not be copied.
- **Where:** an Azure region in India, or a non-Azure provider in India (see the independence points in section 13). Decide after the first drills.

### 16.4 Updated sequence
| When | Work |
|---|---|
| Now to 27 Feb 2027 | Canada production; geo-redundant backups; zone redundancy; Stage 1.5 on the R740 with relay; synthetic tests from the three foreign countries; edge acceleration trial |
| After V5 retirement | Timed failover drills; opt-in contract clause live; reassess the India replica using the measured data |
| Later | India warm standby, then a second cell if needed |

### 16.5 Contract and sales wording to settle
- Customers outside Canada: what is promised for connectivity between their country and Canada? Most providers measure availability at the provider's own network edge and exclude third-party carriers. Have legal decide the wording, and tell sales not to promise "2 hours for all events" for cable events until the India replica and edge routing are proven.
- Whether opt-in includes India copies as a separate choice.

### 16.6 Questions
1. How many customers and users are in India, Malaysia and Dubai, and which are most critical?
2. For those customers, what has been promised or contracted about availability?
3. After a cable cut, would customers accept a degraded mode (read-only, slower, delayed uploads) for longer than 2 hours?
4. Should the India replica be inside Azure or at another provider?
5. Is edge acceleration acceptable for all traffic, or only for non-sensitive paths?

---

## 17. Customers outside Canada, degraded mode, edge routing and the India server (31 Oct 2026). Refines sections 13, 15 and 16

**Answers**
- **5 customers** are in India, Malaysia and Dubai. **None is critical.** **No availability has been promised** to them.
- After a cable cut they **would accept a degraded mode** (read-only, slower, delayed uploads) for longer than 2 hours.
- India replica: **a local server like the Dell R740, in an office in India, on Tailscale**, with **another provider for DNS and routing**.
- **Edge acceleration is acceptable for all traffic.**

### 17.1 What changes
1. **The 2-hour target can now be met honestly.** Cable cuts are handled by **degraded read-only service**, not by a 2-hour recovery. Every other event keeps the 2-hour target from section 15. Write this into customer terms: "2 hours for recoverable platform events; degraded service during third-party network failures."
2. **No pressure on the India server.** With 5 non-critical customers and no promises, it is a later improvement, not a launch need.
3. **Edge acceleration is accepted, so Cloudflare is now an acceptable single front door** (section 13.10.3 option B). One provider can supply DNS, a proxy and the tunnels to both the Canada R740 and the India server. This removes the need for a relay VM, which stays as an optional cold backup path.
4. **A read-only mode becomes a product requirement.** See 17.3.

### 17.2 Front-door design (proposal)
```
Users in Canada, India, Malaysia, Dubai
        |
 Cloudflare (DNS + proxy + health checks + tunnels)   <- outside Azure
   |-- pool 1 (normal): Azure Canada production
   |-- pool 2 (failover, opted-in customers): Canada R740 over a tunnel
   |-- pool 3 (degraded, opted-in customers outside Canada): India server over a tunnel
```
- Cloudflare terminates the connection near the user and keeps a fast link to the origin, which also helps latency for India, Malaysia and Dubai.
- Each local server opens an **outbound tunnel** to Cloudflare. No open ports and no static IP are needed, which solves the "no public IP" problem at both sites.
- **Health checks and steering:** Canada users go to Azure and fall to the R740; users in Asia and the Middle East go to Azure and fall to the India server (read-only) if the path to Canada is unhealthy. Automatic traffic steering and load balancing are usually paid add-ons (verify the current plans and prices). A manual switch in the DNS or load balancer console is the fallback.
- **Residual risk:** Cloudflare becomes a global dependency of its own. Keep registrar access and a documented way to move name servers or point DNS straight at Azure, keep the relay VM image ready, and accept the small remaining risk because a Cloudflare outage over 2 hours is rare (verify with its status history).
- **Contracts:** list Cloudflare as a sub-processor in the privacy terms, because it sees decrypted traffic.

### 17.3 The India server: a read-only degraded replica
- **Purpose:** during a cable cut between India and Canada, keep opted-in customers able to **view** documents, reports and tasks, and to queue work, instead of seeing nothing.
- **Why read-only:** if both servers accepted writes for the same customer, the data would diverge (split brain), because the customer's users in other countries still write in Canada. Read-only avoids that. **Promotion to full service happens only if Canada is lost**, and then by decision of Seth (backup Arun).
- **Product work needed (engineering):**
  - A **read-only mode** in the API and web app: writes are blocked with a clear message, or queued locally and sent when Canada returns.
  - A **standby mode**: Hangfire server off, ensure-schema middleware off, no outbound integrations that change external systems, no emails.
  - Delayed uploads for the mobile app (queue and retry).
- **Data:** an asynchronous copy of opted-in customers' databases and files, over Tailscale, arriving minutes or hours late (copy lag grows during a cable cut, which is expected). The standby shows how old its data is.
- **Opt-in:** copying data to India needs the same opt-in clause, with a separate choice for the India copy, and legal review of cross-border rules for each customer's country.
- **Hardware and site:** same class of server as the Canada one, in an Indian office. Check: dual power supplies, UPS, mirrored disks, remote management (iDRAC) over Tailscale, a business-grade internet line (and a second if possible), physical security, and who is on site. Offices are less reliable than data centres, which is acceptable for a read-only degraded service.
- **Not a Stage 1 item:** build the Canada R740 first (Stage 1.5), then the India server.

### 17.4 Updated order of work
| When | Work |
|---|---|
| Now to 27 Feb 2027 | Canada production in Azure; zone redundancy; Azure geo-redundant backups; Canada R740 Stage 1.5; Cloudflare in front (DNS, proxy, tunnels); synthetic tests from India, Malaysia and Dubai |
| After V5 retirement | Timed failover drills; opt-in clause live; **read-only mode and standby mode** built and tested |
| Later | India server (read-only replica) for opted-in customers; reassess a full second cell from the measured data |

### 17.5 Questions
1. Is a Cloudflare paid plan acceptable (load balancing and health-based steering), or should the switch be manual at first?
2. Who is on site at the India office, and what are its power and internet like?
3. Which of the 5 non-Canada customers are likely to opt in to a copy?
4. Who owns the Cloudflare account (Seth, with Arun as a second admin), and who holds the registrar login?

---

## 18. Canada-only and government customers: three data-handling groups (31 Oct 2026). Overrides sections 13, 16 and 17 for these customers

**New facts:** some Canadian customers do not want their data to leave Canada, and government customers are unlikely to accept a third party decrypting their traffic.

So **edge acceleration, the R740 copy and the India copy cannot apply to everyone.** Treat customers in three groups, enforced per tenant in the product, not only in contracts.

### 18.1 The groups
| Group | Who | Traffic path | Where data and processing may be |
|---|---|---|---|
| **S: sovereign** | Government customers and Canadian customers who require Canada-only data | **Direct to Azure Canada.** No third-party edge or proxy that decrypts their traffic | **Azure Canada Central and Canada East only.** No R740 copy, no India copy, no AI endpoint outside Canada, no analytics outside Canada |
| **C: standard Canadian** | Other Canadian customers | Edge acceleration allowed; Azure primary; R740 failover if they opt in | Azure Canada, plus the R740 in Canada if they opt in |
| **I: international** | The 5 customers in India, Malaysia and Dubai | Edge acceleration (accepted) | Azure Canada; India read-only copy and Canada R740 copy only if they opt in |

A customer moves between groups only by contract change and a recorded decision (Seth or Arun).

### 18.2 What group S needs
1. **A separate hostname that bypasses the edge**, for example `secure.<domain>`, pointing straight at Azure Canada. Other customers use the normal hostname through the edge.
2. **The product must enforce it, not trust people.** A per-tenant policy in the catalog, for example `data_policy = sovereign`, with these effects in code:
   - The API refuses requests for a sovereign tenant that arrive through the edge hostname.
   - Backup and replication jobs skip the tenant for the R740 and the India server. Only Azure geo-redundant backup to Canada East is allowed.
   - **AI calls for the tenant use a Canadian endpoint** (Azure OpenAI in a Canadian region, if the needed models are offered, or a local model in Canada). Today the code uses endpoints in South India and East US, and the web app can call Google Gemini from the browser; both must be blocked for sovereign tenants.
   - OCR, the office viewer, logs, metrics and analytics for the tenant stay in Canada. No PostHog or other third-party analytics for sovereign tenants.
   - Telemetry in Application Insights is in a Canadian region, with personal data removed.
3. **No failover outside Azure for group S.** If Azure Canada Central fails, recovery uses Azure inside Canada only: zone redundancy, plus a cross-region replica in Canada East if the 2-hour target must hold for them. That replica is an optional paid tier for group S. Write the actual recovery time they get into the contract.
4. **Who may access the data?** Government and Canada-only contracts often restrict **administrator and support access from outside Canada**. EZOFIS support staff in other countries may then not see these tenants' data. Decide the support model (Canadian staff only, or audited just-in-time access with customer approval) and enforce it with access controls and logs.
5. **Third parties:** GitHub, Cloudflare, analytics, and support tools must never receive group S data or traffic. List the sub-processors for each group.

### 18.3 What this changes in the earlier sections
- **Edge acceleration:** applies to groups C and I only. Group S bypasses it.
- **R740 and the India server:** copy only opted-in groups C and I. Group S is never copied.
- **2-hour region-loss recovery:** opted-in C and I use the R740. Group S needs the Canada East replica option, or a longer written recovery time.
- **Cable cuts:** group S users are in Canada, so little effect.
- **Single hostname plan:** now two hostnames (edge and direct), and sign-in redirect addresses must be registered for both.
- **Contract and sales:** government customers will likely need security questionnaires and possibly formal certifications or assessments; ask what the contracts require (for example Canadian hosting only, security assessments, audit rights). Legal and security should check this before any proposal.

### 18.4 Questions
1. How many customers are in each group (S, C, I)? Which government bodies, and what do their contracts say about hosting, administrator access, encryption keys and audit?
2. Do any need customer-managed encryption keys, or Canadian-citizen-only administrators?
3. Can EZOFIS support staff outside Canada access tenant data today? Under which rules should they in future?
4. Are Azure OpenAI models available in Canada for the AI features they use, or should group S use a local model?
5. Should group S get a paid Canada East replica option?
6. Does any existing contract already forbid Azure Front Door or any Microsoft edge service?

### 18.5 Setting up group by group (31 Oct 2026)

Yes, it is possible, in two ways. They can be combined.

| | **Option 1: one platform, per-tenant policy** | **Option 2: separate deployments ("stamps") per group** |
|---|---|---|
| Idea | All customers share one set of servers and databases. A policy flag per tenant controls routing, AI endpoints, copies and analytics | Group S gets its **own complete environment**: own web, API, agents, catalog and databases, Redis, storage, AI endpoint, Key Vault, hostname and admin access |
| Isolation | Logical. Bugs or mistakes in the policy code could expose a tenant to the wrong path | **Physical.** Nothing is shared, so there is far less to prove to an auditor |
| Cost | Lowest | Higher: a second set of fixed costs (database server, cache, app plan), partly offset by smaller sizes |
| Effort | Lower, but every code path must honour the flags (backups, AI, logs, support) | Lower risk in code, more operations: two environments to deploy, patch, monitor and migrate |
| Enforcement in Azure | Application code | **Azure Policy can forbid any region except Canada Central and Canada East** for the sovereign environment, and separate roles control who may administer it |
| Fits | Groups C and I | **Group S (government, Canada-only)** |

**Recommendation:** groups **C and I share one standard environment** with policy flags (Option 1). **Group S gets its own sovereign environment** (Option 2), in its own subscription or at least its own resource groups, built from the same Bicep code with different parameters.

**How a sovereign environment differs (settings, not code forks)**
- Regions limited to Canada Central and Canada East, enforced by policy.
- Hostname `secure.<domain>` straight to Azure, with no third-party edge.
- AI endpoint in Canada (or a local Canadian model); no browser-side AI calls; no third-party analytics.
- Its own backups, with geo-redundant copies only to Canada East; **no R740 or India copy**.
- Its own Key Vault and signing keys, its own logging workspace, its own administrator group (Canadian staff only if the contracts require it).
- Same release tag as the other environments, deployed on its own schedule (for example one release later, so problems show up elsewhere first).

**Testing:** keep one staging environment that can run in "sovereign mode", and run the sovereign checks in CI (no calls to blocked hosts, no edge, no outside-Canada endpoints). Each release is promoted to the sovereign environment only after those checks pass.

**Trade-offs to accept:** two environments to keep patched and monitored, a second set of fixed costs, and a second set of drills. For a handful of government customers this is normally worth it, because the proof of isolation is simple.

**Questions:** how many group S customers are expected in the next year, and what sizes? Does any customer require a dedicated environment of their own (a third kind of group)?

---

## 19. Expected scale and the fourth group: dedicated environments (31 Oct 2026). Extends section 18

**Answers**
- **About 10 new customers next year, average 50 users each** (about 500 users).
- A **fourth group exists: customers who want a dedicated environment of their own.**

### 19.1 What the scale means
500 users is **small**. Load is not the problem, and no special scaling design is needed. The cost drivers are **fixed costs per environment** (database server, cache, app plan, edge, monitoring), and the **operational effort per environment**. So the main design question is how many separate environments to run, not how big each is. Size every environment small and grow by changing a parameter.

### 19.2 The four groups
| Group | Meaning | Environment | Edge | Copies outside Azure |
|---|---|---|---|---|
| **C** standard Canadian | Normal customers | Shared standard environment | Allowed | R740 if opted in |
| **I** international | India, Malaysia, Dubai | Shared standard environment | Allowed | R740 and India if opted in |
| **S** sovereign | Government and Canada-only customers, **sharing one sovereign environment** | Shared sovereign environment, Canada only | **No** | **None** |
| **D** dedicated | One customer alone in its own environment | Own environment | Their choice | Their choice, by contract |

Group D can take **three forms** (to be decided with sales): **D1** a dedicated environment in EZOFIS's Azure (a separate resource group or subscription per customer), **D2** an environment in the **customer's own Azure subscription**, run by EZOFIS or by the customer, **D3** the **customer's own servers** (the on-prem kit from section 12). D2 and D3 use the same release bundle and installer approach.

### 19.3 Running many environments without chaos: "stamps"
A **stamp** is one complete, repeatable environment built from the same Bicep module with its own parameter file. Examples: `std` (groups C and I), `sov` (group S), `ded-<customer>` (each D1 customer).
- One reusable Bicep module for a stamp, one parameter file per stamp in `infra/azure/stamps/`. Adding a customer environment is a new parameter file and a pipeline run, not a manual build.
- Tags on every resource gain two entries: `stamp` and `group`.
- A short **inventory** file in the repo (`infra/stamps.yml`) lists every stamp: group, customer, region, owner, release tag deployed, hostname, backup policy, who may administer it.
- The deploy pipeline uses a **matrix**: one release goes to the standard stamp first, then the sovereign stamp, then dedicated stamps, each with its own approval and maintenance window.
- Monitoring, backups and drills are defined once and applied to every stamp; each stamp has its own dashboard and alerts.
- **Limit** the number of stamps you will run by hand. With 10 customers a year, a few dedicated stamps are manageable; dozens need more automation and a price that covers the effort.

### 19.4 Effect on the plan
| Item | Change |
|---|---|
| Azure foundation (section 11) | Write the Bicep as a reusable **stamp module** from the start. First build `std` (prod, staging, demo, dev). Build `sov` when the first sovereign customer signs, and `ded-*` on demand |
| Naming and tags (11.4, 11.5) | Add `stamp` and `group`; stamp ID in resource names |
| Release process (12.5) | The same release tag is promoted stamp by stamp |
| On-prem kit (section 12) | Covers D3 and shares its code with D2 |
| Timeline to 27 Feb 2027 | Unchanged if the first migrated customers are in groups C and I. Check that no V5 cloud customer belongs to S or D |
| Cost | Mainly fixed costs per stamp. Price group S and D so they cover their stamp, operations and drills |

### 19.5 Questions
1. Which of the V5 cloud customers to migrate (fewer than 10) belong to groups S or D?
2. Which form of group D (D1, D2 or D3) will sales offer, and at what price level?
3. How many sovereign (S) customers are likely, and may they share one sovereign environment?
4. Who owns the stamp inventory and approves a new stamp (suggest Arun, with Seth's sign-off)?

### 18.6 Group C defaults: stored and processed in Canada, edge allowed (31 Oct 2026)

Group C (standard Canadian customers) is **not** a "never leaves Canada" group. That promise belongs to group S. Group C's default is **"stored and processed in Canada, with traffic passing through an edge network"**.

| Item | Group C default | Group S |
|---|---|---|
| Data at rest (databases, files) | **Azure Canada Central** | Azure Canada Central |
| Backups | Azure Canada East; plus the **Canada R740 if the customer opts in** | Azure Canada East only |
| Copies outside Canada | **None** unless the customer opts in to the India copy (rare for C) | None, never |
| Edge (decrypts traffic) | **Allowed.** A Canadian user is normally served by a Canadian edge location, but this is not guaranteed. Only static files are cached. If the provider offers a setting that pins decryption to chosen regions, evaluate it (verify, usually paid) | **Not used** |
| AI calls | **Canadian endpoint or local model in Canada** by default. An endpoint outside Canada only if the customer agrees in writing | Canada only, no exceptions |
| Analytics | Off by default for group C. Product analytics (such as PostHog) only with consent | None |
| Browser-side AI calls (Gemini) | Blocked | Blocked |
| Support access from outside Canada | Allowed with audit logs | Per contract; Canadian staff only or approved just-in-time access |
| Application telemetry and logs | Stored in a Canadian region, personal data removed | Same |
| Hostname | Normal hostname through the edge | `secure.<domain>`, direct to Azure |

**Contract wording to agree with legal (group C):** say "stored and processed in Canada" and that "traffic passes through a content delivery network". Do not say "never leaves Canada". A customer who requires that statement is moved to group S.

**Engineering consequences**
- The per-tenant policy gets a field for AI region (`ca-only`, `ca-or-us-with-consent`), analytics consent, and edge allowed or not. Group C defaults to `ca-only` and no analytics.
- The AI endpoint choice must be resolved per tenant at call time, not set globally. Check how the catalog's tenant LLM configuration (`tenant_llm.py` in the agents) can carry this, and add a test that fails if a `ca-only` tenant would call an endpoint outside Canada.
- Verify that the Azure OpenAI models the agents use are offered in a Canadian region; otherwise group C and S need a local model or a supported equivalent.

**Open items:** confirm group C wording with legal; decide whether a paid region-pinning feature at the edge is worth it for group C.

---

## 20. Moving browser-side AI calls behind the backend without slowing chat (31 Oct 2026)

Decision: the browser-side AI calls (form, workflow, folder and dashboard builders, Ask AI, PII detection in document preview) **cannot simply be blocked**. They move behind the EZOFIS backend, and the user experience must not get slower.

### 20.1 Will a backend path slow the experience?
Not noticeably, if built as a **thin streaming gateway**. Reasons:
- The model's **time to first token** (often hundreds of milliseconds to seconds) and the **token speed** dominate what the user feels. A same-region extra hop usually adds only milliseconds to tens of milliseconds (typical figures; measure).
- Chat feels fast when tokens **stream** to the screen as they are produced. If the backend streams without buffering, the user sees the same live typing as today.
- For users far from Canada, the direct path to a provider could be faster than the path to Canada, but an edge network with an optimised link narrows that gap.

What can make it slower, and how to avoid it:
| Risk | Avoidance |
|---|---|
| Buffering a whole answer before sending it | Server-sent events or WebSocket end to end; nginx `proxy_buffering off`; confirm the edge does not buffer streams; check idle timeouts on long streams |
| The agents' `/chat` pipeline runs **intent classification** (an extra model call) before the main call | Builders get a **dedicated thin endpoint** that skips classification and runs only authentication, policy and logging |
| Heavy guardrail or audit work in the request path | Keep the content filter and rate limit (cheap, one Redis round trip); write audit rows asynchronously |
| Cold starts and slow connections | Keep at least one instance warm; reuse connections to the AI provider (keep-alive, pooling) |
| The AI endpoint and the gateway in different regions | Same region (Canada) for the sovereign and standard groups |
| Large models for every task | A small, fast model for interactive suggestions; a larger model only where quality needs it |

**Targets (to confirm by measurement):** extra latency from the gateway under 100 ms at the 95th percentile within Canada; time to first token and tokens per second no worse than the direct call for Canadian users. Measure both before and after, per feature and per country.

### 20.2 Steps
1. **Quick win, environment level.** The browser AI code already supports a same-origin proxy path (`/qwen-proxy/v1`; the production nginx file I read has no rule for it, so check how production is configured). Add nginx or edge proxy rules that forward to the right model endpoint and **add the key on the server**, with `proxy_buffering off`. This removes the exposed keys, and each stamp's own configuration picks its endpoint (the sovereign stamp points to a Canadian endpoint).
2. **Proper fix: an AI gateway endpoint** in the agents (FastAPI with LiteLLM, which already supports streaming and custom endpoints). It authenticates the user, resolves the tenant's AI policy (region and endpoint per tenant), applies the content filter and rate limit, streams the reply, and writes an audit record asynchronously. No intent classification for builder calls.
3. **Move the web app's calls**, one feature at a time (about eight places), to the gateway, behind a feature flag so any feature can fall back during the transition. Delete the browser-side provider code and the `VITE_*` AI keys when the last feature moves.
4. **Measure** time to first token, tokens per second and error rate per feature, per tenant group and per country, and keep a dashboard and an alert.
5. **Add tests:** a streaming test that fails if the reply arrives in one chunk, and a policy test that fails if a Canada-only tenant would reach an endpoint outside Canada.

### 20.3 Sequencing
Step 1 early (it also removes exposed keys); steps 2 to 4 before onboarding any group S customer or any group C customer who needs Canadian-only AI. Not on the critical path to 27 Feb, unless a migrating customer requires it.

---

## 21. AI processing region by customer group (decided 1 Nov 2026). Refines sections 18.6 and 20

**Decision (Seth):** only **group S** (sovereign: government and Canada-only customers) requires AI requests to be processed in Canada. Groups C and I may use Global Azure OpenAI deployments.

**What this changes**
- Section 18.6 says group C data is "stored and processed in Canada". That stays true for the platform (databases, files, backups, application servers). It does **not** cover model calls: for group C an AI request may be processed by Azure in another region.
- The per-tenant AI policy in section 20 gets three values: `canada-only` (group S), `global` (groups C and I), `off` or `customer-model` (on-prem and any tenant that declines AI).
- Evidence: `docs/devops/AZURE_SCAN_2026-11.md` section 5. In Canada only Canada East offers pay-as-you-go regional models, and the chat model there retires 14 Apr 2027.

| Group | AI deployment | Models | Notes |
|---|---|---|---|
| S | Regional, Canada East, in the S stamp's own Azure OpenAI account | `gpt-4.1-mini` until 14 Apr 2027, embeddings to 2028 | After April 2027 choose: reserved capacity, our own model in Canada, or a newer regional model if one appears |
| C | Global Standard | Current models (`gpt-4.1-mini`, `gpt-5-nano`, `gpt-5.4-nano` and successors) | Contract wording needed (below) |
| I | Global Standard | Same as C | No Canada-only requirement |
| D | Per customer contract | Per contract | D2 and D3 use the customer's own AI |

**Needed before onboarding group C**
1. **Contract and privacy wording** for group C: platform data stays in Canada; AI requests are sent to Microsoft Azure OpenAI and may be processed outside Canada. Legal to review, including sub-processor lists.
2. **Check Microsoft's current terms** for Global deployments: where prompts and outputs are processed, what is stored, and abuse-monitoring settings. I have not verified them here.
3. **Make the policy enforceable in code:** the gateway must refuse a `canada-only` tenant any call to a Global endpoint, and a test must prove it (section 20.2).

**Group S work, which is small in volume (few customers)**
- Decide how many group S customers there are and their expected AI use, then choose between reserved capacity (hourly cost) and a self-hosted model in Canada. The existing GPU box is a candidate but is a single site; an Azure GPU VM in Canada is the alternative.
- Request regional Standard quota in Canada East for the production subscription, for `gpt-4.1-mini` and the embedding models.

**Open items**
1. Number of group S customers and their AI needs.
2. Legal wording for group C (see above).
3. Reserved-capacity price and minimum size from Meridian or Microsoft.
4. Re-check model availability and retirement dates in March 2027.

---

## 22. AI service boundaries: ten-developer work plan (decided 2 Nov 2026). Builds on sections 3, 20 and 21

**Decision (Seth):** do the boundary clean-up now, in parallel, with **no fixed stop date**. Ten developers are available. Each slice must be **releasable on its own**, so an unfinished slice never blocks the V5 migration or cutover.

### 22.1 What the code showed
- The AI service (`services/agents`, about 84,000 lines of Python) holds all AI logic, model access, guardrails and an admin page (`/console`). It is the right place for AI. It is not a thin pass-through.
- **API and AI service call each other in both directions.** The API calls it for summary, insight, dashboard, report, invoice (AP) and FTL features. It calls the API back for workflows, forms, repositories, users, master data and connectors.
- **A hidden, shared-password super-user.** Each customer account gets a user `pilot@ezofis.com` ("AP Agent Pilot", role `TenantUser`) with one shared password. The code gives it **unrestricted access by matching its email address**: `WorkflowSecurityService` and `RepositoriesController` skip permission checks for it, and the Users and Repositories lists hide it. The AP flow logs in as it and puts its token into the AI request (`pilotAccessToken`); the AI service also logs in as it with its own settings (`EZOFIS_LOGIN_*`, `FILE_FETCHER_LOGIN_*`).
- **The AI service reads product databases directly** (catalog and tenant databases) in `data_import`, `packaging_service` and `connector_store`, so two services write the same tables.
- **Some features in the AI service are not AI:** Excel master-file import (`/api/ezDataImport`), Quantics packaging and form-sync (with a hard-coded default tenant ID), PDF generation, and saved-report CRUD. The API has overlapping modules (Reporting).
- Master-file import and packaging are **not part of any V5-to-V6 migration code in this repo** (none exists). If the migration team plans to load V5 data through the Excel import, its URL and behaviour must stay unchanged. Ask Arun.

### 22.2 Target shape
```
Browser -> web nginx -> API (users, data, permissions)  --\
                    \-> AI service (chat, streaming) ----+-> model gateway (per-tenant region policy)
AI service -> API only (service token), never product databases
```
1. Browser never calls a model provider.
2. The AI service reaches product data only through the API.
3. Calls from the AI service use **service tokens**, not a user login.
4. Non-AI features live in the API. AI settings live in the main web app.

### 22.3 Streams (ten developers)
| Stream | People | Work | Done when |
|---|---|---|---|
| A. Contracts | 1 | Export the API and AI service specs to `contracts/`; CI fails on an unexpected change; generate typed clients | Changing an endpoint without updating its spec fails CI |
| B. Service identity | 2 | Replace the pilot login with minted service tokens (22.4) | No password login anywhere in the AI service; no email-based bypass |
| C. AI gateway | 2 | Server-side proxy to hide the browser's keys first, then the full gateway with per-tenant region policy (sections 20 and 21); move about 8 browser call sites | No `VITE_*` model keys; a `canada-only` tenant cannot reach a Global endpoint (tested) |
| D. Data ownership | 3 | Move import, packaging, form-sync, PDF generation and saved reports into the API; stop the AI service reading product databases; keep public URLs and behaviour identical | The AI service holds no product database credentials |
| E. Admin screen | 1 | AI settings (models, prompt packs, per-tenant models) in the main web app under roles; restrict `/console` to the internal network | The standalone console is not publicly reachable |
| F. Tests | 1 | Characterization tests before each move; a full-stack Docker smoke test; later the non-production run | Every moved feature has a test that passed before and after |

### 22.4 Stage 1: service identity (stream B)
- **Today:** a hidden `pilot@ezofis.com` user per tenant, shared password, unrestricted by email match, hidden from lists, and a fresh login for each request.
- **Slice 1a, API (parity, safer):** the API **mints short-lived service tokens** (same signing key, issuer and audience, so the existing sign-in scheme accepts them) with claims `svc=agents`, tenant, an optional acting user, a scope list and an ID. It stops logging in with a password. The unrestricted check moves from "email equals pilot" to "token carries `svc=agents`". The service user row stays for audit and foreign-key parity, but it can no longer sign in with a password. A switch (`ServiceAuth:Mode`) allows rollback to the old behaviour.
- **Slice 1b, AI service:** it uses the token it is handed. For work it starts itself (mail, FTP, progress reporting) it asks the API for a token at a protected internal endpoint with a per-environment key. That endpoint is not reachable from the public domain. The `EZOFIS_LOGIN_*` and `FILE_FETCHER_LOGIN_*` settings are removed.
- **Slice 1c, tighten:** enforce scopes on the endpoints the AI service needs, use pass-through user tokens for browser-initiated chat so actions run as the real person, and remove the service user row once audit and foreign keys allow.
- **Tests:** a service token is accepted only with a valid signature and not after expiry; it cannot be minted without the internal key; the pilot email grants nothing once the flag is on; the agents flows work without any password.

### 22.5 Rules
1. **Tests before moves.** Pin down current behaviour, then change it.
2. **Same URLs and behaviour** for the browser, Hangfire and any migration route.
3. **Small pull requests** with an independent reviewer.
4. **No stop date**, but nothing may be left half-done on `main`: each slice ships behind a switch or is complete.
5. Verify on the non-production environment before production.

### 22.6 Open items
1. Ask Arun how V5 data will be loaded (Excel import or other tooling).
2. Which agents-started flows (mail, FTP, WatchFox, progress reporting) run without a user, and what scopes they need.
3. Remove the hard-coded default tenant ID from packaging.
4. After slice 1c: remove the hidden service user row and the email-based special cases.

### 22.7 Retiring the hidden pilot user: dependency map and stages (added 2 Nov 2026)
Each customer account holds a hidden user `pilot@ezofis.com` ("AP Agent Pilot"). Service tokens (stage 1) remove the **need to log in** as it. Removing the **row** is a separate, larger change because the platform still uses it in several places.

**What depends on the row (checked in the code)**
| Where | What it does with the pilot user | What replaces it |
|---|---|---|
| `WorkflowSecurityService`, `RepositorySecurityService`, `RepositoriesController` | Unrestricted access by matching the email | The signed `svc=agents` claim (done). The email match is now **one shared switch**, `ServiceAuth:AllowPilotEmailBypass` |
| `FtlAgentPipelineService` | Writes the AI's move comments with the pilot user's id as the author ("AI Agent") | A system actor id, and a way to show "AI Agent" for it |
| `RunWatchFoxEnquiryJob` | Finds the pilot user by email to use as the job's actor | The system actor |
| `TenantPilotTokenService` and provisioning | Ensures the row; its id is the `sub` of every service token | The system actor id |
| `TenantSignupService` | Creates the row at signup | Stop creating it |
| `UsersController` (user list) | Hides it by email | Disappears with the row; a marker for rows that remain |
| Catalog user-tenant registry | One entry per tenant for the pilot email, so the old login could list tenants | Remove with the rows |
| Agents' deprecated login (`EZOFIS_LOGIN_*`) | Needs the row and its password | Deleted at rollout step 5 of `AZURE_AGENTS_APP_SETTINGS.md` |

No database foreign key points at the Users table (checked in the scripts and the migrations), so an audit column that holds a non-user id will not violate a constraint. But **authorship is shown by looking the id up**, so every place that displays an author must handle a system actor.

**Stages**
- **2a, done:** one shared decision for the email bypass, honoured by every service, with a start-up warning while it is on.
- **2b, non-production:** set `AllowPilotEmailBypass=false`, run real work (an invoice run, chatbot, connector lookup, file fetch, WatchFox), and fix anything that still relied on the email. Then production.
- **2c, design and build the system actor:** a well-known id (and a marker) so comments and audit show "EZOFIS AI Agent" with no user row. Move `FtlAgentPipelineService`, the WatchFox job and the service token's `sub` to it. Hide by the marker, not by email.
- **2d, remove:** stop creating the row at signup and on first token. For existing tenants, an admin job that first checks what the row authored (re-pointing old records to the system actor so history still reads "AI Agent"), then deletes the row and its registry entry. Remove `TenantPilotUser` settings, the two admin "ensure pilot user" endpoints and the deprecated login code. Each step is its own pull request, tested on non-production first, with a rollback.

**Do not** delete the rows before 2c: comment authorship and the WatchFox job would break.

---

## 23. Customer-built agents, staff screens, and our own AI gateway built on Burgr's decisions (decided 2 Nov 2026). Supersedes parts of sections 20 and 22.3

### 23.1 Decisions (Seth)
1. **Customers build their own agents** in the web app: instructions, rules, skills and **attachments** (rule books, policies, master data). A created agent becomes **a node in the existing workflow builder**, so pipelines are built and managed there. There is no separate customer-facing "invoice pipeline" setting.
2. **Staff use the web app itself**, behind a staff role. There is no separate AI console. A single console that monitors all platform activity (not only AI) may come later.
3. **We build our own AI gateway, and use Burgr for its decisions.** Burgr is a decision service: we send it the request and our preferences, and it returns which model to call, ranked fallbacks, reasons and cost. **It never receives our provider keys, never calls a model and never sees an answer.** We use every feature its API documents (routing, ranked fallbacks, failover policy, pinning, answer checks, our own models, governance screen), and our gateway makes the calls. This gives us the flexibility to use different models for different kinds of inference, including customers' own models and our local models in the tailnet.
4. **"Stage 2" is the proper-gateway step of section 20** (confirmed), not the failover server's Stage 2.

### 23.2 What Burgr offers, from its API guide (https://burgr.ai/#/docs, read 2 Nov 2026), and how we use each
| Burgr feature | What it is | Our use |
|---|---|---|
| **Route decision** `POST /v1/route` | Takes the prompt or messages, optional tool schemas and preferences; returns `chosen`, ranked `fallback`, `alternatives`, `why`, detected `tier` and `use_case`, cost estimate, retirement warnings. About 0.15 s. | Core of the gateway |
| **Preferences** | `goal` (cost, balanced, quality, fastest, custom), `providers`, `vendors`, `models`, `exclude`, `include_private`, `private_only`, `use_my_stack`, `max_cost_per_request`, `expected_output_tokens`, `retirement_buffer_days`, `criteria` (quality, cost and speed weights, `min_score`, `difficulty`, `use_case`, `max_latency_ms`, `min_context_tokens`) | One **profile** per kind of inference (23.5) |
| **Ranked fallbacks and the failover policy** | Burgr gives the ranked list; **our code performs the failover**: 3 tries per model for a temporary error (429, 408, 409, 425, 5xx, timeout), then the next model, at most 4 models, 60 s per call, exponential backoff capped at 8 s. 400, 401, 403 and 404 are not retried. | The gateway's executor (23.4) |
| **When Burgr is unreachable** | Timeout 1.5 s, a circuit breaker (3 failures, then 30 s off), a default model per task, the last pin if there is one | The gateway never depends on Burgr to answer |
| **Pinning** | A task that settles on one model (300 or more requests, 90% the same choice) can be pinned for 6 hours with 2% re-checks, so most calls skip the lookup | Cuts latency and cuts what is sent to Burgr |
| **Smart retry (answer checks)** | Runs in our app: empty, truncated, blocked, refusal, not JSON, missing fields, low confidence, our own validator. Shadow mode first, then enforce. Optional metadata-only reports. | Structured agents (invoice extraction needs JSON keys) |
| **Our own models** | Register open-weights models as provider `private`. **Burgr never connects to them and never stores an address or key**; it records what they are and how they tested. Use `private_only` to keep a request on them. Limits by plan: 3, 10 or 50 models. | The local models in the tailnet |
| **My stack** | The models and providers saved for the organization | Not used per customer (one organization for all of EZOFIS) |
| **Governance screen** | Optional screen of each prompt against 15 concerns (personal data, high stakes, bias, security and others); `allow` or `block`; notifications | Evaluate later; our own personal-data detection stays |
| **Retirement tracking** | Per provider route, refreshed every 12 hours; avoids routes retiring soon | Useful: we already hit one (`gpt-4.1-mini` regional retires 14 Apr 2027) |
| **Limits** | 1,200 calls a minute per organization; plan call quotas; Canadian pricing in CAD | Plan the quota against pinning |

### 23.3 What the code does today (found while reading the guide)
- Burgr is already used as a **routing advisor** (`app/llm/burgr_route.py`): we send the messages and our catalog, it ranks, and the agents call the provider with our keys.
- **Bug, fixed in #73:** the console's **Fastest** and **Custom** settings did not work. We sent `goal: "speed"` (Burgr's name is `fastest`) and sent custom weights at the top level instead of under `criteria`; Burgr silently ignores names it does not know. Verified on Burgr's public demo.
- **What we send:** the **full text of every message**, including document text, goes to Burgr whenever `BURGR_API_KEY` is set. Burgr says it does not keep prompts (usage metadata only), but it is a third party processing customer text. That must be a per-customer decision (23.5).
- **Not used yet:** the ranked fallback list for retries, pinning, answer checks, our own models, `private_only`, `retirement_buffer_days`, `exclude`, `max_cost_per_request`.

### 23.4 Our gateway
```
caller (agent, workflow step, customer agent)
        |  tenant, agent, kind of inference, user or service token
        v
 policy resolver  ->  which models this tenant may use (23.6) and which profile applies (23.5)
        |
        v
 Burgr decision (minimal content, 1.5 s timeout, breaker, pin cache)  -> chosen + ranked fallback + why
        |
        v
 executor: 3 tries per model, up to 4 models, backoff; streaming never buffered
        |         \
        v          v
 our keys     customer's own models and keys      local models over the tailnet
 (Azure OpenAI,     (held by us, encrypted)         (private provider)
  others)
        |
        v
 answer checks (shadow, then enforce) -> audit and credits (tenant, user, agent, model, tokens, cost, Burgr's reasons)
```
- **One entry point** for every model call: the browser's, the agents' and customers' agents'. The browser never reaches a provider (section 20).
- **Burgr down:** use the profile's default model, or the last pin. Never block the request on Burgr.
- **Streaming:** failover applies **before the first token**. After streaming has started we do not switch models.
- **The decision is recorded** with every call (Burgr's `why`, the model used, the fallbacks tried), so staff can see how a customer's traffic was routed.

### 23.5 Profiles: different models for different kinds of inference
A profile is a named set of Burgr preferences for one kind of work. Example starting set (to tune with real traffic):
| Profile | Used by | Goal | Notes |
|---|---|---|---|
| `extract-structured` | invoice and form extraction | quality | answer checks with required JSON keys; shadow, then enforce |
| `summarize` | AI Summary | cost | pin once stable |
| `chat` | chatbot, Ask AI | balanced | streaming; failover before the first token |
| `builder` | AI workflow, form and dashboard builders | balanced | latency matters |
| `embed` and `ocr-assist` | search, OCR clean-up | cost | fixed models, no routing |
| `private-only` | customers and data that must stay on our hardware | cost | `private_only`, no public fallback |

**What we send Burgr, per customer and profile** (data minimisation):
1. **Full prompt** (today's behaviour): only where the customer allows it.
2. **System prompt and a masked, shortened excerpt:** enough to judge difficulty.
3. **System prompt only,** with `criteria.use_case` and `criteria.difficulty` set by us from the profile, so **we** decide the nature of the inference and Burgr does not read the document.
4. **Nothing:** a static route table per profile, no call to Burgr. For **group S** (Canada-only), and wherever a contract forbids a third party.
Pinning makes 3 and 4 the normal path for stable tasks.

### 23.6 Where a customer's models come from
Per tenant, and per agent, in the web app:
| Source | Who holds the key | Through Burgr? |
|---|---|---|
| **EZOFIS defaults** (Azure OpenAI and others) | EZOFIS | Yes, as candidates (`providers`, `models`) |
| **The customer's own models** (their endpoint and key) | **EZOFIS gateway, encrypted per tenant.** The key is never sent to Burgr | No: the customer picks the model. Registering them in Burgr would share them across all EZOFIS customers (one organization) and run into its per-plan limit on own models |
| **EZOFIS local models in the tailnet** | Not needed | Yes, registered once as `private` (name, quality, tool support, context; **no address**) and reached by the gateway over the tailnet |
The region rule (section 21) is applied **before** asking Burgr: a `canada-only` tenant's candidate list contains only regional Canadian deployments or local models.

### 23.7 What we still need to settle with Burgr (the guide does not say)
1. **Where Burgr runs** (region) and its **sub-processors**, for customer contracts.
2. A **service level** and its status page.
3. **Plan sizing:** calls a month for EZOFIS's traffic (with pinning), the 1,200 calls a minute ceiling, and the number of own models we need.
4. Whether a **Canadian-only or dedicated** endpoint exists for group S, or group S uses option 4 of 23.5.
5. Whether the **governance screen** is worth enabling, given it reads the prompt.

### 23.8 Customer-built agents (new product work)
- **Agent definition:** name, instructions, rules, skills, model source (23.6), and the knowledge it may use.
- **Knowledge:** attachments (rule books, policies, master data) stored per tenant, indexed for retrieval (the agents already have a knowledge module), visible only to that tenant's agents.
- **Runs as the signed-in user** when a person starts it, and with a service token when a workflow step starts it (sections 22.4).
- **In the workflow builder:** a new node type that picks one of the tenant's agents.
- **Needed:** API endpoints for agents and files with role checks; a Settings → AI Agents page; the workflow-builder node; the agents service running a tenant's agent (it already supports custom catalog agents); credits, audit, and limits on file size and number.
- **Risks to design for:** instructions hidden in an attachment (prompt injection), one tenant's knowledge leaking to another, runaway cost, and agents that take actions a user could not.

### 23.9 Staff in the web app, and the Admin API (fixed)
Staff screens (model defaults, the model catalog, profiles, per-tenant model choice, Burgr settings and its decision log) live in the web app behind the **platform-staff role**. That role now exists: **PR #72 (merged)** closed a hole where `/api/admin/tenants/*` was open to every customer's own admin, and added the `PlatformStaff` policy (an admin of a configured staff tenant). Setup is in `docs/operations/PLATFORM_STAFF.md`.

### 23.10 Revised streams (section 22.3)
| Stream | Change |
|---|---|
| C. AI gateway | Our own gateway (23.4) with Burgr decisions, profiles and the tenant model sources. First: a thin entry point and the executor with the documented failover policy, using today's models |
| E. Admin screen | Customer agents (23.8) and staff screens (23.9) in the web app |
| G. Platform staff | Done for the Admin API (#72). Staff screens build on it |
| H. Monitoring console | One console for activity across the whole platform. **Started 3 Nov 2026 as the staff console** in the web app (`/staff`): a shell with sections, behind the platform-staff role. First section: AI gateway (overview, settings, decision log). Next sections: activity and error logs, tenants, service health, customer agents, billing |

### 23.11 Open items
1. Burgr's answers to 23.7.
2. Which customers allow their prompts to reach Burgr (23.5 options 1 to 4), and the wording in contracts.
3. The starting profiles and their thresholds, tuned on real traffic (shadow mode first).
4. How customers' own model keys are stored and rotated (encryption, access).
5. Limits for customer agents (files, size, number, credits).
6. Whether group S customers use Burgr at all (option 4 means no).

---

## 24. Lean Azure footprint and one shared companion VM (decided 3 Nov 2026). Refines sections 10 and 19

### 24.1 Decisions (Seth)
*Updated 5 Nov 2026 (section 25): web apps run as sidecar containers, not Docker Compose, and the nonprod VM is already deleted.*

1. **Lean footprint, like Burgr and WatchFox.** Per environment: one resource group in Canada Central holding one Postgres flexible server (B1ms, 32 GB), one App Service plan (B1) with one multi-container web app, one storage account and one Azure OpenAI account. No container registry (images are in GHCR), no Key Vault (secrets are App Settings), no VNet for the app, no managed identity, no Container Apps, no Redis cache (a container), no Application Insights. Template: `infra/azure/lean`. `ezofis-nonprod` was created from it on 3 Nov 2026; `ezofis-prod` is not created yet (production is deployed from CI, not by hand).
2. **One shared companion VM for OCR and the Office viewer (option B).** It lives in the **prod** subscription, runs all day, and nonprod uses it lightly. Each environment has its own OCR API key, its own entry in the VM's firewall and its own entry in the viewer's frame list. Until `ezofis-prod` exists, the nonprod VM (`ezofis-nonprod-vm`, E2as_v7, 2 vCPU, 16 GB, stops nightly) serves nonprod.

### 24.2 What was built and tested (nonprod)
OCR (Tesseract and PaddleOCR) and the Office viewer (Collabora CODE 26.04.5.2.1 plus the WOPI host) run in Docker behind Caddy (`infra/vm`). Tested: a Let's Encrypt certificate; OCR 401 without or with a wrong key and 200 with either environment's key (an empty, missing or partial key never gets in, even if one key is unset); a test image read by both engines; a Word file shown in Collabora **inside a frame on an allowed site**, and blocked on a site that is not listed. Finding from that test: Collabora only lets its own address embed it, so the web apps must be listed; Caddy rewrites the `frame-ancestors` rule from `FRAME_ANCESTORS`.

### 24.3 What it costs (list prices, INR, Canada Central; the real rate is Meridian's, a CSP reseller, and is not visible to us)
| | Per month |
|---|---|
| nonprod stack without the VM (plan B1, Postgres B1ms with 32 GB, disk-free parts) | about 3,000 |
| nonprod VM (E2as_v7), stopped / 8 hours on workdays / always on | about 850 more / about 3,100 more / about 10,100 more |
| shared VM, always on: E2as_v7 (2 vCPU, 16 GB) / D4as_v7 (4 vCPU, 16 GB) | about 10,100 / about 14,900 |

Sharing removes the nonprod VM, which saves about 3,000 to 3,900 a month. The B-series burstable VMs are refused for capacity on this subscription in Canada Central.

### 24.4 Conditions before the shared VM carries production traffic
1. **Real authentication in the viewer host.** Its code says "DEV ONLY": document ids are counters, `/files/<id>/pdf` has no token, and it forgets documents when it restarts. Needs random ids, a token on every route and an API that issues the tokens.
2. **Size for production OCR.** Start at E2as_v7 and measure; D4as_v7 if requests queue (PaddleOCR handles one request at a time per worker). A nonprod load test must not slow production: tell testers, or rate-limit nonprod.
3. **Updates are tested on nonprod first** on a throwaway copy of the VM, since there is no second VM to try them on.
4. **Create it from the template with** `deployVm=true`, `vmAutoShutdown=false`, `vmWebAppOutboundIps` set to both web apps' outbound addresses and `vmAdminSourceIps` set to the admin IPs; then `infra/vm/deploy.sh` with both web app origins. Set each environment's key on its own web app.
5. **Then retire** `ezofis-nonprod-vm` and point nonprod at the shared address.
6. Replace the Debian 11 base image and the Azure Functions host in `services/ocr` (finding 5, section 10.5) as planned; none of this blocks the VM move.

### 24.5 Open
Collabora's CODE build has document and connection limits and is not meant for production; the live licence is unconfirmed. Edge acceleration for Malaysian users applies to the viewer only (OCR is called server to server); decide with the Cloudflare rollout (section 18).

---

## 25. Sidecars, environments and the nonprod pipeline (decided 5 Nov 2026). Supersedes parts of 12.2 and 24

### 25.1 Decisions (Seth)
1. **Sidecar containers from the start.** Azure retires the Docker Compose option of App Service on 31 Mar 2027. Nonprod already runs in sidecar mode (`linuxFxVersion=sitecontainers`): `app` (nginx) is the main container on port 80 and `api` (5000), `agents` (8000) and `redis` (6379) are sidecars reached on `127.0.0.1`. Billing is per plan instance, not per container, so this costs nothing extra (Microsoft's pricing page; sidecars are not mentioned there, so confirm on the first invoice). Prod is built the same way.
2. **Environments.** nonprod = dev/test plus an automatically deployed staging. Prod = **one web app with a staging slot**: deploy to the slot, check it, then swap. Slots need Standard (S1) or higher.
3. **Demo is a tenant inside the prod web app.** There is no separate demo web app or subscription entry. Guard rails needed first: reset only a fixed demo tenant id, credit and rate caps, synthetic data only, and a "demo is down" alert to the sales lead.
4. **Nonprod plan is B2**, one instance (two instances doubled the cost and did not speed up deploys).
5. **Viewer and OCR** are shared on the prod VM `vm-ezofis-prod-cnc-01` for both environments. The old nonprod VM is deleted.

### 25.2 The one rule that caused an outage
In sidecar mode a per-container `environmentVariables` value is read as the **name of an App Setting**. A literal value arrives empty and overrides a same-named App Setting. **All configuration goes in App Settings**, shared by every container. The `APPSETTING_` prefix is reserved. Leftover `sitecontainers` resources keep a Compose-mode app at 503, so delete them before going back to Compose. Test risky changes on a throwaway app on the same plan.

### 25.3 Nonprod pipeline (built)
- Every merge to `main` that comes from a merged PR with a green `CI gate` is built and deployed by `.github/workflows/deploy-nonprod.yml`, then smoke-tested. Direct pushes never deploy. Switch: repository variable `NONPROD_AUTODEPLOY`.
- The deploy identity uses OIDC and can touch only `ezofis-nonprod-app` (Website Contributor). No stored Azure secret.
- The web image serves `/version.txt` (the commit); the smoke test waits until the new commit answers, then checks the agents, the API (a real route, not the fallback page), the front page, the script bundle and the viewer.
- Image builds use a registry cache (`:buildcache` tags). A deploy takes about 2 to 5 minutes (it was 11).
- **Rollback:** run the workflow by hand with an old tag (tick `skip_version_check` for images older than the marker).
- Free GitHub plan: no branch protection, so the deploy gate is the protection. Stay on the free plan for now.

### 25.4 Still to do
Prod stamp on sidecars with an S1+ slot and a swap/rollback test; demo-tenant guard rails; seeded test-tenant script; rotate the GHCR token and the keys printed in chat; Azure OpenAI quota (`gpt-5-nano` retires 11 Dec 2026); V5 quick fixes; viewer authentication and the Collabora CODE licence before customer documents; OCR port 8443 rule for the prod web apps; SMTP settings for web signup; a nonprod budget alert.
