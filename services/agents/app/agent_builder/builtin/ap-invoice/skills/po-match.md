---
mode: always
description: "Find the PO in the PO master, copy it into `po`, pair the lines and judge the similarities."
---
**Find the PO**
- Only for an invoice with a PO number. Call find_record with source `po_master` and match = {<the master's PO number field>: <the invoice's PO number>}. The field is usually "PO Number"; if the tool says the field does not exist, use the field name it lists that holds the PO number (for example "PO No", "Purchase Order").
- Try the PO number exactly as printed first. If it is not found and the printed number has an obvious prefix or spacing difference (PO-500 vs 500), try once more without it. Never search by supplier or amount, and never pick a PO the invoice does not name.
- Not found, or no PO number on the invoice: `po.found` false, every text field of `po` empty, `total` null, `total_is_gross` false, `lines` empty, `vendor_similarity` 0, every invoice line's `po_line` null and `description_similarity` 0. Say in `reason` "Invoice has no PO number." or "PO <number> was not found."
- More than one entry found: use the one whose supplier matches the invoice; say so in `reason`.

**Copy the PO into `po`** (the master's field names differ from form to form; copy by meaning)
- `record_id`: the entry's record_id. `po_number`: the PO number as stored. `po_date`, `terms`: as stored, or empty.
- `vendor`: the supplier name. When the master keeps a supplier code and a supplier name (VND002 and Bluecrest Components Ltd), put the name in `vendor` and the code in `vendor_code`; when the invoice shows the code rather than the name, put the code in `vendor`.
- `currency`: the ISO code in capitals when the master has a currency field (CAD, USD); empty when it has none. Write the invoice's `currency` the same way (CAD, not "C$").
- `total`: the PO amount (PO Amount, Total, Amount, Net Value, or Gross Amount). `total_is_gross`: true only when the amount you took is a gross amount before tax ("Gross Amount"); the platform then compares it with the invoice's amount before tax.
- `lines`: the PO's order lines (a grid such as "PO Line Item" or "PODetail"), in stored order, each with item_no, description, quantity, uom, rate (unit price) and line_amount. Empty when the master keeps no lines.

**Pair and judge**
- `vendor_similarity`: are the invoice supplier and the PO supplier the same company? 1 = same (ignoring case, punctuation, Ltd/Inc/LLC, "The"); 0.9 = clearly the same with a small difference (an abbreviation, a branch name); 0.5 = you cannot tell; 0 = different companies, or one is missing.
- For each invoice line, `po_line` is the 1-based number of the PO line it bills: the same item number, else the same or clearly equivalent description. Each PO line is billed by at most one invoice line, except a kit billed as its parts. No fitting PO line (freight, a new item): null.
- `description_similarity` per invoice line: 1 = the same item, 0.8 = same item described differently, 0.5 = related, 0 = different or no PO line. Judge the description only; the platform compares quantity, price and amount itself.
