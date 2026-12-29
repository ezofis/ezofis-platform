# Platform staff access

Some API routes act **across customers**: `/api/admin/tenants/*` registers a tenant in the catalog, reads tenant records, runs data migrations on a tenant, and runs "ensure pilot user" on one tenant or on all of them. Only EZOFIS staff may call them. A customer's own admin must never reach them.

## The rule
A caller is platform staff when the token was issued by this API itself (`iss` = `PlatformStaff:Issuer`, default `Ezofis`; Entra ID and Auth0 tokens never count), it is not a service token (`svc=agents`), **and** one of these is true:

1. **Named person (preferred).** The email in the token is in **`PlatformStaff:Emails`**. The match is exact and case-insensitive: no domain, wildcard or substring matching, so `mail.ezofis.com` or a lookalike domain never matches. The person does **not** have to be an admin and it does not matter which tenant they signed in to.
2. **Staff tenant (older rule, still works).** The caller is an admin (`Admin`, `TenantAdmin` or `Administrator`) of a tenant listed in **`PlatformStaff:TenantIds`**.

It is **not** based on a role name. Customers can create roles with any name (a role called `PlatformAdmin` in a customer's account gets nothing).

If both lists are empty, **nobody** is staff and `/api/admin/*` is unavailable to everyone. The API logs a warning at start-up when this is the case.

## Setting it up (named people)
1. Set the list on the API as app settings, one entry per person: `PlatformStaff__Emails__0`, `PlatformStaff__Emails__1`, ...
2. Restart the API.
3. Check the start-up log has **no** "Neither PlatformStaff:Emails nor PlatformStaff:TenantIds is set" warning.

Azure example for nonprod (the operator's list; nothing in this repo applies it):

```text
PlatformStaff__Emails__0 = seth@ezofis.com
PlatformStaff__Emails__1 = arun@ezofis.com
PlatformStaff__Emails__2 = arasu@ezofis.com
PlatformStaff__Emails__3 = raja@ezofis.com
PlatformStaff__Emails__4 = admin@ezofis.com
```

## Adding or removing a person
Add or remove their `PlatformStaff__Emails__N` entry and restart the API. Access ends when the restart completes; an existing token of theirs stops working for `/api/admin/*` at that point because the list is checked on every request.

## Audit
When a call is authorised through the email list, the API writes one Information log line (Serilog / Application Insights): `Platform staff access authorised by email list: <email> <method> <path>`. It holds no token or other claims. Calls authorised through the staff tenant do not write this line. A dedicated, tamper-resistant audit trail (database, not logs) is a follow-up.

## Two-step sign-in
**The `amr` claim.** Tokens this API issues record how the person signed in, in the standard `amr` claim (RFC 8176), one claim per value:

| Sign-in | `amr` values |
|---|---|
| Password only (`/auth/ezofis/login`, no two-step on the account) | `pwd` |
| Password, then the second step (`/auth/2fa/complete`, authenticator app or emailed code) | `pwd`, `otp`, `mfa` |
| Anything else this API issues (social sign-in, guest, portal, API key) | none |

Only `mfa` counts as two-step. Entra ID and Auth0 tokens are not issued by us, fail the issuer check, and never count, even if they carry their own `amr`.

**Refresh.** On the mobile app, a refresh token keeps the `amr` of the sign-in it came from (stored in `auth."RefreshToken"."Amr"`, added automatically on first use and in `scripts/postgres/Create-RefreshToken-Table.sql`). A refresh gives the new token the same values, never more: a password-only sign-in is never upgraded to two-step, and refresh tokens issued before this change have no record, so their tokens carry no `amr` and do not count as two-step (the person signs in again once).

**The setting `PlatformStaff:RequireTwoFactor`** (`PlatformStaff__RequireTwoFactor`, default **false**). When `true`, both ways in (the email list and the staff-tenant admin rule) also need `amr` to contain `mfa`. A person who qualifies but signed in without two-step gets **403** with `{"error": "Platform staff access needs two-step verification. Sign in again with two-step verification.", "reason": "two_factor_required"}`, on every staff route including `GET /api/admin/staff/me`, so the console can say why. Someone who would not be staff anyway still gets the ordinary 403.

An account **without two-step verification enabled cannot be staff while this is on**: it can never get an `mfa` token. Turn two-step on for every listed account first.

**Rollout order**
1. Deploy this change. Nothing changes yet (the setting is off).
2. Every listed staff person turns on two-step verification (if not already) and signs in again, so their token carries `mfa`. Check `GET /api/admin/staff/me` still works.
3. Set `PlatformStaff__RequireTwoFactor=true` and restart the API.
4. To roll back, set it to `false` (or remove it) and restart.

This change does not set it anywhere.

## Shared mailboxes
- A **shared mailbox** such as `admin@` weakens the audit trail (the log line says `admin@...`, not which person) and is a bigger target. Give it two-step sign-in, a strong password only the few people who need it know, or replace it with named people.
- **Only list addresses whose account you control.** The email in the token is whatever the user record in the tenant holds. If a customer's tenant admin can create a user with a listed address in their own tenant, that user would pass. Before relying on this for production, make sure those addresses exist only in EZOFIS's own tenant (or that user creation rejects them in other tenants); this is a follow-up too.

## The staff console (web app)
Platform staff get a **Staff console** entry in the sidebar (`/staff`). It appears only when `GET /api/admin/staff/me` succeeds (the web app asks the API; it never checks emails itself), so a listed person sees it in any tenant and a customer's admin never sees it, and every call behind it uses the same `PlatformStaff` policy. The console is one place to control and watch the platform; each section is a page that is listed by the API (`StaffController.Sections`) and registered in `apps/web/src/pages/staff/StaffPage.tsx`.

Sections today:
- **AI gateway**: overview of recent calls, settings that change without a redeploy (routing goal, fallback numbers, our own models, what Burgr may read, pinning, smart retry), and the routing decision log. Needs `AiGateway__AdminKey` on the API and `GATEWAY_ADMIN_KEY` (same value, 24+ characters) on the AI service.

- **Tenants and models**: pick a customer to see each inference point (the 19 built-in agents plus any custom ones), the model and fallback route it uses and where that comes from (set for that point, the customer's default, or the system default), the last call for it, and a **Try a sample with Burgr** dry run. The dry run sends a fixed generic sample (no customer data), calls no model and costs nothing; it shows Burgr's pick, the ranked fallbacks, quality, cost per call and retirement dates. **Use Burgr's pick** saves it, and you can also set the model and two fallbacks by hand, or remove a point's own model. **Agent Builder models** on the same screen gives each Agent Builder agent its own model and says which models the customer's admins may choose (`docs/operations/agent-builder-operator-runbook.md`). The same screen holds the customer's **gateway policy**: smart retry (answer checks), the governance screen, what Burgr may read, our own models, and pins. Each is either "use global" or set for that customer only; the hard lists (`BURGR_NO_CONTENT_TENANTS`, `BURGR_PRIVATE_ONLY_TENANTS`) still win and the screen says so.

Planned sections (one console for activity across the whole platform, plan section 23.10 stream H): activity and error logs, tenants, service health, customer agents, billing and credits.

## What this does not cover
- It protects `/api/admin/*`, including the staff console routes (`/api/admin/staff/*`, `/api/admin/ai-gateway/*`).
- `/hangfire` has its own password and `/swagger` is public by setting; both are separate decisions.
- A test fails the build if a new controller under the admin area, or any `api/admin` route, is added without this policy.

## Rolling back
Reverting the change reopens the hole. If staff are locked out, fix the settings (`PlatformStaff:Emails` / `PlatformStaff:TenantIds`) instead.
