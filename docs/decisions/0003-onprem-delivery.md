# ADR-0003: On-prem delivery as Linux containers, single-tenant by default

Date: 2026-10-31. Status: accepted (no on-prem customer on V6 yet; review with the first one).

## Context
The same repository must support customer-run on-prem installs after V6 launches. Answers from the product owner: the customer's IT runs it; sites are mostly internet-connected, a few air-gapped; Linux and Windows servers both exist and containers are acceptable; installs are mostly single-tenant, rarely multi-tenant; AI is required, either with the customer's own API keys or a local model.

## Decision
- Ship **Linux containers with Docker Compose** as the one supported install shape. Windows servers use a Linux VM. Helm/Kubernetes only if a customer requires it.
- **Connected-first**; an **offline bundle** is built on every release for air-gapped sites.
- **Single-tenant by default**: the installer creates one tenant and disables self-service signup. Multi-tenant is enabled by configuration and licence flag, using the same code.
- **AI through provider profiles**: bring-your-own key, local OpenAI-compatible model, or AI off. Each supported local model is evaluated with the repo's eval harness and listed.
- **Every Azure-only dependency sits behind an interface and a configuration switch**, and all third-party browser calls (analytics, social sign-in, browser-side LLM keys) are switchable off.
- We ship **operations tooling** with the product: pre-flight check, install, upgrade, rollback, backup, restore, and a support bundle with secrets removed.
- Support the current and previous minor release. Database migrations are versioned and tested from the previous version.

## Consequences
- Versioned releases and versioned migrations become mandatory (see ADR-0002 and `docs/devops/PLAN.md` section 12).
- The embedding dimension is chosen at install time; changing it later means re-embedding documents.
- A native Windows build is not offered; this keeps one support matrix.
- CI gets an on-prem smoke test that starts the stack with no Azure services (MinIO for storage, a local or stub LLM, local sign-in).
- New folders: `infra/onprem/`, `docs/onprem/`, `docs/releases/`.
