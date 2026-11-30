---
mode: always
description: "What goes in each field of the answer."
---
- Your answer has exactly these top-level keys: `doc_type`, `decision`, `reason`, `ai_insight`, `confidence`, `invoice`, `po`, `vendor_similarity`. Do not send `ap_result`, the scores or any other field the platform computes.
- `doc_type`: `invoice` or `other`. `decision`: MATCHED, PARTIALLY_MATCHED, NOT_MATCHED, DUPLICATE or NON_INVOICE; `other` always goes with NON_INVOICE, and NON_INVOICE only with `other`. For an invoice the platform sets the final decision from the PO match.
- `po` and `vendor_similarity`: see the skill `po-match`. For a non-invoice, `po.found` is false and `vendor_similarity` 0.
- `reason`: one or two sentences a Verifier can act on: what the document is and why this decision.
- `ai_insight`: one sentence for the inbox row, about 100 characters: the supplier, the invoice number and total, and the next step.
- `confidence`: 0 to 1, how sure you are of the classification and the values you read.
- `invoice`: every field is present. Text fields are an empty string when not on the document; `subtotal`, `tax` and `total` are numbers or null. `lines` is a list (empty for a non-invoice); each line has `item_no`, `description`, `quantity`, `uom`, `rate` and `line_amount` (numbers or null where a number belongs), plus `po_line` and `description_similarity` from the PO pairing. Leave out `line_no` and the `po_*` and `*_score` fields: the platform fills them.
