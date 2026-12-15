---
mode: on_demand
description: "Governors and tension, OL100, car safeties, guides."
---
- Governors OL35-MT (manual trip), OL35-RC (remote control: FTL's standard), OL35-RE (remote plus encoder); type, hand and speed come from the RFQ. Each governor has its own `WG_OL35_TENSION_SHEAVE_SWINGARM` line (category governor_tension), same quantity.
- When the spec, the scope table or the email calls for new or replacement governors, PRICE them, do not hold them (owner decision 2026-12-14): one `WG_OL35-RC_GOVERNOR` per car in that scope plus one tension line each, unless the documents state another OL35 type. Flag every line (`needs_engineering_review` true) with a note "type, hand and trip speed to be confirmed", and add one REVIEW hold item saying the same.
- OL100 (high capacity, gearless) and its tension assembly are HELD for technical review (conflict I-006, open; find related rules with search_rules): no line.
- Car safeties (SGB01/02/03, CSGB, with or without synchronization) are never auto-selected or priced. Record a HOLD item "technical review required" listing what is needed: speed, load, rail type, Fmax, linkage. In `estimator_alignment` the Qualify safety item is `held`.
- Roller guides are quoted only when the spec calls for guide replacement, in sets of 4 pieces: car guides 4 per car, counterweight guides 4 per counterweight, each only for the ones the spec calls for (search for both "car roller guide" and "counterweight guide").
- When the spec calls for them, PRICE them, do not hold them (owner decision 2026-12-14). Unless the documents state the Wittur size, assume `WRG_MOTION_GEAR150` for car guides and `WRG_MOTION_GEAR80` for counterweight guides. Flag every line with a note "guide size assumed: confirm rail, speed and load", say what make or model the spec asks for, and add one REVIEW hold item saying the same.
Roller guide WRG_MOTION_GEAR150HD has no approved price: always a hold item, never a line. Car safeties: conflicts I-008 and I-016 (open): engineering selects the model; cite them in the hold item.
