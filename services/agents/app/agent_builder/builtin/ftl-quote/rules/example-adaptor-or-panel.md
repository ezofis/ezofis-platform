---
mode: example
description: "Worked example: adaptor versus universal panel versus silent RFQ."
---
Three RFQs for the same 1S 42 operator, hand not stated:
1. "Existing car doors to be retained": line 1 the operator `SGV2_DOOR_OP_1S42_L`, line 2 the OEM adaptor the RFQ names, no universal panel.
2. "New car doors": operator plus the 1S universal car door panel at the price-book price, qty = cars, no adaptor.
3. Silent: operator plus the default GAL adaptor `SGV2(1S)_PANEL_ADAPTOR_GAL42_LH` on the next line, a REVIEW hold item "default adaptor, existing OEM not stated", `car_door_decision` default_adaptor. The universal panel is offered only as Quote 2 when an approved recommendation row allows it.
The same RFQ saying both "retain" and "supply new panels" is contradictory: no panel line, `car_door_decision` unresolved, a HOLD item naming the two statements.
