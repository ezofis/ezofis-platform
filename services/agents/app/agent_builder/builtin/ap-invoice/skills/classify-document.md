---
mode: always
description: "Invoice or not: what makes a document an AP invoice."
---
- **Invoice** (doc_type `invoice`): a supplier's bill asking to be paid: it has a seller (letterhead or "Bill From"), an invoice number, and an amount due or invoice total. Titles such as Invoice, Tax Invoice, Commercial Invoice, Supplier Invoice, Credit Note and Debit Note count; put the title in `invoice.document_type` (INVOICE, CREDIT NOTE, ...).
- **Not an invoice** (doc_type `other`): a delivery note, packing list or goods receipt (quantities, no amount due), a statement of account (a list of several invoices), a quotation or proforma, a purchase order, a remittance advice or payment receipt, an order confirmation, or an email or document that only talks about an invoice without containing one.
- An email with several attachments: classify by the invoice attachment. If no attachment is an invoice, the document is `other`.
- The word "invoice" alone does not make an invoice (a packing list may say "invoice to follow"). Decide by what the document is for.
- When you cannot read the document at all (empty or unreadable text), it is `other` with the reason "The document could not be read."
