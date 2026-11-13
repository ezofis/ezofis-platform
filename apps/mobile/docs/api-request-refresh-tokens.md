# API change request: stay signed in on mobile (refresh tokens)

**For:** API developer (`services/api`). **Asked by:** mobile app, fine-tune item 13 ("don't ask to sign in again after reopening the app").
**Approval:** the platform owner (Seth), because it changes sign-in and adds a tenant table.

## The problem
- `EzofisAuthService` issues a JWT access token that lasts **1 day** (`AccessTokenExpiry = TimeSpan.FromDays(1)`).
- There is no refresh token and no sign-out endpoint.
- The mobile app keeps the session while the token is valid. After a day, every user has to type their password again (plus 2FA, if they use it).

## What we need
A **refresh token** for mobile sign-ins, so the app can quietly get a new access token. The user then stays signed in for up to 30 days of use, and Sign out (or an admin disabling the user) ends it.

### 1. Return a refresh token on mobile sign-in
When the client sends `loggedFrom: "MOBILE"`, add two **optional** fields to the existing `LoginSuccess` response:

```json
{ "userId": "…", "accessToken": "…", "tokenType": "Bearer", "expiresIn": 86400,
  "refreshToken": "<opaque random string>", "refreshExpiresIn": 2592000 }
```

These sign-in paths need it:
- `POST /api/auth/ezofis/login`, which already takes `loggedFrom`.
- `POST /api/auth/2fa/complete`. `loggedFrom` is already kept in `PendingTwoFactorLogin`.
- `POST /api/auth/social/login`. Add an optional `LoggedFrom` to `SocialLoginRequest`; the app will start sending `"MOBILE"`.

The web app sends no `loggedFrom`, or `WEB`, so it gets exactly the same response as today.

### 2. `POST /api/auth/refresh` (anonymous, needs `X-Tenant-Id`)
- **Body:** `{ "refreshToken": "…" }`
- **200:** the same shape as above, with a **new** access token **and a new refresh token**. The old refresh token stops working (rotation).
- **401** `{ "error": "Your session has ended. Sign in again." }` when the token is:
  - unknown, expired or revoked;
  - for a user who is disabled, deleted or moved to another tenant.
- **Reuse detection:** if a refresh token that was already rotated is presented again, revoke every token in that chain (the "family"), because the token was probably copied.

### 3. `POST /api/auth/refresh/revoke` (anonymous, needs `X-Tenant-Id`)
- **Body:** `{ "refreshToken": "…" }`. Always returns **204**, even for unknown tokens.
- The app calls it on Sign out.

### 4. Storage (tenant DB)
New table, for example `auth."RefreshToken"`. Follow the `LoginHistoryStore` pattern (create on first use) and add the SQL in `services/api/scripts/postgres/`.

| Column | Notes |
|---|---|
| `Id` uuid PK | |
| `TenantId`, `UserId` uuid | |
| `TokenHash` text, unique | SHA-256 of the token. **Never store the token itself.** |
| `FamilyId` uuid | same for every token in a rotation chain (reuse detection) |
| `CreatedAtUtc`, `ExpiresAtUtc`, `LastUsedAtUtc` | |
| `RevokedAtUtc` null, `ReplacedById` uuid null | set on rotation, sign-out or reuse |
| `LoggedFrom`, `UserAgent`, `IpAddress` | for the admin view / audit, as in `LoginHistory` |

### 5. Settings (App Settings, options pattern)
| Setting | Default | Meaning |
|---|---|---|
| `EzofisAuth__RefreshTokens__Enabled` | `false` | Off: behaviour stays exactly as today, no new fields, and the endpoints return 404. Turn on in nonprod first. |
| `EzofisAuth__RefreshTokens__SlidingDays` | `30` | each refresh extends the token by this much |
| `EzofisAuth__RefreshTokens__AbsoluteDays` | `90` | hard limit from the first sign-in; after this a full sign-in is needed |

## Security notes
- The refresh token is a 32+ byte random value (base64url), not a JWT. Store only its hash.
- Rotate on every use, and revoke the whole family on reuse.
- Check the user on every refresh. Disabled users and changed tenants fail, so an admin disabling a user signs them out of mobile within at most one access-token lifetime. Consider also shortening the mobile access token, for example to 1 hour, once refresh works.
- Rate-limit `/auth/refresh` like the login endpoints.
- No change to JWT validation, the signing key or the web app.

## What the mobile app will do (separate app PR, after this is on nonprod)
- Store the refresh token in the phone's secure storage (Android Keystore / iOS Keychain), not `localStorage`.
- Before the access token expires, or on a 401, call `/auth/refresh` once, then retry. If that fails, show **Welcome back** (already built in the app's PR ezofis/ezofis-platform#267).
- Call `/auth/refresh/revoke` on Sign out.
- Send `loggedFrom: "MOBILE"` on social sign-in too.

## Contract
Please add the two endpoints and the optional fields to `contracts/`, so the `Contracts in sync` check covers them.
