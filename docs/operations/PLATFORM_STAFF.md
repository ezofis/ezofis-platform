# Platform staff access

Some API routes act **across customers**: `/api/admin/tenants/*` registers a tenant in the catalog, reads tenant records, runs data migrations on a tenant, and runs "ensure pilot user" on one tenant or on all of them. Only EZOFIS staff may call them. A customer's own admin must never reach them.

## The rule
A caller is platform staff when **all** of these are true:
1. The token was issued by this API itself (`iss` = `PlatformStaff:Issuer`, default `Ezofis`). Tokens from Entra ID or Auth0 never count.
2. The caller is an **admin** (`Admin`, `TenantAdmin` or `Administrator`).
3. The token is for a tenant listed in **`PlatformStaff:TenantIds`**. The API sets that tenant itself when someone signs in, and a customer cannot choose it.
4. It is not a service token (`svc=agents`).

It is **not** based on a role name. Customers can create roles with any name (a role called `PlatformAdmin` in a customer's account gets nothing).

If `PlatformStaff:TenantIds` is empty, **nobody** is staff and `/api/admin/*` is unavailable to everyone. The API logs a warning at start-up when this is the case.

## Setting it up
1. Pick (or create) a dedicated **EZOFIS staff tenant**. Do not use a customer tenant.
2. Set its id on the API: `PlatformStaff__TenantIds__0=<staff tenant id>` (add `__1`, `__2` for more).
3. Make each staff member an **admin of that tenant**, and require two-step sign-in for them.
4. Check the start-up log has **no** "PlatformStaff:TenantIds is empty" warning.

**Do this before the first deploy of this change**: until it is set, staff cannot use the admin routes either.

## Adding or removing a staff member
Make them an admin of the staff tenant (or remove that admin role). No setting changes.

## The staff console (web app)
Platform staff get a **Staff console** entry in the sidebar (`/staff`). It appears only when `GET /api/admin/staff/me` succeeds, so a customer's admin never sees it, and every call behind it uses the same `PlatformStaff` policy. The console is one place to control and watch the platform; each section is a page that is listed by the API (`StaffController.Sections`) and registered in `apps/web/src/pages/staff/StaffPage.tsx`.

Sections today:
- **AI gateway**: overview of recent calls, settings that change without a redeploy (routing goal, fallback numbers, our own models, what Burgr may read, pinning, smart retry), and the routing decision log. Needs `AiGateway__AdminKey` on the API and `GATEWAY_ADMIN_KEY` (same value, 24+ characters) on the AI service.

- **Tenants and models**: pick a customer to see each inference point (the 19 built-in agents plus any custom ones), the model and fallback route it uses and where that comes from (set for that point, the customer's default, or the system default), the last call for it, and a **Try a sample with Burgr** dry run. The dry run sends a fixed generic sample (no customer data), calls no model and costs nothing; it shows Burgr's pick, the ranked fallbacks, quality, cost per call and retirement dates. **Use Burgr's pick** saves it, and you can also set the model and two fallbacks by hand, or remove a point's own model. The same screen holds the customer's **gateway policy**: smart retry (answer checks), the governance screen, what Burgr may read, our own models, and pins. Each is either "use global" or set for that customer only; the hard lists (`BURGR_NO_CONTENT_TENANTS`, `BURGR_PRIVATE_ONLY_TENANTS`) still win and the screen says so.

Planned sections (one console for activity across the whole platform, plan section 23.10 stream H): activity and error logs, tenants, service health, customer agents, billing and credits.

## What this does not cover
- It protects `/api/admin/*`, including the staff console routes (`/api/admin/staff/*`, `/api/admin/ai-gateway/*`).
- `/hangfire` has its own password and `/swagger` is public by setting; both are separate decisions.
- A test fails the build if a new controller under the admin area, or any `api/admin` route, is added without this policy.

## Rolling back
Reverting the change reopens the hole. If staff are locked out, fix the setting (step 2) instead.
