# AP Invoice (built-in agent, directory form)

The AP Agent as configuration, run by the generic Agent Builder runner. Everything AP specific is in this folder; there is no AP code
behind it. It replaces the hard-coded `app/ap_skills` pipeline one workflow at a time (generic AP plan, Phase 4). The old agent and
its workflows are not changed by anything here.

```
agent.yaml               settings, tools, inputs, routing, display
instructions.md          the flow: read, classify, read the invoice, decide, answer
output.schema.json       the answer, plus the platform-computed AP result (ap_result)
skills/                  classify-document, read-invoice, output-fields (always on)
validators/<group>.yaml  one file per check group
```

Loader: `../directory.py`; `builtin_definition("ap-invoice")`, `builtin_definition_text("ap-invoice")` (YAML for `import_definition`).

## The AP result (`ap_result`)
A node with `apResult: {"enabled": true, "path": "ap_result"}` stores `ap_result` as the ticket's `agent_data_validation` row, the row
Decision Details, the AP Dashboard, the Matched Status columns and the Agent Activity report read. It has the shape of the old agent's
`AIAGENTResponse` (`app/ap_skills/agent_validation_response.py`). The model never writes it: `ap_label`, `ap_payment_terms`,
`ap_extracted` and `ap_result` are computed fields built from the model's plain answer (`decision`, `reason`, `ai_insight`, `invoice`).

Known differences from the old agent:
- The decision label uses the default AP labels (Matched, Partially Matched, Not Matched, Duplicate, Non-Invoice), not a tenant's
  Catalog `review_labels` override.
- Empty text values are `null` in the AP result, as in the old one; empty values of the model's own `invoice` are `""`.
- Amounts in `Extracted Invoice JSON` are numbers (1250.5); the old agent writes text ("1250.50"). The screens format money
  themselves; check Decision Details and the list columns on nonprod (4d).
- `matter_validation` is the old agent's default "not present" block (matter validation is not part of this agent).

## Work packages
| | What | Status |
|---|---|---|
| 4a | Classify, read the invoice and lines, the output contract, `ap_result` with empty match blocks, structure checks | this package |
| 4b | PO match: `find_record` on the PO master, field and line matching, score, 2-way and 3-way match, amount checks | next |
| 4c | `search_tickets` duplicates, supplier check, back order, GL coding, payment terms and due date, the full decision | later |
| 4d | Import on nonprod, a copy of Invoice Process with `apResult` on, one Quick Try ticket to the Verifier | later |

Left out for now (proposed 30 Nov 2026, still to be confirmed): matter validation, adding unknown POs to the PO master (sandbox), SAP/HANA lookups.
