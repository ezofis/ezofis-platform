---
mode: on_demand
description: "Counting bases per category, roller guides, governors, scope tables."
---
Different categories are counted on different bases; never apply one assumed car count to all.
- Door hardware: per OPENING (rear door Yes = a second opening). Governors and safeties: per CAR. Programming tool: per PROJECT.
- A "Per-car equipment inventory" or a device-count summary is the authority for car and opening counts; use its exact numbers. Work car by car first, then group matching (door type, width) combinations into lines with combined quantities. If neither is present, say so in `internal_notes`; never assume a count.
- An "Equipment scope table" is authoritative for New versus Refurbish/Retain/None. A category marked Refurbish, Retain or None, or missing while its neighbours have rows, gets NO line, not even "provisional" or "flagged"; name it in one sentence in `internal_notes` instead.
- Roller guides are priced and ordered per PIECE; one set is 4 pieces = one car (or one counterweight), so quantity = 4 x cars. Only when the spec explicitly calls for guide replacement. Frame size (RG80...RG300) cannot be taken from a search: use the stated roller diameter (about 3 in -> RG80, about 6 in -> RG150), read car and counterweight separately, never default to RG200/RG300 without an explicitly larger stated diameter; otherwise hold the size.
- Governors: total governor quantity over all governor lines equals the car count. A car with a different drive or speed gets its own line at its own variant. If that variant is not in the price book, keep the other line at its full quantity and add a hold item for the missing car; never shrink a confirmed quantity.
- When genuinely torn between two variants, take the standard one (remote control governor), not the cheapest or the most expensive, and note it.
- A short covering email does not narrow the specification.
