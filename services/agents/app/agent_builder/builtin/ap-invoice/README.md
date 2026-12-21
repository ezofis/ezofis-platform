# AP Invoice (built-in agent, directory form)

The AP Agent as configuration, run by the generic Agent Builder runner. Everything AP specific is in this folder; there is no AP code
behind it. It replaces the hard-coded `app/ap_skills` pipeline one workflow at a time (generic AP plan, Phase 4). The old agent and
its workflows are not changed by anything here.

```
agent.yaml               settings, tools, the PO master (records), this workflow's tickets, inputs, routing, display
instructions.md          the flow: read, classify, read the invoice, find the PO, check duplicates and terms, answer
output.schema.json       the answer, plus the platform-computed scores, decision and AP result (ap_result)
skills/                  classify-document, read-invoice, po-match, duplicates, payment-terms, output-fields (always on)
validators/<group>.yaml  A1 structure and labels, A2 PO answer, A3 duplicates and terms, A4 vendor master, A5 GL coding, A6 goods receipts, A7 matter
```

Loader: `../directory.py`; `builtin_definition("ap-invoice")`, `builtin_definition_text("ap-invoice")` (YAML for `import_definition`).

## The PO master
`records` lists one source, `po_master`, on the form "PO Master" (the AP agent's standard master). A workflow with another master (for
example "Invoice Process_MF") sets that form name when the agent is installed for it. Every field of the entry is returned, so the model
can copy any master's columns (PO Amount or Gross Amount, a vendor code and a vendor name, PO Line Item or PODetail) into the standard
`po` fields. That replaces the per-master column fallbacks of the old agent.

A workflow may keep its PO master (and its vendor master) in a table of Settings > Tables instead: choose the table under "Master data" in
the AP step. One row per purchase order, with the order lines in a column of type Table. Nothing else in this agent changes.

### Sandbox: a missing PO
A new sandbox has no purchase orders, so every invoice would end as "PO not found". `po_master` therefore has `sandbox_add`: in a workspace
whose catalog `Environment` is `sandbox`, and only when the workflow keeps its PO master in a table, the run also gets the tool `add_record`
and the instructions written under `sandbox_add`. When `find_record` finds nothing, the model records one row from the invoice and goes on as
for a found PO; an invoice without a PO number gets the next `AUTO-0001` number. The model does not always do this by itself, so the
check `A2-SANDBOX-PO-ADDED` sends back an answer that says "PO not found" without trying `add_record` (the calls are in `po_adds`).
Nothing is written during the run: the row travels in `table_changes`, and the API adds it when the run passed its checks, after checking again that the workspace is a sandbox and the table is a
master of that step. It is never added twice, and a table filled from another system is never changed. The ticket's comment says what was
added. Every other run is the same as before: no tool, no extra instructions.

