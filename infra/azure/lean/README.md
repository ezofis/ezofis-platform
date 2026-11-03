# Lean Azure stamp

The same small footprint as Burgr and WatchFox, one per environment (`ezofis-nonprod`, `ezofis-prod`):

| Resource | Size | Notes |
|---|---|---|
| Resource group `ezofis-<env>-rg` | Canada Central | everything below lives in it |
| App Service plan `ezofis-<env>-plan` | Linux **B1** (set `planSku`) | B2 is the V6 pilot's size; resizing is one parameter |
| Web app `ezofis-<env>-app` | one multi-container app | app, api, agents, redis; images from GHCR; the live compose is applied by `.github/scripts/deploy-azure-compose.sh` |
| Postgres `ezofis-<env>-pg` | **Standard_B1ms**, 32 GB, v16 | public access plus firewall, 7-day backup, no HA, no geo backup, `VECTOR` allowed; databases `ezofis_catalog_new` and `orchestrator` |
| Storage `ezofis<env>sa` | Standard LRS | documents; the API makes one container per tenant |
| Azure OpenAI `ezofis-<env>-ai` | S0 | the account only; model deployments come after a quota check |

Deliberately **not** here: container registry (images are in GHCR), Key Vault (secrets are App Settings), VNet, managed identity, Container Apps (OCR goes to a VM), Redis cache (it is a container), Application Insights.

## Preview (creates nothing)
```bash
export AZURE_CONFIG_DIR=$HOME/.azure-ezofis
az account set --subscription ezofis-nonprod
az deployment sub what-if --location canadacentral \
  --template-file infra/azure/lean/main.bicep \
  --parameters environment=nonprod postgresAdminPassword="$(openssl rand -base64 24)"
```

## Create (nonprod first; production is deployed from CI, never by hand)
Same command with `az deployment sub create` and a password you keep in your password manager. Then set the App Settings from `services/agents/deploy/AZURE_AGENTS_APP_SETTINGS.md` and `infra/azure/.env.azure.example`.

## Watch the size
B1 has 1.75 GB of memory for four containers. After the first real run, check the plan's memory in the portal (Metrics: Memory working set). If it stays above about 80%, change `planSku` to `B2`.
