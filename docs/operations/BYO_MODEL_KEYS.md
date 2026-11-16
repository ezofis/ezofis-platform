# Tenant BYO model keys: master key runbook

Tenants can register their own model (Settings, "bring your own"). Their provider API key is stored in the tenant database
(`agents.tenant_model.api_key_enc`) as AES-256-GCM ciphertext. One **master key** (shared by all tenants) decrypts it. Code:
`services/agents/app/agent_builder/byo/`.

## Where the key lives
* **Local development:** `services/agents/.env` (git-ignored; `.env` and `.env.*` are in `.gitignore`). Copy `services/agents/.env.example`.
* **Nonprod / prod:** an App Service application setting `BYO_MODEL_MASTER_KEYS` on the agents app. If Azure Key Vault is used, make
  the setting a Key Vault reference (`@Microsoft.KeyVault(SecretUri=...)`); the code still just reads the environment variable, so nothing changes in code.
* Never commit a real value, never paste it into a ticket or chat.

## Generate a key
```bash
python -c "import os,base64;print('v1:'+base64.b64encode(os.urandom(32)).decode())"
```
The format is `kid:base64(32 bytes)`. Several keys are comma-separated: `v1:...,v2:...`.

## Rotate
1. Generate `v2` and set `BYO_MODEL_MASTER_KEYS=v1:<old>,v2:<new>` (keep the old one). New and changed keys are now sealed with `v2`
   (the last id listed, or `BYO_MODEL_ACTIVE_KEY_ID`). Old rows still open with `v1`.
2. Re-encrypt old rows per tenant with `ByoModelRepository(pool, tenant_id, box).reencrypt_all()` (idempotent; returns counts).
3. When every row reports `already_current`, remove `v1` from the setting.
Check which ids are in use: `SELECT api_key_kid, count(*) FROM agents.tenant_model GROUP BY 1;` (per tenant database).

## Backup and loss warning
* **If the master key is lost or replaced without the old id, every stored BYO key is unrecoverable.** Tenants must enter their keys again.
  Keep the key in a second secure place (a password manager vault or Key Vault with soft-delete and purge protection).
* With the key missing or wrong the agents service **fails closed**: BYO endpoints answer 503, and an agent whose tenant has a BYO default fails
  with a clear error. It does not fall back to a platform model.
* Database backups contain only ciphertext; a restore is useless without the master key.

## How the API calls these endpoints (role mapping)
The endpoints (`/internal/agent-builder/tenants/{tenant}/byo-models`) trust the .NET API, which authenticates the person and sends
`X-Gateway-Key` (= `AiGateway__AdminKey`), `X-Actor`, `X-Actor-Role` and `X-Tenant-Id`:
* `X-Actor-Role: staff` only when the caller passes the API's `PlatformStaff` policy (`PlatformStaff.cs`: our own token, admin role, tenant listed in `PlatformStaff:TenantIds`, not a service token). Check this FIRST: a staff member also passes the Admin policy.
* `X-Actor-Role: tenant_admin` when the caller passes the `Admin` policy (role `Admin`) and `X-Tenant-Id` is the caller's own `tid`.
* Anyone else: do not call the agents service.
