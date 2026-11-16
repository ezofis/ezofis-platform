---
mode: on_demand
description: "Quote 2 (FTL recommended) and Quote 3 (alternate): how to derive them with derive_variant, the facts to pass, and the compare card."
---
Variants are derived by the platform from the approved rules (QUOTE-002 for Quote 2, QUOTE-003 for Quote 3) kept in the `ftl-recommendations` table; you do not decide which upgrades exist. After Quote 1 is final:
1. Call `derive_variant` with `table` `ftl-recommendations`, `price_table` `ftl-price-book`, `variant` 2, `lines` = Quote 1's lines (`code`, `category`, `qty`, `unit_price`, `description`) and `facts` read from the RFQ (true or false):
   - `rfq_replaces_doors`: the specification itself replaces or skins the car doors (they are then in Quote 1);
   - `rfq_prices_doors_as_alternate`: new car doors are requested only as an alternate;
   - `car_door_statement_contradictory`: the RFQ contradicts itself about the car doors;
   - `rfq_calls_for_3d_detector`: the specification or email calls for a 3D door-edge detector;
   - `detection_not_required_from_ftl`: the customer says detection is not FTL's scope.
2. For Quote 3 call it again with `variant` 3, the same facts, and `compare_with_lines` = Quote 2's lines when Quote 2 was generated (a result equal to Quote 2 is no extra option).
3. If `status` is `generated`: copy `lines` into the variant (keep Quote 1's lines unchanged, the added lines are flagged for review already; give every line `line_no` and `trace`), `reason`, and `rule_ids`; compare `added` / `removed` come from the result and `subtotal_delta` is the difference before tax. If `no_valid_option`: copy the `reason`, empty `lines`, `rule_ids` empty. `skipped` says why a rule did not apply (for example 2C/2T universal doors are held while I-004 is open): mention it in `internal_notes` when it matters.
A Quote 3 that the tool cannot derive but the RFQ clearly defines (an alternate that is not a car-door swap) is `alternate_manual`: no lines, the alternate quoted in `reason`, rule QUOTE-003. Never invent an upgrade, never reuse Quote 1's total for another variant.
`compare` has two items (variants 2 and 3): `added` and `removed` as above (empty for a variant that is not generated), `changed` lists configuration changes (for example "Car door: panel adaptor -> universal car door"), `summary` one sentence. `total_delta` is computed.
