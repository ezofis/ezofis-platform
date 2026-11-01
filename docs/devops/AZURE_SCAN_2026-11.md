# Azure scan of `ezofistrial` (1 Nov 2026)

Read-only. Taken with an Azure CLI login as `seth@ezofis.com` (Owner on the subscription). Nothing was changed. No secret values, connection strings or staff IP addresses are recorded here. Costs are the billing currency, **INR**, for October 2026.

## 1. Size of the estate
- 1 subscription (`ezofistrial`), **86 resource groups, 392 resources**.
- By region: Canada Central 183, South India 108, global 95, East US 4, Central US 1, East Asia 1.
- Main types: 92 storage accounts, 94 smart-detector alert rules, about 85 Application Insights components, 34 App Service sites on 31 plans, 5 SQL databases, 4 Key Vaults, 2 container apps.
- Total October cost: about **110,000 INR**.

## 2. What is V6
| Resource group | What it holds | Region |
|---|---|---|
| `rg-v6` | Web app `ezofis-app-v6` (multi-container: app, api, agents, redis), App Service plan B2, `ezinferencebox-app`, PostgreSQL flexible server, storage `v6storage`, certificate for `cloud.ezofis.com` | South India |
| `rg-ez-officeviewer` | WOPI host web app, plan B1, storage | South India |
| `rg-ezc-api` | Container app `ez-container-app` (OCR service, image from GHCR) in environment `cae-ocr-eml` | South India |
| `rg-ezcontainer-api` | Container app `ez-officeviewer-app`, registry, identity, storage | South India |
| `ez-trial-v6-dev-ind` | Static web app `V6APP`, certificate for `demoapp.ezofis.com` | East Asia / South India |
| `ezofisaifoundtry` | AI Services account `ezofisAI` (one `gpt-4.1` deployment) | East US |
| `AZLIN23RESGRP1` | OpenAI account `ezazopenai`, the main one for V6 | South India |

The other roughly 75 groups are V5 products, tests or unknown. They need a classification and an owner (plan 11.7 step 0).

## 3. Findings that change the plan
1. **V6 runs in South India today, not Canada.** The pilot data is demo data only, so nothing has to be moved for compliance. The new foundation is built in Canada Central and Canada East and the pilot is moved in.
2. **Azure OpenAI is `GlobalStandard` on every deployment.** That allows processing in any region. It does not meet "processed in Canada" for groups C and S. The new deployments must be **regional Standard in Canada**, and this must be checked against which models Canada offers.
   - Deployed in `ezazopenai`: `gpt-4o-mini`, `gpt-4.1-nano`, `gpt-4.1-mini`, `gpt-5-nano`, `gpt-5.4-nano`, `text-embedding-3-small`. Others: `gpt-4o-mini` (`api-4omin-ez`), `gpt-4.1` (`ezofisAI`).
   - Capacity today per model is 150 to 2,000 thousand tokens per minute. Use this as the base for the new quota request.
3. **The V6 database is publicly reachable.** There are no virtual networks or private endpoints in the subscription. Access is by firewall rules (an India office range, a handful of single developer addresses, the cloud web app, and the "Allow Azure services" rule). The docs' claim of a private, network-only name is wrong for this subscription.
4. **The V6 database has little protection.** Standard_B1ms (1 vCore, Burstable), 32 GB, **no high availability, geo-redundant backup off, 7-day retention**, PostgreSQL 18, about 46 databases. This is a pilot setup. Production needs zone-redundant HA, geo-redundant backup and private access from day one.
5. **OCR is the biggest cost.** `ez-container-app` cost about **57,850 INR in October, over half the subscription**, for a 1 vCPU, 2 GiB app on the Consumption profile (min 1, max 3 replicas). That is far more than that size should cost, so check the meters in Cost analysis (replicas at the maximum, long active time, or bandwidth). This supports moving OCR to a VM.
6. **V6 has no V5 references in its app setting names.** None of the setting names mention V5, legacy, trial or eztapi hosts. The V5 dependencies recorded in `V5-DEPENDENCIES.md` are in code and nginx, not in app settings. Values were not read.
7. **A resource-mover collection exists** (`resourcemoverrg-southindia-canadacentral-cnc`): someone has already started moving something from South India to Canada Central. Find out what.
8. **Cost by group (October):** `rg-ezc-api` 57,860; `azlin23resgrp` 13,493; `rg-v6` 9,948; `rg-ezcontainer-api` 5,294; `activepiece-resgrp` 4,802; `defaultresourcegroup-southindia` 4,748; `ez-trial-dev-b1-linux-ind` 3,603; `ezofisaifoundtry` 3,414.

## 4. Open items from the scan
- Classify the other roughly 75 groups (V5, other product, test, unknown) with an owner.
- Check Azure OpenAI model availability and quota in Canada Central and Canada East.
- Explain the OCR cost in Cost analysis.
- Find out who started the resource-mover and what it moves.
- Check what the 92 storage accounts hold and who owns them before any cleanup.
- Review the database firewall list with the team. Remove addresses nobody uses, and move to private access in the new foundation.
- Application Insights and alert rules (about 200 resources) are noise to remove in the new foundation.
