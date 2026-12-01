---
mode: always
description: "Check the invoice supplier in the vendor master (only when `vendor_master` is available in this run)."
---
**Read from the invoice (always)**
- `invoice_tax_id`: the supplier's tax number as printed (Tax ID, VAT No, GST/HST No, ABN, EIN, TIN, Business No), never the buyer's. Empty when not printed.
- `invoice_vendor_code`: the number the supplier is known by, as printed (Vendor No, Supplier No, Vendor ID, Supplier Code). Empty when not printed.

**Not checked** (`checked` false, `found` false, `matched_by`, `record_id` empty, every `master` text empty, `master.active` null, `mismatches` empty)
- when the section "Optional master forms in this run" says `vendor_master` is not chosen for this workflow (do not call find_record with it);
- for a document that is not an invoice; or when the invoice shows no supplier name, tax ID or vendor code.

**Search** with find_record, source `vendor_master`, in this order; stop at the first entry found:
1. the vendor code (`invoice_vendor_code`, else `po.vendor_code`) in the master's vendor code field;
2. `invoice_tax_id` in the master's tax ID field;
3. `invoice.vendor` exactly as printed in the master's name field; if not found and the name ends with a company suffix (Ltd, Inc, LLC), try once more without it.
The fields are usually "Vendor Code", "Tax ID" and "Vendor Name"; if the tool says a field does not exist, use the one it lists that holds the same thing. Skip a step when you have no value for it or the master has no such field. More than one entry found: use the one whose name or tax ID is the invoice's.

**Found**: `checked` true, `found` true, `matched_by` = `vendor_code`, `tax_id` or `name` (the step that found it), `record_id` from find_record. Copy the entry into `master` by meaning: `name`, `tax_id`, `vendor_code`, `address` (as stored, or empty), `active` false when its status says inactive, blocked, on hold or closed, true when active, null when there is no status field.

**Compare** the invoice with the entry: name with `invoice.vendor`, tax_id with `invoice_tax_id`, vendor_code with `invoice_vendor_code`, address with `invoice.vendor_address`. Add one item to `mismatches` (`field`, `invoice_value`, `master_value`, both as written) only when BOTH have a value and they really differ:
- name: a different company (ignore case, punctuation, Ltd/Inc/LLC, "The");
- tax_id, vendor_code: different after removing spaces, dashes and dots;
- address: a different street, number or city (ignore line breaks, abbreviations such as St/Street, a missing country or postcode).

**Not found** after every search: `checked` true, `found` false, the rest empty.
