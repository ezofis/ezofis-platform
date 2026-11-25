# Purchase request triage: sample content

The second, unrelated use case of the generic Agent Builder. Everything about it is configuration:

| Part | Where |
|---|---|
| Instructions, skills, rules, the `budget_check` formula tool, four checks, routing, display | `../purchase-triage.yaml` (installed by `POST templates/purchase-triage/install`) |
| Approval limits per category (table `purchase-limits`, key `category`) | `purchase-limits.csv` |
| 12 test cases (normal, edge, and 5 marked important) | `test-cases.json`, in the format of `POST test-sets/{id}/import` |

All requests, people and vendors are invented. Amounts are in USD.

Decisions: `approve` (within the category's automatic limit), `route_manager` (up to the manager limit), `route_finance` (above it, a
category that always needs procurement, or a new vendor), `reject` (category not allowed), `ask_for_info` (something missing or the items
do not add up).

## What install brings
`POST templates/purchase-triage/install` (the same route for every template, no code for this one) makes the draft agent and also stores:
the table `purchase-limits` from `purchase-limits.csv` (first revision, active, key = first column) and the 12 cases in the test set
"Examples". A declared table is required: without it every run stops with `resource_missing`, so the samples are what make Try it and
Evaluation work straight after install. The person then edits the limits and cases to match their own company.

Test: `tests/agent_builder/test_w4_purchase_triage_template.py` runs these cases through the evaluation API with a scripted model.
