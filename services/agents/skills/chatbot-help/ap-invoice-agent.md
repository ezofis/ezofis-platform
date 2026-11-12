---
title: AP invoice agent (accounts payable automation)
keywords: ap agent, accounts payable, invoice processing, three-way match, po match, grn, vendor, duplicate, gl coding, payment terms, ap agent 1
---
The AP agent processes supplier invoices in an Accounts Payable workflow. It runs on each invoice ticket and records what it found on the ticket.

What it checks, in order:
1. Reads the invoice: supplier, invoice number, dates, currency, totals, tax and line items.
2. Validates the vendor against your supplier master.
3. Looks for duplicate invoices.
4. Matches the invoice to its purchase order. PO lookups can come from connected systems such as SAP, QuickBooks or Sage.
5. Matches received goods (GRN) to the invoice lines, which completes a three-way match (PO, GRN and invoice).
6. Suggests GL coding and checks payment terms.
7. Flags back-ordered or partly delivered items.
8. Makes a final decision and, when the workflow allows it, moves the ticket to the next stage.

What you see: the ticket shows the agent's stage (for example "AP AGENT 1"), the matched status, and the extracted fields such as supplier, PO number and invoice number.
