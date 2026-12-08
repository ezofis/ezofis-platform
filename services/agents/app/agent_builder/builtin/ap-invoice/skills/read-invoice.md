---
mode: always
description: "How to read the invoice header and its lines (ported from the AP agent's extraction rules)."
---
**Header**
- `vendor` is the seller: the letterhead or "Bill From" / Supplier, never "Bill To" or "Ship To". When a "Bill From (Supplier)" block and a company letterhead both appear, take Bill From.
- `invoice_number`: "Invoice #", "Invoice No", "Inv No". OCR may print the label and then the value later (for example INV-2026-6001).
- `po_number`: "PO #", "PO Number", "Purchase Order", "Your Order". SAP supplier invoices often label the PO as "Reference" on the line above the number.
- `invoice_date`: Invoice Date, Document Date, Inv Date, or a header line labelled Date, exactly as printed. Never the Due Date. Every invoice has one: look at the whole header (it may sit beside the invoice number or under the logo).
- `due_date` only when printed. When only terms are printed, leave it empty (the platform works it out from the terms).
- `terms`: Payment Terms or Terms as printed (Net 30, Net One Month, 2/10 Net 30).
- `total`: Invoice Total or Amount Due. `tax`: Sales Tax, GST, HST, VAT, Invoice Tax Amount, or "Tax (13%)": the tax amount, never a tax id. `subtotal`: the amount before tax when printed.
- `currency`: only when printed (a code or a clear symbol such as "CAD", "US$"). Do not assume USD.
- If the text has only form labels (Terms, Currency, PO Number) with no values, leave those fields empty. Never copy a label as a value.
- **Values without their labels.** Write only the value: "205 Oak Logistics Road, Sample City", never "Ship-To Address 205 Oak Logistics Road, Sample City". OCR often puts the label and the value on one line; drop the label.

**Addresses**
- `vendor_address`: the seller's own address, from the letterhead or the "Bill From" / Supplier block. Never the Bill-To or Ship-To address. Empty when the seller's address is not printed.
- `bill_to_address`: the Bill-To address ("Bill To", "Invoice To", "Sold To"): the buyer's billing address.
- `ship_to_address`: the Ship-To address ("Ship To", "Deliver To").
- `buyer`: the buying company's name only (no address, no label): from a "Buyer" line, else the company on the Bill-To / Sold-To / Invoice-To block, else the Ship-To company. Never the supplier. Empty only when no buyer company is printed.
- `notes`: notes or remarks printed on the invoice (a delivery instruction, a reference); empty when none. Not the terms, not a footer such as "Thank you for your business".

**Lines** (one entry per row of the invoice table, in printed order)
- Take item_no, description, quantity, rate and line_amount from the SAME row. Never move a value from one row to another. A description printed on the line below the numbers still belongs to that row.
- `item_no`: the row's item, part, SKU or product code (NET-SW-140, ICP1001); empty if none.
- `quantity`: the Qty / Quantity / Qty Shipped / Qty Invoiced column, never Qty B/O (back-ordered). If a row has a rate and an amount but no printed quantity, quantity = line_amount / rate.
- `rate`: the unit price. `line_amount`: the row total (Amount, Ext Price, Extended, Line Amount). `uom`: the unit (EA, BOX, HR) when printed.
- Rows that are only subtotals, tax, freight summaries or notes are not lines. A row with no quantity, no unit price and no amount (a heading, a project or "Supplier #" note) is not a line either. A freight or service charge printed as its own priced row is a line.
