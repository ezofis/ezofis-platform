---
mode: always
description: "Find an earlier ticket for the same invoice (search_tickets on this workflow)."
---
- Always call search_tickets once before submit_output (the answer is refused until you do). For an invoice with an invoice number, call search_tickets with source `this_workflow` and match = {<the form's invoice number field>: <the invoice number>}. The field is usually "Invoice No" or "Invoice Number"; if the tool says the field does not exist, use the field name it lists that holds the invoice number. The ticket you are working on is never returned.
- **Duplicate:** an earlier ticket has the same invoice number (case and spaces ignored), like the old AP agent. Put that invoice number in `duplicate.duplicate_of`. The platform also checks this itself: when your invoice-number search found an earlier ticket, the decision is DUPLICATE and `reason` starts with "Duplicate of ...", even if you left the field empty.
- **Possible duplicate:** no exact duplicate, but an earlier ticket from the same supplier has a very similar invoice number (INV-1001 and INV1001, 1001 and 0001001) and the same total. To find one, search once more with match = {<the form's supplier field>: <the supplier as printed>} and compare the newest results. Put that ticket's invoice number in `duplicate.possible_duplicate_of`.
- No invoice number, or not an invoice: still search once, by the form's supplier field and the supplier as printed (or the invoice number if that is all there is), and leave both fields empty.
- Nothing found, no invoice number, or not an invoice: both fields empty. Never guess a duplicate without a ticket that shows it.
- Say in `reason` when you found a duplicate or a possible duplicate, and which ticket.
