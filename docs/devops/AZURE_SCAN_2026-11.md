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

## 5. Azure OpenAI in Canada (checked 1 Nov 2026 with `az cognitiveservices model list` and `usage list`)
"Regional" means Azure processes the request inside that region. "Global" means Azure may process it in any region, so it does not meet "processed in Canada" for groups S and C. Availability and retirement dates change; re-check before building.

**Models in use today**
| Model | Canada East | Canada Central |
|---|---|---|
| `gpt-4.1-mini` | **Regional Standard** (lifecycle Legacy, **retires 14 Apr 2027**) | Global only |
| `text-embedding-3-small` | **Regional Standard** (GA, retires Feb 2028) | Global only |
| `gpt-5-nano` | Global only | **Not offered** |
| `gpt-5.4-nano` | Global only | Global only |
| `gpt-4.1`, `gpt-4.1-nano` | Global only | `gpt-4.1`: reserved capacity only; `gpt-4.1-nano`: Global only |
| `gpt-4o-mini` | Reserved capacity only | Reserved capacity only |

**Everything with a regional option in Canada**
- Canada East, pay as you go (Standard): `gpt-4.1-mini` (Legacy, retires 14 Apr 2027), `gpt-4o` 2024-11-20 (Legacy, retires 14 Apr 2027), `text-embedding-3-small`, `text-embedding-3-large`, `text-embedding-ada-002`.
- Canada East, reserved capacity (ProvisionedManaged): `gpt-5`, `gpt-5-mini`, `gpt-5.1`, `gpt-5.2`, `gpt-4o`, `gpt-4o-mini`, `o3-mini`.
- Canada Central, reserved capacity only: `gpt-4.1`, `gpt-4o`, `gpt-4o-mini`, `gpt-5.2`. No pay-as-you-go regional models.
- Third-party models offered in Azure AI Foundry (Llama, Mistral, DeepSeek, Qwen3-32B, gpt-oss, Phi, Cohere, xAI, Kimi) are **Global only**, so none keeps processing in Canada.

**Quota in `ezofistrial` today** (units are thousands of tokens per minute): Canada East regional Standard `gpt-4.1-mini` 5,000; embeddings 350 each; reserved capacity 150 units in each region. The new subscriptions start from their own quota.

**What this means**
1. For groups S and C, the only pay-as-you-go chat model with Canada-only processing is `gpt-4.1-mini` in **Canada East**, and it retires on 14 Apr 2027, about six weeks after V5 retires. Embeddings are fine until 2028.
2. Newer GPT-5 models with Canada-only processing need **reserved capacity** (billed by the hour whether or not it is used). Get a price and a minimum size before deciding.
3. Models run on our own hardware in Canada (the Qwen GPU box, or an Azure GPU VM in Canada) keep processing in Canada and have no retirement date, but need operating.
4. Group I and any customer without a Canada-only requirement can use Global deployments, which have far more models and bigger quotas.
5. Region choice: Canada East is the AI region for groups S and C. Canada Central has no useful regional model. This is the only place the plan's primary and DR regions are reversed for one service.
