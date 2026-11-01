# Azure resource-group inventory and proposed classification (1 Nov 2026)

Built from the read-only scan in [AZURE_SCAN_2026-11.md](AZURE_SCAN_2026-11.md). **The classification is inferred from names, contents, regions, creation dates and cost. Every row needs an owner to confirm it before anything is changed or deleted.** Cost is October 2026 in INR.

## Summary

| Category | Groups | October cost (INR) |
|---|---|---|
| V6 | 5 | 74,456 |
| V6 AI | 1 | 3,414 |
| Shared, used by V6 | 1 | 627 |
| V6 supporting (UAT or helper) | 4 | 421 |
| V5 dependency of V6 | 1 | 1 |
| V5 core (live) | 1 | 2,497 |
| V5 core (data) | 1 | 13,493 |
| V5 services (functions and helpers) | 17 | 4,976 |
| V5 agent leftovers (storage and monitoring only) | 22 | 2 |
| Customer, internal or demo site | 7 | 4 |
| Other tool (Activepieces) | 2 | 4,802 |
| AI experiment | 4 | 264 |
| Migration tool | 1 | 0 |
| Platform (default) | 3 | 4,748 |
| Platform (managed) | 5 | 188 |
| Unknown (Central US) | 1 | 0 |
| Empty | 10 | 0 |

## Rows by category

