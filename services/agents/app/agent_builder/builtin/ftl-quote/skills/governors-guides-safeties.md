---
mode: on_demand
description: "Governors and tension, OL100, car safeties, guides."
---
- Governors OL35-MT (manual trip), OL35-RC (remote control: FTL's standard), OL35-RE (remote plus encoder); type, hand and speed come from the RFQ. Each governor has its own `WG_OL35_TENSION_SHEAVE_SWINGARM` line (category governor_tension), same quantity.
- OL100 (high capacity, gearless) and its tension assembly are HELD for technical review (conflict I-006, open; find related rules with search_rules): no line.
- Car safeties (SGB01/02/03, CSGB, with or without synchronization) are never auto-selected or priced. Record a HOLD item "technical review required" listing what is needed: speed, load, rail type, Fmax, linkage. In `estimator_alignment` the Qualify safety item is `held`.
- Roller guides are quoted only when the spec calls for guide replacement, in sets of 4 pieces.
Roller guide WRG_MOTION_GEAR150HD has no approved price: always a hold item, never a line. Car safeties: conflicts I-008 and I-016 (open): engineering selects the model; cite them in the hold item.
