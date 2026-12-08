---
mode: always
description: "Payment terms as a basis and days (the platform converts the dates and works out the due date)."
---
- `terms` describes the invoice's payment terms; when the invoice states none, the PO's (`po.terms`); when neither does, basis empty and net_days null.
- `basis` and `net_days`: "Net 30", "N30", "30 days", "Payable within 30 days" -> NET, 30. A bare number of days printed as the terms ("31", "45 days") -> NET with that number. "Net one month" -> NET, 30. "COD", "Cash on delivery" -> COD, 0. "Due on receipt", "Due upon receipt", "Immediate" -> DUE_ON_RECEIPT, 0. Terms with a discount ("2/10 Net 30") -> NET with the net days (30). Anything you cannot turn into a number of days (an end-of-month rule, a date) -> OTHER, null. A thank-you note or "as agreed" is not terms: basis empty.
- Dates: write `invoice.invoice_date`, `invoice.due_date` and `invoice.po_date` exactly as printed (12/05/26, 05-Dec-26). Do not convert or reorder them: the platform turns them into YYYY-MM-DD with one fixed rule.
- Do not work out the due date yourself: the platform uses the printed due date, or adds the terms' days to the invoice date.
