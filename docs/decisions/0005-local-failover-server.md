# ADR-0005: Local Linux server on Tailscale as failover and backup for Azure

Date: 2026-10-31. Status: **proposed** (RPO/RTO targets and hosting details to be agreed).

## Context
The product owner will run a local on-prem Linux server on a Tailscale network as a failover and backup for the Azure production environment. It is for EZOFIS's own cloud, not a customer install. It should use the same containers and release bundle as customer on-prem.

## Decision
- Build it in stages: **1. backup copy** with a monthly restore drill, **2. warm standby** with replicated data and a manual, rehearsed switch, **3. automated failover** only if the business needs it.
- Use Tailscale for replication, backups and administration. Serve users through a public path chosen in design review, not through the tailnet.
- Keep the standby on the **same release tag** as production, deployed by the same pipeline.
- Switch is **one-way and manual by default** (decision owner Seth, backup Arun). No two environments accept writes at once.
- The standby doubles as the **first reference install** for the customer on-prem kit.

## Consequences
- Versioned migrations and the storage interface become prerequisites for Stage 2.
- A failover drill at least quarterly; the result is recorded.
- Customer data copied to the local server needs contract and privacy review, disk encryption and restricted physical access.
- Full detail: `docs/devops/PLAN.md` section 13.
