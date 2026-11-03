# Infra

| Path | Purpose |
|---|---|
| `compose/docker-compose.yml` | Minimal local app + api compose |
| `azure/docker-compose.azure.yml` | Reference compose for the Azure multi-container App Service (live pins are rewritten by `.github/scripts/deploy-azure-compose.sh`) |
| `azure/.env.azure.example` | Names of settings the Azure stack expects (no values) |
| `vm/` | Docker Compose, Caddy and a deploy script for the companion-services VM that runs OCR, the WOPI host and Collabora (see `vm/README.md` and `docs/devops/PLAN.md` section 10) |

Rules: no secrets here. Anything that changes production is deployed from CI, never by hand.