| Resource group | Resources | Oct cost (INR) | Confidence | Evidence | Proposed action | Owner |
|---|---|---|---|---|---|---|
| **V6** | | | | | | |
| `rg-ezc-api` | 3 | 57,860 | High | Holds the V6 web app and database, the OCR and viewer containers, or the V6 demo site | Rebuild in the new foundation in Canada, then retire | to confirm |
| `rg-v6` | 6 | 9,948 | High | Holds the V6 web app and database, the OCR and viewer containers, or the V6 demo site | Rebuild in the new foundation in Canada, then retire | to confirm |
| `rg-ezcontainer-api` | 5 | 5,294 | High | Holds the V6 web app and database, the OCR and viewer containers, or the V6 demo site | Rebuild in the new foundation in Canada, then retire | to confirm |
| `rg-ez-officeviewer` | 3 | 1,353 | High | Holds the V6 web app and database, the OCR and viewer containers, or the V6 demo site | Rebuild in the new foundation in Canada, then retire | to confirm |
| `EZ-TRIAL-V6-DEV-IND` | 2 | 0 | High | Holds the V6 web app and database, the OCR and viewer containers, or the V6 demo site | Rebuild in the new foundation in Canada, then retire | to confirm |
| **V6 AI** | | | | | | |
| `ezofisAIfoundtry` | 2 | 3,414 | Medium | AI Services account with the `gpt-4.1` deployment | Replace with regional and global deployments in the new subscriptions | to confirm |
| **Shared, used by V6** | | | | | | |
| `AZLIN23RESGRP1` | 17 | 627 | High | Holds the main OpenAI account `ezazopenai`, three key vaults | Keep until V6 AI is rebuilt, then retire | to confirm |
| **V6 supporting (UAT or helper)** | | | | | | |
| `rg-wfautoinitiate-uat` | 3 | 275 | Medium | Function app, created Jul 2026, South India, same period as V6 | Confirm which V6 feature uses it; rebuild or fold into the new foundation | to confirm |
| `rg-apagent-uat` | 3 | 145 | Medium | Function app, created Jul 2026, South India, same period as V6 | Confirm which V6 feature uses it; rebuild or fold into the new foundation | to confirm |
| `rg-ezchatbot` | 4 | 0 | Medium | Function app, created Jul 2026, South India, same period as V6 | Confirm which V6 feature uses it; rebuild or fold into the new foundation | to confirm |
| `ezcommon` | 3 | 0 | Medium | Function app, created Jul 2026, South India, same period as V6 | Confirm which V6 feature uses it; rebuild or fold into the new foundation | to confirm |
| **V5 dependency of V6** | | | | | | |
| `rg-ezcloudauth-uat` | 3 | 1 | Medium | `ezcloudauth` function app, the OAuth fallback listed in V5-DEPENDENCIES.md | Remove the dependency before 27 Feb 2027 | to confirm |
| **V5 core (live)** | | | | | | |
| `eztrial_group` | 17 | 2,497 | High | `trial.ezofis.com` and `eztapi.ezofis.com` run here | Keep until V5 cloud retires on 27 Feb 2027 | to confirm |
| **V5 core (data)** | | | | | | |
| `AZLIN23RESGRP` | 34 | 13,493 | High | SQL server, elastic pool, 5 databases, form-recognizer OCR, 3 storage accounts, Canada Central, since Oct 2024 | Keep until V5 cloud retires; final backup first | to confirm |
| **V5 services (functions and helpers)** | | | | | | |
| `EZ-TRIAL-DEV-B1-LINUX-IND` | 78 | 3,603 | Medium | Function apps and storage with V5 naming (Trial*, ezTenant*, eztrial*) | Keep until V5 retires; check owners | to confirm |
| `EZTRIAL-TEST` | 4 | 1,353 | Medium | Function apps and storage with V5 naming (Trial*, ezTenant*, eztrial*) | Keep until V5 retires; check owners | to confirm |
| `ezlinuxapp1` | 5 | 9 | Medium | Function apps and storage with V5 naming (Trial*, ezTenant*, eztrial*) | Keep until V5 retires; check owners | to confirm |
| `ezretention_group` | 3 | 4 | Medium | Function apps and storage with V5 naming (Trial*, ezTenant*, eztrial*) | Keep until V5 retires; check owners | to confirm |
| `isfreport` | 5 | 2 | Medium | Function apps and storage with V5 naming (Trial*, ezTenant*, eztrial*) | Keep until V5 retires; check owners | to confirm |
| `EZ-TRIAL-WIN-B3` | 12 | 2 | Medium | Function apps and storage with V5 naming (Trial*, ezTenant*, eztrial*) | Keep until V5 retires; check owners | to confirm |
| `eztrialgeneratepdf` | 5 | 1 | Medium | Function apps and storage with V5 naming (Trial*, ezTenant*, eztrial*) | Keep until V5 retires; check owners | to confirm |
| `ezTenantAuditReport_group` | 5 | 1 | Medium | Function apps and storage with V5 naming (Trial*, ezTenant*, eztrial*) | Keep until V5 retires; check owners | to confirm |
| `eztrialformhistory3` | 5 | 0 | Medium | Function apps and storage with V5 naming (Trial*, ezTenant*, eztrial*) | Keep until V5 retires; check owners | to confirm |
| `Trailretention_group` | 5 | 0 | Medium | Function apps and storage with V5 naming (Trial*, ezTenant*, eztrial*) | Keep until V5 retires; check owners | to confirm |
| `TrialAnnotation_group` | 3 | 0 | Medium | Function apps and storage with V5 naming (Trial*, ezTenant*, eztrial*) | Keep until V5 retires; check owners | to confirm |
| `EzServicesRG` | 27 | 0 | Medium | Function apps and storage with V5 naming (Trial*, ezTenant*, eztrial*) | Keep until V5 retires; check owners | to confirm |
| `TrialFTP-Agent-rg` | 3 | 0 | Medium | Function apps and storage with V5 naming (Trial*, ezTenant*, eztrial*) | Keep until V5 retires; check owners | to confirm |
| `ezworkflowgen` | 5 | 0 | Medium | Function apps and storage with V5 naming (Trial*, ezTenant*, eztrial*) | Keep until V5 retires; check owners | to confirm |
| `eztrialformhistory2` | 3 | 0 | Medium | Function apps and storage with V5 naming (Trial*, ezTenant*, eztrial*) | Keep until V5 retires; check owners | to confirm |
| `apicorelinux` | 2 | 0 | Medium | Function apps and storage with V5 naming (Trial*, ezTenant*, eztrial*) | Keep until V5 retires; check owners | to confirm |
| `EZ-TRIAL-DEV-B3-LINUX-CA` | 2 | 0 | Medium | Function apps and storage with V5 naming (Trial*, ezTenant*, eztrial*) | Keep until V5 retires; check owners | to confirm |
| **V5 agent leftovers (storage and monitoring only)** | | | | | | |
| `ezapagent_group` | 9 | 1 | Medium | Storage account and Application Insights only; cost about zero; agent-style names | Check whether anything still uses them; delete if not | to confirm |
| `ezsendpackageapp2` | 3 | 0 | Medium | Storage account and Application Insights only; cost about zero; agent-style names | Check whether anything still uses them; delete if not | to confirm |
| `ocragent_group` | 9 | 0 | Medium | Storage account and Application Insights only; cost about zero; agent-style names | Check whether anything still uses them; delete if not | to confirm |
| `ezsendpackageapp1` | 3 | 0 | Medium | Storage account and Application Insights only; cost about zero; agent-style names | Check whether anything still uses them; delete if not | to confirm |
| `ezmailagent_group` | 6 | 0 | Medium | Storage account and Application Insights only; cost about zero; agent-style names | Check whether anything still uses them; delete if not | to confirm |
| `ezapagent_group-993a` | 3 | 0 | Medium | Storage account and Application Insights only; cost about zero; agent-style names | Check whether anything still uses them; delete if not | to confirm |
| `ocragentLive_group` | 3 | 0 | Medium | Storage account and Application Insights only; cost about zero; agent-style names | Check whether anything still uses them; delete if not | to confirm |
| `Docreg` | 3 | 0 | Medium | Storage account and Application Insights only; cost about zero; agent-style names | Check whether anything still uses them; delete if not | to confirm |
| `ezsso_group` | 3 | 0 | Medium | Storage account and Application Insights only; cost about zero; agent-style names | Check whether anything still uses them; delete if not | to confirm |
| `ezocragent_group` | 3 | 0 | Medium | Storage account and Application Insights only; cost about zero; agent-style names | Check whether anything still uses them; delete if not | to confirm |
| `ezocragent` | 3 | 0 | Medium | Storage account and Application Insights only; cost about zero; agent-style names | Check whether anything still uses them; delete if not | to confirm |
| `ezssologin_group` | 3 | 0 | Medium | Storage account and Application Insights only; cost about zero; agent-style names | Check whether anything still uses them; delete if not | to confirm |
| `ezadlogin_group` | 3 | 0 | Medium | Storage account and Application Insights only; cost about zero; agent-style names | Check whether anything still uses them; delete if not | to confirm |
| `ezactivelogin` | 3 | 0 | Medium | Storage account and Application Insights only; cost about zero; agent-style names | Check whether anything still uses them; delete if not | to confirm |
| `ezkycagent_Group` | 3 | 0 | Medium | Storage account and Application Insights only; cost about zero; agent-style names | Check whether anything still uses them; delete if not | to confirm |
| `ezexternalapi_group` | 2 | 0 | Medium | Storage account and Application Insights only; cost about zero; agent-style names | Check whether anything still uses them; delete if not | to confirm |
| `ezsendpackapp` | 1 | 0 | Medium | Storage account and Application Insights only; cost about zero; agent-style names | Check whether anything still uses them; delete if not | to confirm |
| `ezsendpackageapp12` | 1 | 0 | Medium | Storage account and Application Insights only; cost about zero; agent-style names | Check whether anything still uses them; delete if not | to confirm |
| `connectezofis_group` | 2 | 0 | Medium | Storage account and Application Insights only; cost about zero; agent-style names | Check whether anything still uses them; delete if not | to confirm |
| `connectezofis_group-8233` | 2 | 0 | Medium | Storage account and Application Insights only; cost about zero; agent-style names | Check whether anything still uses them; delete if not | to confirm |
| `ezmailconnection` | 3 | 0 | Medium | Storage account and Application Insights only; cost about zero; agent-style names | Check whether anything still uses them; delete if not | to confirm |
| `ezssologin_group-9449` | 3 | 0 | Medium | Storage account and Application Insights only; cost about zero; agent-style names | Check whether anything still uses them; delete if not | to confirm |
| **Customer, internal or demo site** | | | | | | |
| `RG-ezofistrial-Internal-EMPApp-` | 5 | 4 | Low | `vrp.ezofis.com` and an internal employee app; customer-style names (Bell Temple, Ramco) | Ask sales and support which are live | to confirm |
| `ezbelltemple` | 3 | 0 | Low | `vrp.ezofis.com` and an internal employee app; customer-style names (Bell Temple, Ramco) | Ask sales and support which are live | to confirm |
| `ramcoAPI` | 3 | 0 | Low | `vrp.ezofis.com` and an internal employee app; customer-style names (Bell Temple, Ramco) | Ask sales and support which are live | to confirm |
| `portalhubACR` | 1 | 0 | Low | `vrp.ezofis.com` and an internal employee app; customer-style names (Bell Temple, Ramco) | Ask sales and support which are live | to confirm |
| `edemoportal_group` | 1 | 0 | Low | `vrp.ezofis.com` and an internal employee app; customer-style names (Bell Temple, Ramco) | Ask sales and support which are live | to confirm |
| `ezdemoportal_group` | 3 | 0 | Low | `vrp.ezofis.com` and an internal employee app; customer-style names (Bell Temple, Ramco) | Ask sales and support which are live | to confirm |
| `vprcr_group` | 4 | 0 | Low | `vrp.ezofis.com` and an internal employee app; customer-style names (Bell Temple, Ramco) | Ask sales and support which are live | to confirm |
| **Other tool (Activepieces)** | | | | | | |
| `activepiece-resgrp` | 1 | 4,802 | Medium | One storage account costing about 4,800 INR a month, plus an API connection | Ask the owner; the storage cost is out of proportion | to confirm |
| `activepieces-rg` | 1 | 0 | Medium | One storage account costing about 4,800 INR a month, plus an API connection | Ask the owner; the storage cost is out of proportion | to confirm |
| **AI experiment** | | | | | | |
| `rg-4omin-ez` | 1 | 264 | Medium | OpenAI account, search and ML experiments, mostly 2024 to 2025 | Ask the owner; delete if unused | to confirm |
| `ezmlRG` | 3 | 0 | Medium | OpenAI account, search and ML experiments, mostly 2024 to 2025 | Ask the owner; delete if unused | to confirm |
| `ezvectorApi` | 3 | 0 | Medium | OpenAI account, search and ML experiments, mostly 2024 to 2025 | Ask the owner; delete if unused | to confirm |
| `ezaiaagent_group` | 1 | 0 | Medium | OpenAI account, search and ML experiments, mostly 2024 to 2025 | Ask the owner; delete if unused | to confirm |
| **Migration tool** | | | | | | |
| `ResourceMoverRG-southindia-canadacentral-cnc` | 1 | 0 | Medium | Azure Resource Mover collection, South India to Canada Central, Feb 2026 | Ask who started it and what it moves | to confirm |
| **Platform (default)** | | | | | | |
| `DefaultResourceGroup-southindia` | 1 | 4,748 | High | Azure-created default Log Analytics workspace | Southindia one costs about 4,750 INR a month: check what logs into it | to confirm |
| `DefaultResourceGroup-CCAN` | 1 | 0 | High | Azure-created default Log Analytics workspace | Southindia one costs about 4,750 INR a month: check what logs into it | to confirm |
| `DefaultResourceGroup-EUS` | 1 | 0 | High | Azure-created default Log Analytics workspace | Southindia one costs about 4,750 INR a month: check what logs into it | to confirm |
| **Platform (managed)** | | | | | | |
| `ai_trialapagents_f832272f-d5a1-4d62-b80e-cb25f4d513a9_managed` | 1 | 0 | High | Log Analytics workspace created by Application Insights | Goes away with its function app | to confirm |
| `ai_trialftpagent-ai_395f2493-f1aa-417b-b1cb-94134af661fa_managed` | 1 | 188 | High | Log Analytics workspace created by Application Insights | Goes away with its function app | to confirm |
| `ai_trialapagent-ai_033fe3ee-7d57-4e61-af3a-a2f8346eb50d_managed` | 1 | 0 | High | Log Analytics workspace created by Application Insights | Goes away with its function app | to confirm |
| `ai_trialannotation-ai_161bb7df-d31b-435d-9cb9-05d9de3bc6b3_managed` | 1 | 0 | High | Log Analytics workspace created by Application Insights | Goes away with its function app | to confirm |
| `ai_trialtransaction-ai_7903ce4d-a045-4359-a82f-cb9325019478_managed` | 1 | 0 | High | Log Analytics workspace created by Application Insights | Goes away with its function app | to confirm |
| **Unknown (Central US)** | | | | | | |
| `appsvc_linux_centralus_basic` | 2 | 0 | Low | Application Insights only, Central US, Oct 2024 | Ask; likely a leftover | to confirm |
| **Empty** | | | | | | |
| `ezfoundryCandacentral` | 0 | 0 | High | No resources | Delete after one owner confirms | to confirm |
| `office365pluginrg` | 0 | 0 | High | No resources | Delete after one owner confirms | to confirm |
| `EZ-TRIAL-DEV-B3-Container-IND` | 0 | 0 | High | No resources | Delete after one owner confirms | to confirm |
| `rg-arun-7854` | 0 | 0 | High | No resources | Delete after one owner confirms | to confirm |
| `eztrialformhistory` | 0 | 0 | High | No resources | Delete after one owner confirms | to confirm |
| `DEVLOPRESGRP` | 0 | 0 | High | No resources | Delete after one owner confirms | to confirm |
| `EZ-TRIAL-DEV-B3-LINUX-IND` | 0 | 0 | High | No resources | Delete after one owner confirms | to confirm |
| `DefaultResourceGroup-` | 0 | 0 | High | No resources | Delete after one owner confirms | to confirm |
| `apagentcontainer` | 0 | 0 | High | No resources | Delete after one owner confirms | to confirm |
| `rg-arun-5892` | 0 | 0 | High | No resources | Delete after one owner confirms | to confirm |

## What to do with this
1. Send this table to Arun, Raja and the support and sales leads. Ask each owner to mark every row **keep, migrate, retire or delete**.
2. Do not delete anything until its owner has answered in writing. For retirement, stop first, wait two weeks, then delete (plan 11.7).
3. The highest-value questions: the OCR container app (about 58,000 INR a month), the `activepiece-resgrp` storage (about 4,800), the South India default log workspace (about 4,750), and the unknown Resource Mover.
4. Empty groups can go first once one person confirms; they cost nothing but add noise.
