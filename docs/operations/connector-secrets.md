# Connector secrets: encryption at rest

Connector settings live in `dbo."connector"."ConfigJson"` of each tenant database. Secret fields in it (API keys, bearer tokens, passwords, a GCP service-account key, ...) are stored encrypted. This page says what is encrypted, how the key is set, how to rotate it, and how to run the one-time migration for values saved before this existed.

## What is encrypted

| Where | What | How |
|---|---|---|
| `connector.AccessToken`, `RefreshToken` | OAuth tokens | `enc:v1:` (already since the OAuth work) |
| `connector_provider.ClientSecret` (catalog) | OAuth client secret of a provider | `enc:v1:` when written encrypted; plain values still read |
| `connector.ConfigJson`, **secret fields** | see the rules below | `enc:v1:` on every create/update by the API |
| `connector.HanaDatabaseJson` | HANA login incl. password | **still plain** (separate column, read only by the HANA service; open item) |

Stored form: `enc:v1:` + base64(nonce[12] | tag[16] | ciphertext), AES-256-GCM, key `ConnectorSecrets:Key`. A value without the prefix is plain text from before encryption and is read as it is.

### Field rules

One place: `services/api/src/Modules/Workflow/Workflow.Infrastructure/Services/ConnectorSecretRules.cs`. Names are compared ignoring case and `_ - .` and spaces.

- Exact: `apiKey`, `bearerToken`, `token`, `accessToken`, `refreshToken`, `authToken`, `idToken`, `sasToken`, `secret`, `secretKey`, `secretAccessKey`, `clientSecret`, `webhookSecret`, `signingSecret`, `sharedSecret`, `password`, `passphrase`, `privateKey`, `serviceAccountKey`, `connectionString`.
- Ending in: `secret`, `password`, `apiKey`, `privateKey`, `accessToken`, `refreshToken`, `bearerToken` (so `dbPassword`, `hmacSecret`, `vendorApiKey`).
- Not secrets, on purpose: `tokenUrl`, `tokenEndpoint`, `passwordPolicy`, host, bucket, username, port, URLs.
- Nested objects and arrays of objects are walked (`live.bearerToken`).
- Per provider: add an entry to `ConnectorSecretRules.ProviderOverrides` (extra names, excluded names). It is empty today. Do not add an `if` in a reader.

To make another field name a secret for everyone, add it to `ExactNames` or `Suffixes`, and run the migration (below) so the existing values are encrypted too.

## What the browser sees

`GET /api/connector/all`, `POST /api/connector/all`, `GET /api/connector/{id}`, and the responses of create/update return `ConfigJson` with every secret field replaced by `********` (a field with an empty value stays empty). The response also has `secretFieldsSet`: the dotted names of the secret fields that hold a value (never a value). This is additive; older clients ignore it.

A create or update that sends `********` for a secret field, or leaves the field out, keeps the stored value. A new value replaces it; an empty string clears it. So a screen can load a connector, change the host, and save the whole object back without wiping or exposing the secret. Nothing in the web app writes a connector's `configJson` except creating a new storage connector (GCP key typed by the user), so no screen needed changing.

Server-side readers use `IConnectorService.GetByIdForServerAsync` (decrypted); its result must never be returned to a browser.

## Setting the key

One value, set in **every place that reads connector secrets**, as the same base64 string of 32 random bytes:

| Service | Setting |
|---|---|
| API (and the Hangfire server, which runs inside the API: `Hangfire__RunServerInApi=true`) | `ConnectorSecrets__Key` |
| A standalone `HangfireWorker`, if one is ever deployed and runs jobs that read connectors | `ConnectorSecrets__Key` (today it has no connector code) |
| Agents | `CONNECTOR_SECRETS_KEY` (also read by the Agent Builder web-service tools and the SFTP delivery agent) |

Set it as an Azure App Setting (or a Key Vault reference), never in a file in the repo. Generate it once, for example:

```bash
openssl rand -base64 32
```

Do not paste the value into chat, tickets or the repo. A malformed key (not base64, not 32 bytes) makes the API fail at first use with a message that names the setting, not the value.

### If the key is missing

- **API, no key:** saves still work and store plain text (the API logs one warning: `ConnectorSecrets:Key is not configured`). Reads of plain values work. Reading a value that is already `enc:v1:` fails with "could not be decrypted. Check ConnectorSecrets:Key". The migration reports counts but writes nothing.
- **Agents, no key:** plain values work; an `enc:v1:` value gives "encrypted but CONNECTOR_SECRETS_KEY is not set on this service" (SFTP delivery stops with that message; the Agent Builder tool reports the secret as unavailable).
- **The key differs between the API and the agents:** the agents cannot decrypt what the API wrote. Keep them identical.

### Losing the key

