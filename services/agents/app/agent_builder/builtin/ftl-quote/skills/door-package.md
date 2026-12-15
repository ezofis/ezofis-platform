---
mode: always
description: "Operator, clutch, restriction line, detector, programming tool per car door side; the car door rule; non-Wittur operators."
---
Door hardware is counted per CAR DOOR SIDE over all cars (front-only car 1 set, rear door 2); landings never multiply it (QTY-002). Per SGV2 operator:
- exactly ONE clutch with its car-door interlock (`SGV2_CLUTCH_<OEM>_<hand>`), its own code and price;
- one `SGV2_CAR_DOOR_RESTRICTOR` per operator, written as ONE line whose qty equals the operator quantity (2 operators = one line with qty 2), at $0.00, description "SGV2 Car Door Restriction Function - Included", category restriction_function (a customer-facing value line, not a BOM item; the only legal $0 line);
- one detector `FS_VISIONPLUS_3D_CAR_DOOR_DET` (category door_protective_device) per car door side ONLY when the spec or the customer's email calls for a 3D door-edge detector (a spec that asks for a new three-dimensional / 3D door protective device is calling for it: it belongs in Quote 1, not only in Quote 2). If the customer says detection is not required from FTL, leave it out. Never add a separate detector power supply automatically (its price-book status is DO NOT AUTO-ADD); say in `internal_notes` that one is added only when an approved integration requires it.
- `SGV2_DOOR_TOOLS` (programming tool, category door_tools): ONE per PROJECT at its price-book price, never free, never zeroed. If the RFQ says the customer already owns one, omit the line and say so.
If the door hand is not stated anywhere, use LH for every operator and clutch of the project, consistently, and note that hand must be confirmed before release. Never price both hands "to be safe".

Car doors (DOOR-OPT-001): Quote 1 KEEPS the existing car doors, whatever the RFQ says; Quote 2 has new ones (see `variants`). In Quote 1:
- the RFQ names the existing doors as retained: no adaptor when a retained OEM clutch solution applies (`CLUTCH-AMD-001`); otherwise the OEM panel adaptor (needs OEM, configuration, hand, bolt pattern);
- silent, or the RFQ asks for new, replaced or skinned doors, or says both: the default adaptor rule (priced and flagged; see `flag-dont-hold`): every operator gets a GAL adaptor of its door type (1S/2T/2C) and width and its own hand (LH when unknown) on the line directly below it; add a REVIEW hold item "default adaptor" with the rule id; do not hold the estimate for it;
- when the RFQ asks for new doors, also add a REVIEW hold item citing DOOR-OPT-001: "Quote 1 keeps the existing car doors; the new doors the request asks for are in Quote 2".
Car doors requested with NO door operator are quoted in Quote 1 (universal panels; 2 per car door side for 2C/2T, 1 for 1S).

Operator named in the spec is not a Wittur part: owner override SUBST-001 (2026-11-20; FTL confirmation pending). Quote the Wittur SGV2 kit of the stated door type, width and hand (operator, clutch, restriction line, one tool, detector when asked), every line flagged with a note naming the operator the spec asks for, and ONE REVIEW hold item 'substitution approval' citing SUBST-001 (QUAL-001, DOOR-003, BUNDLE-001 no longer hold the package for this). Hold a single line only when a rule says it cannot be priced; treat every car alike.

Hand conversion (I-010, open): only the approved 1S GAL conversion may be applied automatically; any other OEM/hand conversion is a REVIEW hold. Governor hand (I-007, open): type only at draft; add a REVIEW hold that the hand must be confirmed before the order code is released.
