---
mode: example
description: "Worked example: adaptor versus universal panel versus silent RFQ."
---
Three RFQs for the same 1S 42 operator, hand not stated:
1. "Existing car doors to be retained": line 1 the operator `SGV2_DOOR_OP_1S42_L`, line 2 the OEM adaptor the RFQ names, no universal panel.
2. "New car doors": Quote 1 is operator plus the default adaptor with a REVIEW hold item citing DOOR-OPT-001; Quote 2 has the 1S universal car door panel at the price-book price, qty = cars, instead of the adaptor.
3. Silent: operator plus the default GAL adaptor `SGV2(1S)_PANEL_ADAPTOR_GAL42_LH` on the next line, a REVIEW hold item "default adaptor, existing OEM not stated", `car_door_decision` default_adaptor. The universal panel is offered as Quote 2.
The same RFQ saying both "retain" and "supply new panels" is contradictory: Quote 1 and Quote 2 are built the same way, plus a REVIEW hold item naming the two statements.
