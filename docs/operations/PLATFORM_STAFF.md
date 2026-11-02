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

## What this does not cover
- It protects `/api/admin/*`. The staff screens planned for the web app (model defaults, the model catalog, per-tenant model choice) will use the same policy (`PlatformStaff`).
- `/hangfire` has its own password and `/swagger` is public by setting; both are separate decisions.
- A test fails the build if a new controller under the admin area, or any `api/admin` route, is added without this policy.

## Rolling back
Reverting the change reopens the hole. If staff are locked out, fix the setting (step 2) instead.
