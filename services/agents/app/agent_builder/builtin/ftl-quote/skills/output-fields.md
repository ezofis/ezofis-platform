---
mode: always
description: "What goes in each field of the quote."
---
- Shape checklist: your submission must contain every one of these top-level keys: `outcome`, `quotes` (three quotes), `estimate_number`, `ship_to_place`, `header`, `hold_items`, `estimator_alignment`, `assumptions`, `compare` (two items), `rulebook_version`, `price_basis`, `car_door_decision`, `internal_notes`, `warnings`, `confidence`, `ai_insight`, `project_name`. An empty list or empty string is fine; a missing key is not. Do not send fields the platform computes.
- Line: `code`, `description`, `qty` (whole number >= 1), `unit_price`, `discount` (always 0), `line_total`, `category`, `rule_ids`, `trace` (the RFQ words that call for the line, the doc_id and page; empty source_quote only for a rule-derived line such as the restriction function).
- Categories (the price book's own): door_operator, clutch, panel_adaptor, car_door_panel, door_protective_device, door_tools, governor, roller_guide, other; plus restriction_function (the $0 SGV2_CAR_DOOR_RESTRICTOR line) and governor_tension (the tension line). There is no safety category: safeties are never lines.
- Quote: `freight` (computed: leave 0), `discount` 0, `remarks` (project or tender name and the provisional or confirm-before-release items, in FTL's phrasing, for example "Confirm door hand before release" and "Final specs/quantities to be confirmed prior to order"), `order_number` empty.
- `internal_notes`: what the RFQ confirmed, what is unknown, what needs technical review, what survey information is still needed. A dropped or reconsidered item is explained here, never as a line.
- `ai_insight`: one sentence, about 100 characters: the Quote 1 total or what is held, then the next step. `project_name`: the project or tender. `confidence` 0 to 1. `price_basis`: the price-book revision named in the lookup results. `rulebook_version`: as the rule book states.
- `ship_to_place`: the ship-to as a key of the `ftl-freight` table (check with `lookup`), '' when unknown.
- `car_door_decision`: universal_doors, panel_adaptor, default_adaptor, retain_existing, unresolved (the RFQ contradicts itself: hold, do not pick) or not_applicable.
