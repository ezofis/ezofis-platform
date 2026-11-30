---
mode: always
description: "Find an earlier ticket for the same invoice (search_tickets on this workflow)."
---
- Only for an invoice with an invoice number. Call search_tickets with source `this_workflow` and match = {<the form's invoice number field>: <the invoice number>}. The field is usually "Invoice No" or "Invoice Number"; if the tool says the field does not exist, use the field name it lists that holds the invoice number. The ticket you are working on is never returned.
- **Duplicate:** an earlier ticket has the same invoice number (case and spaces ignored) and the same supplier, or its supplier is not filled in. Put that invoice number in `duplicate.duplicate_of`. An earlier ticket with the same number from a clearly different company is not a duplicate.
- **Possible duplicate:** no exact duplicate, but an earlier ticket from the same supplier has a very similar invoice number (INV-1001 and INV1001, 1001 and 0001001) and the same total. To find one, search once more with match = {<the form's supplier field>: <the supplier as printed>} and compare the newest results. Put that ticket's invoice number in `duplicate.possible_duplicate_of`.
- Nothing found, no invoice number, or not an invoice: both fields empty. Never guess a duplicate without a ticket that shows it.
- Say in `reason` when you found a duplicate or a possible duplicate, and which ticket.
