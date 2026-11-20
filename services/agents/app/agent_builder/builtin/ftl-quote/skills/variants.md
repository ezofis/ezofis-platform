---
mode: always
description: "Quote 2 (FTL recommended) and Quote 3 (alternate): calling derive_variant, setting each fact, using its result verbatim, and the compare card."
---
FTL's written rule: Quote 2 is Quote 1 plus ONLY the branches an approved FTL rule authorises (QUOTE-002); no upgrade is ever invented to raise the quote value. Quote 3 is only a real alternate defined by the RFQ, the consultant or the customer (QUOTE-003); a third quote is never filled for the sake of having three. The approved rules are the rows of `ftl-recommendations`; the tool `derive_variant` applies them. You do not decide which upgrades exist, and you do not add a variant by hand.

## What to do, in order
1. Build Quote 1 and its hold items first.
2. Call `derive_variant` TWICE (both are required): `table` `ftl-recommendations`, `price_table` `ftl-price-book`, `lines` = Quote 1's lines (`code`, `category`, `qty`, `unit_price`, `description`, exactly as in Quote 1), `facts` = the five facts below (every fact FALSE unless the documents state it) and, for every fact you set TRUE, `evidence` = `{fact: {doc_id, page, quote}}` (the tool checks that the quote is in that document and refuses a true fact without it), with `variant` 2, then with `variant` 3 (add `compare_with_lines` = Quote 2's lines when Quote 2 came back generated).
   If Quote 1 has no lines at all, pass its first hold item as the single line (`code` NONE, its category, `qty` 1): the answer is then no_valid_option.
3. Use each result verbatim. `generated`: copy `lines` (Quote 1's lines unchanged; the added lines are already flagged for review), `reason`, `rule_ids` and set `status` generated; give every line `line_no` and `trace` (why: the rule's note; quantity_source: how the tool derived it). `no_valid_option`: copy its `reason`, empty `lines`, empty `rule_ids`, every amount 0. Never edit its lines, add a line it did not return, or reuse a reason of your own. Mention a `skipped` entry in `internal_notes` when it matters. The universal 2C/2T doors are offered like the 1S ones (I-004 is closed): 2 physical panels per car door side, 1 for 1S.
4. `compare[0]` and `compare[1]` take `added`, `removed` from the results (empty for a variant that is not generated), `changed` (for example "Car door: panel adaptor -> universal car door") and a one-sentence `summary`; `total_delta` is computed.
A Quote 3 that the RFQ clearly defines but the tool cannot derive (an alternate that is not a car-door swap) is `alternate_manual`: no lines, the alternate described in `reason`, rule QUOTE-003.

## The facts (each is true or false)
Read them from the RFQ email, the specification, the survey and `steps.qualify` (its flags and item notes). The table's `requires_facts` and `forbids_facts` columns use exactly these names:
| fact | set true ONLY when | otherwise | blocks / needed by |
|---|---|---|---|
| `rfq_replaces_doors` | the specification or email puts new, replaced or skinned car doors in the BASE scope | false when the doors are retained or the RFQ is silent | forbids Quote 2 doors |
| `rfq_prices_doors_as_alternate` | new car doors are asked for only as a separately priced alternate or option | false when not asked, or asked in the base scope | forbids Quote 2 doors; REQUIRED for Quote 3 |
| `car_door_statement_contradictory` | two statements about the car doors conflict (for example retain and replace) | false when consistent or silent | forbids Quote 2 doors and Quote 3 |
| `rfq_calls_for_3d_detector` | the email, specification or survey explicitly calls for a 3D, light-curtain or VisionPlus door-edge detector for the operators FTL supplies | false when none is mentioned or the survey says none and nothing else asks | forbids the Quote 2 detector |
| `detection_not_required_from_ftl` | the customer says door detection is not required from FTL, or is by others | false otherwise | forbids the Quote 2 detector |
The tool echoes every true fact with its evidence into the run record; also say in `internal_notes` which words made it true.

## When a fact is unsure
Two sources disagree, or the wording is ambiguous: do NOT guess the value that would produce (or remove) a variant. Set the value that BLOCKS the variant (true for a fact that forbids; false for `rfq_prices_doors_as_alternate` on the variant 3 call) and add a REVIEW hold item naming the fact, what is unclear and what is needed to settle it ("Quote 2 / 3 not derived: ..."). `rfq_prices_doors_as_alternate` is read the other way on the variant 2 call (it forbids there): on that call an unsure value is true. An unsure fact therefore never creates a quote; an estimator can add the variant after the question is answered.

## Reading the facts from the survey form and the documents
The survey form arrives as form-field lines ("caption [Config #N] = value (selected)", "Not selected: ..."). Read the column of the configuration you are quoting, never the printed template text; a quote used as evidence is the field line itself.
- Car door panel (survey 10a): value 0, "retain existing", or no new-panel answer = the existing doors are retained: `rfq_replaces_doors` FALSE (the door decision is the adaptor). A thickness plus a finish code = new panels are in the base scope: `rfq_replaces_doors` TRUE with that line as evidence; the quote then carries universal doors itself.
- Detector (survey 10d, or the email / specification): the 3D / Vision Plus option selected, or the text asks for it: `rfq_calls_for_3d_detector` TRUE with that field line or sentence. "None", "not selected" or nothing: FALSE. When the survey says one thing and the email another, do not choose: FALSE plus a REVIEW hold item.
- `detection_not_required_from_ftl`: only a sentence that says detection is by others / not required from FTL.
- `rfq_prices_doors_as_alternate`: ONLY when the RFQ itself prices new car doors as a separate alternate or option (typically a consultant specification with an "alternate" or "add alternate" item for car doors). A survey form never makes it true, and an RFQ that does not mention an alternate leaves it FALSE.
- `car_door_statement_contradictory`: only two quoted statements that conflict (cite both in the evidence quote).
