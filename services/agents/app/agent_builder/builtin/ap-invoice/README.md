# AP Invoice (built-in agent, directory form)

The AP Agent as configuration, run by the generic Agent Builder runner. Everything AP specific is in this folder; there is no AP code
behind it. It replaces the hard-coded `app/ap_skills` pipeline one workflow at a time (generic AP plan, Phase 4). The old agent and
its workflows are not changed by anything here.

```
agent.yaml               settings, tools, the PO master (records), inputs, routing, display
instructions.md          the flow: read, classify, read the invoice, find the PO, decide, answer
output.schema.json       the answer, plus the platform-computed scores, decision and AP result (ap_result)
skills/                  classify-document, read-invoice, po-match, output-fields (always on)
validators/<group>.yaml  A1 structure, A2 PO answer
```

Loader: `../directory.py`; `builtin_definition("ap-invoice")`, `builtin_definition_text("ap-invoice")` (YAML for `import_definition`).

## The PO master
`records` lists one source, `po_master`, on the form "PO Master" (the AP agent's standard master). A workflow with another master (for
example "Invoice Process_MF") sets that form name when the agent is installed for it. Every field of the entry is returned, so the model
can copy any master's columns (PO Amount or Gross Amount, a vendor code and a vendor name, PO Line Item or PODetail) into the standard
`po` fields. That replaces the per-master column fallbacks of the old agent.

## Who does what
- **The model** reads the invoice, looks up the PO with `find_record` by the invoice's PO number, copies it into `po`, pairs each invoice
  line with a PO line (`po_line`) and judges two similarities: the supplier (`vendor_similarity`) and each line's description
  (`description_similarity`).
- **The platform** (computed fields, the same rules as the old `po_match`) works out every score and the decision:
  - number score (`_field_score`): both missing 100, one missing 0, within 1 % 100, within 5 % 80, else 0;
  - line score: the average of description, quantity, price and amount (0 without a PO line);
  - match score: PO found 30 + 30 x supplier similarity + 30 when the totals agree within 2 % + 10 x the average line score;
    no PO or PO not found = 0;
  - decision: 80 and over MATCHED (only with a PO amount and a supplier similarity of at least 0.85), 50 and over PARTIALLY_MATCHED,
    else NOT_MATCHED; NON_INVOICE for a non-invoice; DUPLICATE is kept (4c).
  - a gross PO amount (`total_is_gross`) is compared with the invoice's amount before tax (the subtotal, else total minus tax).

## The AP result (`ap_result`)
A node with `apResult: {"enabled": true, "path": "ap_result"}` stores `ap_result` as the ticket's `agent_data_validation` row, the row
Decision Details, the AP Dashboard, the Matched Status columns and the Agent Activity report read. It has the shape of the old agent's
`AIAGENTResponse` (`app/ap_skills/agent_validation_response.py`). The model never writes it. With 4b it carries the score, the
side-by-side field and line matching, `po_row` and `source_type` ("EZOFIS DB", or "Not validated" without a PO). The tests compare it
with `build_aiagent_response` on the same invoice and PO.

Known differences from the old agent:
- Similarities come from the model, not from the old name-similarity code: the supplier and description scores can differ a little.
  The old agent also gives a description 100 for a pair its own model made; here the model's similarity is used.
- Line pairing is the model's (`po_line`); the old agent paired by description and, for kits, by its own model.
- "PO Number" scores 100 when the invoice and the PO both have one (the PO was found by that number); "Currency" is 100 when the codes
  are equal, else 0 (the old agent used a text similarity).
- The decision label uses the default AP labels (Matched, Partially Matched, Not Matched, Duplicate, Non-Invoice), not a tenant's
  Catalog `review_labels` override.
- Empty text values are `null` in the AP result, as in the old one; empty values of the model's own `invoice` are `""`. Without a PO,
  `po_row` is `null` (the old agent leaves the key out).
- Amounts in `Extracted Invoice JSON` and the matching rows are numbers (1250.5); the old agent writes text ("1250.50"). The screens
  format money themselves; check Decision Details and the list columns on nonprod (4d).
- `matter_validation` is the old agent's default "not present" block (matter validation is not part of this agent).

## Work packages
| | What | Status |
|---|---|---|
| 4a | Classify, read the invoice and lines, the output contract, `ap_result`, structure checks | merged (#713) |
| 4b | PO match: `find_record` on the PO master, line pairing, field and line matching, score, decision, `po_row` | this package |
| 4c | `search_tickets` duplicates, supplier check, back order, GL coding, payment terms and due date | next |
| 4d | Import on nonprod, a copy of Invoice Process with `apResult` on, one Quick Try ticket to the Verifier | later |

3-way matching (with a goods-receipt master) waits for a decision: is there a GRN master on nonprod, and what is the form called?

Left out for now (proposed 30 Nov 2026, still to be confirmed): matter validation, adding unknown POs to the PO master (sandbox), SAP/HANA lookups.
