---
mode: always
description: "Payment terms as a basis and days, and the invoice date as YYYY-MM-DD (the platform works out the due date)."
---
- `terms` describes the invoice's payment terms; when the invoice states none, the PO's (`po.terms`); when neither does, basis empty and net_days null.
- `basis` and `net_days`: "Net 30", "N30", "30 days", "Payable within 30 days" -> NET, 30. "Net one month" -> NET, 30. "COD", "Cash on delivery" -> COD, 0. "Due on receipt", "Due upon receipt", "Immediate" -> DUE_ON_RECEIPT, 0. Terms with a discount ("2/10 Net 30") -> NET with the net days (30). Anything you cannot turn into a number of days (an end-of-month rule, a date) -> OTHER, null. A thank-you note or "as agreed" is not terms: basis empty.
- `invoice.invoice_date_iso`: the invoice date as YYYY-MM-DD. Convert month names and two-digit years (01-Nov-26 -> 2026-11-01). For a numeric date such as 03/04/2026, use the document's own convention (the supplier's country, other dates on the page); when you cannot tell day from month, leave it empty rather than guess.
- Do not work out the due date yourself: the platform adds the days to the invoice date. Keep `invoice.due_date` as printed (or empty).