## Vendor master (optional)
`records` also lists `vendor_master` with `optional: true` and no form: each workflow chooses its own vendor master in the AP step's
"Master data" (`recordSources`, sent as `overrides.record_sources`). A run whose workflow chose none does not have it (the runner
removes it and tells the model so), and the supplier is checked against the PO only, as before. With one, the model (skill
`vendor-check`) reads the supplier's tax ID and vendor code from the invoice and searches the master with `find_record` by vendor code,
then tax ID, then name (exact matches), copies the entry into `vendor_check.master` and lists the details that differ (`mismatches`:
name, tax ID, vendor code, address). The platform turns it into `supplier_validation`: ACTIVE (found, details agree), MISMATCH,
INACTIVE (the master's status says so) or NOT_FOUND, with `vendor_master_match`, `matched_by`, `vendor_master_record` and the reason.
The vendor master check does not change the decision or the score (the PO supplier check still does).

## GL coding (optional)
`records` lists `gl_master` with `optional: true` and `text_search`: each workflow chooses its chart of accounts under "Master data" in the AP
step, as a table of Settings > Tables (one row per GL account: its number, its name and, if useful, a category or a description). A run whose
workflow chose none has no GL tool, no GL instructions and `gl_lines` stays empty. With one, the model calls `search_records` once for all
lines and lists in `gl_lines` the account of each line that has a fitting one. The checks A5-* refuse an answer without a search and an
account that is not in an entry the search returned, so an account cannot be invented.

The platform fills `gl_account`, `gl_name` and `gl_reason` of every invoice line (a form's line grid can be mapped to them) and
`ap_result.gl_matching`: `status` MATCHED (every line has an account), PARTIALLY_MATCHED or NOT_MATCHED, `account` (the first account, `+n`
when there are more), `reason` and `lines`. It is null without a GL master. Unlike the old `gl_match`, GL coding does not change the decision
or the score. Not included: learning from earlier invoices, and splitting one line over several accounts.

## Goods receipts: 3-way matching (optional)
`records` lists `goods_receipt_master` with `optional: true`: each workflow chooses its own under "Master data" in the AP step (one row per
receipt with a list of received lines, or one row per received item). A run whose workflow chose none has no text about it, `receipt_check`
stays empty and matching is 2-way. With one, the model searches it by the PO number, copies every receipt into `receipt_check.receipts`, says
which invoice line each received line belongs to, and lists the lines that are not goods (`not_goods`: freight, services, fees).

The platform adds up all receipts and compares them with what is billed; invoice lines that bill the same PO line are added up too. The checks
A6-* refuse a missing or repeated receipt, a receipt of another PO and a quantity that is not in the master. `ap_result.receipt_matching` has
`status`, `reason`, `receipts` and `lines` (billed, received and the result of each line):

| Status | Meaning | Decision |
|---|---|---|
| MATCHED | Everything billed was received | unchanged |
| NOT_NEEDED | The invoice bills no goods | unchanged |
| BILLED_MORE | A line bills more than was received | MATCHED becomes PARTIALLY_MATCHED |
| NO_RECEIPT | No receipt for this PO | MATCHED becomes PARTIALLY_MATCHED |
| NOT_VERIFIED | A goods line has no quantity, or there are more than 20 receipts | MATCHED becomes PARTIALLY_MATCHED |

It never makes a decision better, and the score does not change. The old `grn_match` used a score and could end as NOT_MATCHED.
Limits: each invoice is compared with everything received for the PO, not with what earlier invoices already billed; units are not
converted; a ticket is not checked again when a receipt arrives later.

## Matter validation (optional)
`records` lists `matter_master` with `optional: true`: a law firm chooses its list of matters (client cases) under "Master data" in the AP step
(matter number, client name and, if useful, a status). A run whose workflow chose none is not asked for `matter_check`. With one, the model
reads the matter number from the invoice and looks it up with `find_record`, by number only. The checks A7-* refuse a matter, a client or a
record that the search did not return, and a found matter that is not the one on the invoice.

The result is `ap_result.matter_validation`, in the old agent's shape:

| Status | Meaning | Decision |
|---|---|---|
| MATCHED | The matter is in the list | unchanged |
| MISSING | The invoice shows no matter number | unchanged |
| NOT_IN_MASTER | The matter is not in the list | MATCHED becomes PARTIALLY_MATCHED |
| INACTIVE | The matter is closed or inactive | MATCHED becomes PARTIALLY_MATCHED |
| NOT_CHECKED | The list could not be read | MATCHED becomes PARTIALLY_MATCHED |

A form can be filled from `matter_check.matter_number` and `matter_check.client_name`. Limits: one matter per invoice, and an invoice without
a PO is still NOT_MATCHED.

## Earlier tickets
`tickets` lists one source, `this_workflow`: earlier tickets of the workflow the run works on (the current ticket is never returned). The
duplicate check searches it with `search_tickets` by the form's invoice number field, and by the supplier field for near-duplicates.

## Who does what
- **The model** reads the invoice, looks up the PO with `find_record` by the invoice's PO number, copies it into `po`, pairs each invoice
  line with a PO line (`po_line`) and judges two similarities: the supplier (`vendor_similarity`) and each line's description
  (`description_similarity`). It searches earlier tickets for a duplicate (`duplicate`), and turns the payment terms into a basis and a
  number of days (`terms`). It writes the dates exactly as printed. It does not send the decision.
- **The platform** (computed fields, the same rules as the old `po_match`) works out every score and the decision:
  - number score (`_field_score`): both missing 100, one missing 0, within 1 % 100, within 5 % 80, else 0;
  - line quantity (`quantity_used`): the quantity read, or amount / price when no quantity was read, or when quantity x price
    does not give the amount and amount / price is a whole number (a misread quantity). The scores, the back order and the
    extracted invoice use it, so a lost quantity is not a back order;
  - supplier similarity (`ap_vendor_similarity`): the model's `vendor_similarity`, unless the platform's name check
    (`name_similarity`: letter pairs, ignoring case, spaces, punctuation and Ltd/Inc; a different first word caps it at 0.5) is
    under 0.6: then that lower value. "Vertex Industrial Supply" vs "Vertex Logistics Services" is a mismatch whatever the model says;
  - line score: the average of description, quantity, price and amount (0 without a PO line);
  - match score: PO found 30 + 30 x supplier similarity + 30 when the totals agree within 2 % + 10 x the average line score;
    no PO or PO not found = 0;
  - PO decision: 80 and over MATCHED (only with a PO amount and a supplier similarity of at least 0.85), 50 and over PARTIALLY_MATCHED,
    else NOT_MATCHED;
  - supplier check (`vendor_validate`): ACTIVE when the PO's supplier is the same (similarity 0.85 and over), MISMATCH when not (the
    decision then is NOT_MATCHED), MISSING without a supplier on the invoice, UNVERIFIED without a PO (there is no vendor master);
  - final decision (`finalize_decision`): NON_INVOICE for a non-invoice; DUPLICATE when an earlier ticket is the same invoice; else the
    PO decision after the supplier check, with a possible duplicate lowering MATCHED to PARTIALLY_MATCHED;
  - back order (`backorder_detect`): PO lines the invoice does not bill (NO_MATCHING_INVOICE_LINE) or bills short (SHORT_SHIP), only
    when the PO matched at least partially; the recommendation is then WAIT_FOR_BALANCE (it does not change the decision);
  - dates: the printed invoice, due and PO dates become YYYY-MM-DD with one fixed rule (`iso_date`): a numeric date with both parts
    <= 12 (12/05/26) is read in the order the document's other dates show (a part over 12), else day first; not a real date = empty;
  - payment terms and due date (`payment_terms`): the invoice's terms, else the PO's; the due date is the printed due date (as
    YYYY-MM-DD) when there is one, else the invoice date plus the days.
  - a gross PO amount (`total_is_gross`) is compared with the invoice's amount before tax (the subtotal, else total minus tax).

## The AP result (`ap_result`)
A node with `apResult: {"enabled": true, "path": "ap_result"}` stores `ap_result` as the ticket's `agent_data_validation` row, the row
Decision Details, the AP Dashboard, the Matched Status columns and the Agent Activity report read. It has the shape of the old agent's
`AIAGENTResponse` (`app/ap_skills/agent_validation_response.py`). The model never writes it. It carries the decision label, the score,
the side-by-side field and line matching, `po_row`, `source_type` ("EZOFIS DB", or "Not validated" without a PO), the payment terms,
the supplier check, the duplicate errors, the back order and the extracted invoice. The tests run the old agent's `vendor_validate`,
`backorder_detect` and payment-terms code on the same invoice and compare every block with `build_aiagent_response`.

Known differences from the old agent:
- Similarities come from the model, not from the old name-similarity code: the supplier and description scores can differ a little.
  The old agent also gives a description 100 for a pair its own model made; here the model's similarity is used.
- Line pairing is the model's (`po_line`); the old agent paired by description and, for kits, by its own model. The back order adds
  up every invoice line billed against a PO line; the old agent took one invoice line per PO line (a kit's first piece).
- Duplicates: an earlier ticket of this workflow with the same invoice number (the platform also marks it from the `search_tickets` hits it keeps in `searches`, field `ap_duplicate_of`, so a model that misses it cannot drop the duplicate) (the old agent also looked at its own run
  history and an invoice-history API). A possible duplicate needs a very similar number from the same supplier with the same total.
- Without a vendor master chosen for the workflow and without a PO, the supplier is UNVERIFIED (the old agent could ask a vendor-master
  API). With one, the vendor master result replaces the PO supplier check in `supplier_validation` (as the old agent's vendor master did).
- "PO Number" scores 100 when the invoice and the PO both have one (the PO was found by that number); "Currency" is 100 when the codes
  are equal, else 0 (the old agent used a text similarity).
- The decision label uses the default AP labels (Matched, Partially Matched, Not Matched, Duplicate, Non-Invoice), not a tenant's
  Catalog `review_labels` override.
- Empty text values are `null` in the AP result, as in the old one; empty values of the model's own `invoice` are `""`. Without a PO,
  `po_row` is `null` (the old agent leaves the key out).
- Amounts in `Extracted Invoice JSON` and the matching rows are numbers (1250.5); the old agent writes text ("1250.50"). The screens
  format money themselves; check Decision Details and the list columns on nonprod (4d).
- `matter_validation` is the old agent's default "not present" block when the workflow chose no matter master. The statuses MISSING,
  INACTIVE and NOT_CHECKED are new.

## Form fields
The agent's answer fills a workflow's form through the node's `form.mapping` (dotted paths such as `invoice.total`, `ap_label`,
`ap_terms_raw`). `invoice.bill_to_address` and `invoice.notes` exist for forms with Bill-To and Notes fields (Invoice Process has both).
Addresses and the buyer are refused when they start with their printed label ("Ship-To Address 205 Oak Road"), which the nonprod test
showed the model can copy from OCR text. They are not part of `ap_result` (the old agent's AIAGENTResponse has neither).

## Work packages
| | What | Status |
|---|---|---|
| 4a | Classify, read the invoice and lines, the output contract, `ap_result`, structure checks | merged (#713) |
| 4b | PO match: `find_record` on the PO master, line pairing, field and line matching, score, decision, `po_row` | merged (#715) |
| 4c | `search_tickets` duplicates, supplier check, back order, payment terms and due date, the full decision | merged (#717) |
| 4d | Nonprod test: a copy of Invoice Process with this agent, `apResult` on and a 13-field form mapping; two tickets Matched | done (30 Nov 2026) |
| 4e | `bill_to_address` and `notes`; addresses and the buyer without their printed labels (checks A1-NO-LABEL-*) | merged (#727) |
| 4f | Supplier check in the vendor master each workflow chooses (optional `vendor_master`, `vendor_check`, checks A4-*) | this package |

Left out: SAP/HANA lookups.
