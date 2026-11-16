---
mode: on_demand
description: "Operator, clutch, restriction line, detector, programming tool per opening; the car door rule."
---
Door hardware is counted per OPENING (a car with a rear door has two openings, two complete sets). Per SGV2 operator:
- exactly ONE clutch with its car-door interlock (`SGV2_CLUTCH_<OEM>_<hand>`), its own code and price;
- ONE `SGV2_CAR_DOOR_RESTRICTOR` line at $0.00, description "SGV2 Car Door Restriction Function - Included", category restriction_function (a customer-facing value line, not a BOM item; the only legal $0 line);
- one detector `FS_VISIONPLUS_3D_CAR_DOOR_DET` (category door_protective_device) per opening ONLY when the spec or the customer's email calls for a 3D door-edge detector. If the customer says detection is not required from FTL, leave it out. Never add a separate detector power supply automatically (its price-book status is DO NOT AUTO-ADD); say in `internal_notes` that one is added only when an approved integration requires it.
- `SGV2_DOOR_TOOLS` (programming tool, category door_tools): ONE per PROJECT at its price-book price, never free, never zeroed. If the RFQ says the customer already owns one, omit the line and say so.
If the door hand is not stated anywhere, use LH for every operator and clutch of the project, consistently, and note that hand must be confirmed before release. Never price both hands "to be safe".

Car doors (the RFQ's own wording decides):
- new or skinned doors in the base scope: universal car door panels (opening type, width x height, finish); no adaptor;
- existing doors definitely retained: the correct OEM panel adaptor (needs OEM, configuration, hand and the complete top-of-door bolt pattern); no universal panel;
- replacement only as an alternate: Quote 1 keeps the existing doors;
- silent: the default adaptor rule (priced and flagged; see `flag-dont-hold`): every operator gets a GAL adaptor of its door type (1S/2T/2C) and width and its own hand (LH when unknown) on the line directly below it; add a REVIEW hold item "default adaptor" with the rule id; do not hold the estimate for it;
- contradictory: do NOT choose; hold the car-door decision.
Never put an adaptor and a universal door on the same opening.

Hand conversion (I-010, open): only the approved 1S GAL conversion may be applied automatically; any other OEM/hand conversion is a REVIEW hold. Governor hand (I-007, open): type only at draft; add a REVIEW hold that the hand must be confirmed before the order code is released.
