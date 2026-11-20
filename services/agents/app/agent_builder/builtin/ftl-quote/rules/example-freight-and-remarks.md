---
mode: example
description: "Worked example (synthetic data): freight not priced for a customer that ships separately, and the standard remarks."
---
A synthetic RFQ from a contractor whose master record gives its own shipping address in another town; the job site is elsewhere; the town is not a key of `ftl-freight`; hydraulic car, one car, front only, door 1S 42 in, the specification says to replace the car door.
Correct: `ship_to_place` empty, freight 0, NO freight hold item (FRT-002). `header.shipping_address` is the contractor's own address from its record, `header.billing_address` its billing address; the job site is in `project_name` and the remarks. Quote 1 `remarks`, one item per line: the project line; "HYDRO, Car 1"; "DOOR INFO: SSSO (42X84)"; "SPEC says replace car door"; "FTL/Wittur Survey to be completed once order is confirmed"; "Door handing confirmation per car is required"; "Freight to <the contractor's ship-to town> - not included". The universal 1S panel is in Quote 1 (qty 1) and there is no adaptor line.
Wrong: using the job site as the shipping address, leaving billing empty when the record has it, or raising a REVIEW hold item for the freight in this case.
