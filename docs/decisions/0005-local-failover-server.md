# ADR-0005: Local Linux server on Tailscale as failover and backup for Azure

Date: 2026-10-31. Status: **accepted for Stage 1** (24-hour recovery target); later stages proposed.

## Context
The product owner will run a local on-prem Linux server on a Tailscale network as a failover and backup for the Azure production environment. It is for EZOFIS's own cloud, not a customer install. It should use the same containers and release bundle as customer on-prem.

## Decision
- Build it in stages: **1. backup copy** with a monthly restore drill, **2. warm standby** with replicated data and a manual, rehearsed switch, **3. automated failover** only if the business needs it.
- Use Tailscale for replication, backups and administration. Serve users through a public path chosen in design review, not through the tailnet.
- Keep the standby on the **same release tag** as production, deployed by the same pipeline.
- Switch is **one-way and manual by default** (decision owner Seth, backup Arun). No two environments accept writes at once.
- The standby doubles as the **first reference install** for the customer on-prem kit.

## Decided after review (31 Oct 2026)
- Target: **24 hours** for data loss and downtime, so **Stage 1** is enough. Warm standby is deferred.
- **Two tiers:** Tier A, every customer, gets Azure geo-redundant backups (set at creation, in Bicep). Tier B, **opt-in by contract**, also gets an encrypted copy on the local server. **Only Tier B customers are served from the local server at failover.**
- Opt-in is enforced in data (a per-tenant flag with consent record) and in the backup job, with a tested deletion step.
- Public access has no static IP, so use a tunnel or a relay outside Azure; keep DNS outside Azure with a low TTL.
- Hardware: Dell R740, 44 cores, 64 GB RAM, 1 TB SSD, 3 GPUs with models running. The failover stack must be resource-limited so it does not disturb the GPU workloads.
- Tailscale owner: Seth, with Arun as a second admin.

## Consequences
- Versioned migrations and the storage interface become prerequisites for Stage 2.
- A failover drill at least quarterly; the result is recorded.
- Customer data copied to the local server needs contract and privacy review, disk encryption and restricted physical access.
- Full detail: `docs/devops/PLAN.md` section 13.
