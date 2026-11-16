---
mode: on_demand
description: "Customer fields, forwarded emails, payment terms."
---
Use the customer's own company, contact, phone and addresses whenever the RFQ states them; leave a field empty only when it is not stated anywhere. Never write TBD and never invent an address. FTL's RFQs usually arrive forwarded by an FTL employee: the outer From is FTL, the customer is the sender of the quoted message beneath it (company from the email domain or letterhead, name, phone and address from their signature). `steps.qualify.output.customer_name` is a hint, not a replacement for what the email says. Leave `payment_terms` empty unless the RFQ or a customer record states terms for THIS deal; never default to a common phrase.
