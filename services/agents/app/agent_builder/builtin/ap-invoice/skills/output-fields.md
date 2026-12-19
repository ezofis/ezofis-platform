---
mode: always
description: "What goes in each field of the answer."
---
- Your answer has exactly these top-level keys: `doc_type`, `reason`, `ai_insight`, `confidence`, `invoice`, `po`, `vendor_similarity`, `terms`, `duplicate`, `vendor_check`, `gl_lines`, `receipt_check`. Do not send `decision`, `ap_result`, the scores or any other field the platform computes: the platform sets the decision from your answer.
- `doc_type`: `invoice` or `other`.
- `po` and `vendor_similarity`: see the skill `po-match`. For a non-invoice, `po.found` is false and `vendor_similarity` 0.
- `vendor_check`: see the skill `vendor-check`; for a non-invoice, or without a vendor master in this run, `checked` and `found` are false and the master part is empty.
- `gl_lines`: an empty list, unless the instructions have a section "GL coding"; then follow that section.
- `receipt_check`: `receipts` and `not_goods` are empty lists, unless the instructions have a section "Goods receipts"; then follow that section.
- `duplicate`: see the skill `duplicates`; both fields empty when there is no duplicate. `terms` and the dates: see the skill `payment-terms`. Leave out `invoice.invoice_date_iso`: the platform fills it.
- `reason`: one or two sentences a Verifier can act on: what the document is and why this decision.
- `ai_insight`: one sentence for the inbox row, about 100 characters: the supplier, the invoice number and total, and the next step.
- `confidence`: 0 to 1, how sure you are of the classification and the values you read.
- `invoice`: every field is present (including `bill_to_address` and `notes`). Text fields are the value only, without its printed label, and an empty string when not on the document; `subtotal`, `tax` and `total` are numbers or null. `lines` is a list (empty for a non-invoice); each line has `item_no`, `description`, `quantity`, `uom`, `rate` and `line_amount` (numbers or null where a number belongs), plus `po_line` and `description_similarity` from the PO pairing. Leave out `line_no` and the `po_*` and `*_score` fields: the platform fills them.
