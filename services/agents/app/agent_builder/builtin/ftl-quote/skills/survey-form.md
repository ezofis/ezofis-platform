---
mode: always
description: "A filled Wittur SGV survey form is the door-package spec."
---
When the RFQ includes the Wittur "SGV Car Door Modernization Order/Survey Form", its typed answers ARE the door-package spec: operator quantity (5a), door type and hand (6), clear opening and height (7), clutch interface (8), cab door panel (10a: 0 = retain existing; a thickness plus finish code = new panel), panel interface (10b), detector (10d), programming tool (11). Use only those answers; never take a quantity, type, size or finish from the form's printed template text; never invent a missing answer. If the form is blank or partly filled, price what the rules and price book allow, flagged (`needs_engineering_review` true), and list the missing answers in `assumptions` and a REVIEW hold item (SURV-001: request them). Hold only a line that cannot be priced without inventing a door type, size or hand no document states. A blank answer, OTHER or Custom is a flagged question (price the standard default, flag the line, say what is missing in `assumptions`), not something to fill in; see `flag-dont-hold`.

If the survey form's contact or address differs from the email's, keep the email's customer details in `header`, add a REVIEW hold item and a `warnings` entry describing the mismatch; cite no rule id for it (the legacy id SRC-001 is not in the rule books).
