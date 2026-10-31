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
