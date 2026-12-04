# Plan: EZOFIS staff manage client agents over MCP

Status: proposal, not built. Revisits decision D12 and gap G-16.

## Why
Most clients will ask EZOFIS to run their agents. The MCP design left staff out of the first release.

## Today
- A staff member added as a user of the client organization, with Agent Builder rights, can create an MCP key there (per the design; not tried with a staff account). The client needs MCP switched on and the person's role needs "Use MCP".
- Nothing marks that person as EZOFIS support. The access does not end by itself, and creating a key does not require two-step sign-in.

## Goal
A client allows EZOFIS support for a limited time. A named staff member manages that client's agents over MCP. The client can see every change and end the access at any moment.

## Approach
Use a **time-limited support membership** in the client organization, not a platform-wide staff key.

| | Support membership (recommended) | Staff key across clients (G-16 as written) |
|---|---|---|
| Permissions, tenant isolation, audit | Existing user path | New path that crosses tenants |
| If a key leaks | One client | Every client that granted access |
| Staff effort | One key and one connection per client | One key, organization chosen per connection |

## How it works
1. **Client grants access.** A Tenant Admin opens Settings > EZOFIS support, picks a duration (default 30 days, at most 90) and a level: *view*, *edit drafts and test*, or *edit and publish*.
2. **EZOFIS assigns a person.** From the Staff console, a named staff member is added to that organization with a support role limited to Agent Builder at the granted level.
3. **Staff creates a key.** Only after two-step sign-in. The key expires no later than the grant.
4. **Staff works over MCP.** One connection per client, named after the client.
5. **Access ends** when the grant expires or the admin withdraws it. The membership is disabled and its keys stop working (within a minute for revocation).

## Rules
- Support identity comes from EZOFIS's staff list and the assignment in the Staff console. An email address in the client's user list is never enough: a client admin could create a user with any address (see `docs/operations/PLATFORM_STAFF.md`).
- Named people only, no shared mailbox.
- The support role has no user management, billing, MCP settings or API keys. Documents and requests are off unless the client adds them, apart from test files staff upload.
- The client sees "EZOFIS support: <name> via MCP" in agent history and MCP activity.
- No `/api/admin/*` route becomes reachable by a key.

## Slices
| # | Work | Size |
|---|---|---|
| 1 | Grant record, expiry job, admin settings page, withdraw | Medium |
| 2 | Support role (Agent Builder only, three levels) and staff assignment in the Staff console | Medium |
| 3 | Key rules: two-step sign-in required, expiry capped at the grant, revoked with it | Small |
| 4 | "EZOFIS support" label in agent audit, MCP activity and web history | Small |
| 5 | Tests (no grant, expired, withdrawn, wrong client, level limits) and an end-to-end run on nonprod | Medium |

Sizes are rough estimates; the code has not been scoped in detail.

## To decide
| Question | Recommendation |
|---|---|
| May support publish live? | Only if the client picks *edit and publish*. The evaluation gate always applies. |
| Does a support member use a paid seat? | No. |
| Longest grant | 90 days, renewable by the client. Managed-service clients get a reminder before it ends. |
| Can EZOFIS ask for access? | Not in the first version; the client starts it. |
| Support from outside Canada | Follow `docs/devops/PLAN.md`: per contract. |

## Until it is built
Add the staff member as a user in the client organization, with only the rights needed. Turn on two-step sign-in for the account, set a short key expiry, and remove the user when the work ends. Enough for the FTL pilot.
