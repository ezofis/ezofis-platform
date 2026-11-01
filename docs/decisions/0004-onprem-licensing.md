# ADR-0004: On-prem licensing with a signed licence file

Date: 2026-10-31. Status: **accepted** by the product owner (31 Oct 2026). The V5 licence DLL design is unknown; this design replaces it for V6.

## Context
On-prem customers buy an annual subscription that includes support and updates; major upgrades are sold separately. V5 keeps licence details in a DLL that the app reads. V6 has a .NET API, Python agents and a Node viewer, and some sites are air-gapped, so the licence must be checked offline and by more than one service.

## Decision
- Issue a **signed licence file** (signature checked with an **embedded public key**, offline). Not a DLL.
- Fields: customer, licence ID, issued date, **updates-until date**, **highest major version**, **max tenants**, **max users**, **enabled modules and AI features**, deployment type, installation ID.
- The API owns licence checking and exposes entitlements to the web app and agents. Unlicensed features are blocked with a clear message. A warning banner shows 60 days before expiry.
- Release builds carry a version and a release date. Releases above the licensed major version are not entitled; registry pull tokens expire with the subscription, so updates stop at the same time as the licence.
- The private signing key is held offline or in a locked-down Key Vault with two named holders. A script in `tools/licence/` issues licences. Never in the repo.
- Cloud (SaaS) tenants use the existing billing and subscription model, not this file.

## Behaviour at expiry (decided 31 Oct 2026)
**The product stops running when the subscription ends.** One expiry date applies; the earlier "updates-until" idea is merged into it for on-prem. Proposed safeguards, to confirm with sales and legal: an offline renewal path (install a new licence file), warnings from 60 days before expiry, a **30-day grace period** (decided), exceptions approved by **Seth**, with a named backup approver and every exception recorded in the licence tool, administrator-only access to a licence page and a **data export** after expiry so customers are never locked out of their own data, and a last-seen-time check against clock tampering.

## Access after expiry (decided 31 Oct 2026)
- After the 30-day grace period, normal users cannot sign in. **Customer administrators** keep a restricted area: the licence page and **Export my data** (database dump, files, manifest and checksums; a command-line version also exists).
- **EZOFIS support recovery:** a **signed recovery licence** bound to one installation ID, valid for a short period (suggest 7 days), **read and export only**, naming the support person. Approved by Seth or Arun, with the customer's written consent attached. A visible banner shows while it is active and all actions are audit-logged and exportable to the customer. **No hidden master password or code backdoor.**
- Approvers: Seth (primary), Arun (backup). Every exception and grant is recorded.
- Legal to review the contract wording before the first on-prem contract.

## Consequences
- One mechanism for every service and for air-gapped sites.
- A signed file prevents editing but not code patching; the contract and audit rights cover the rest.
- The licence generator is a small internal tool with its own access control.