Encrypted values cannot be recovered without the key (or a key in `PreviousKeys`). If it is lost, every `enc:v1:` value is unreadable: the people who own those connectors must enter the secrets again. Keep a copy of the key in the team's password manager.

## Rotation

1. Generate a new key.
2. API: set `ConnectorSecrets__Key` to the new key and put the old key in `ConnectorSecrets__PreviousKeys__0` (a second old key goes in `__1`). Agents: `CONNECTOR_SECRETS_KEY=<new>,<old>` (comma separated, current first).
3. Deploy. Old values still read (via the previous key); new writes use the new key.
4. Re-encrypt with the new key: the next save of a connector does it. To do it for all, set a field's value again, or run a re-key (not built; open item).
5. When nothing is stored under the old key any more, remove it from `PreviousKeys` and from the agents list.

## One-time migration of existing plain values

Staff only (`PlatformStaff` policy). **Dry run by default**: it only counts. Counts per provider; never a value. Safe to run again: values already encrypted are skipped, and a row edited while the run is going is skipped (`connectorsSkippedChanged`) rather than overwritten.

```
POST /api/admin/tenants/{tenantId}/encrypt-connector-secrets              # dry run, one tenant
POST /api/admin/tenants/{tenantId}/encrypt-connector-secrets?apply=true   # writes, one tenant
POST /api/admin/tenants/encrypt-connector-secrets-all                     # dry run, all active tenants
POST /api/admin/tenants/encrypt-connector-secrets-all?apply=true          # writes, all active tenants
```

### How the "all tenants" runs behave (small database servers)

Every `*-all` staff endpoint (`encrypt-connector-secrets-all`, `ensure-pilot-user-all`) is built for a small Postgres server (B1ms, about 40 usable connections):

- **One tenant at a time.** No parallel work. Each tenant database is opened with pooling off, so its connections are closed when that tenant is done. The shared pools used by live requests are not touched.
- **Pause between tenants**: `AdminTenantRun:PauseBetweenTenantsMs` (default 200).
- **Retry** a tenant up to `AdminTenantRun:MaxRetries` times (default 3), waiting 1 s, 2 s, 4 s (`AdminTenantRun:RetryBaseDelayMs`), when Postgres answers 53300 (too many connections) or the pool is exhausted. Other errors are not retried.
- **A failed tenant does not stop the run.** Its row has `error` (exception type), `errorDetail` (`type`, a short `message` with host/user/password removed, `sqlState`) and `attempts`.
- **Counts** in the result (additive; older callers still work): `processed`, `retried` (tenants that needed more than one attempt), `failed`, and `unknownTenantIds` (ids in `onlyTenantIds` that are not active tenants).
- **Re-run only the failed ones**: add `onlyTenantIds=<id>,<id>,...` (comma separated) to the same call.

Production advice: if in doubt, run it one tenant at a time with `onlyTenantIds=<one id>` (or the single-tenant route), outside busy hours, dry run first. Check `failed: 0` before moving on, and re-run the failed ids with `onlyTenantIds`.

Result (per tenant): `keyConfigured`, `applied`, `connectorsScanned`, `connectorsWithPlainSecrets`, `plainSecretFields`, `fieldsEncrypted`, `connectorsSkippedChanged`, `byProvider[]`.

Order after deploying this change, per environment:

1. Set the key on the API and the agents (same value) and restart.
2. Dry run (`...-all`). Check `keyConfigured: true` and that the counts look plausible.
3. Check that an SFTP delivery, an SAP lookup and the Agent Builder web-service tool still work with a connector saved **after** the deploy (they now store `enc:v1:`).
4. Run with `apply=true`, then the dry run again: `plainSecretFields` must be 0.
5. Re-test the same flows with an existing connector.

Rollback: an encrypted value is only readable with the key. To go back to plain text, restore the database from backup, or have the owners enter the values again. There is no decrypt-all command on purpose.

## Readers (all go through the protector)

| Reader | Path |
|---|---|
| Connector list/get/create/update (web) | `ConnectorService`: masks on read, encrypts on write |
| SAP / OAuth adapters, QuickBooks, Gmail, storage | `ConnectorOAuthService` decrypts `ConfigJson` when it loads the token row; settings they read (`apiBaseUrl`, `odataService`, `bucket`, ...) are not secrets |
| SAP PO lookup, master resolve | `GetByIdForServerAsync` |
| Cloud storage (GCP, OneDrive, Google Drive) | `StorageConnectorAccess` (`Reveal`) |
| MJB agent pipeline payload | sends `ConfigJson` masked; the agent loads the login itself by `connector_id` |
| Agents SFTP delivery | `app/tools/connector_store.py` decrypts with `CONNECTOR_SECRETS_KEY` |
| Agent Builder web-service tools | `ConnectorSecretStore` (same `enc:v1:` form, same key) |
