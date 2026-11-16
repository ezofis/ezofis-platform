---
mode: example
description: "Worked example: discounts, free lines, placeholders and the programming tool."
---
An older quote showed the programming tool at $0.00 with a bundled operator. That is historical evidence, not a rule: the tool is one per project at its price-book price (`SGV2_DOOR_TOOLS`), never free unless an estimator waives it later. A panel adaptor is priced like any other line. No discount, rebate or "customer deal" line is ever added; a customer who asks for a discount is noted in `internal_notes` for the estimator. A line the agent decided not to include, such as a duplicate or a category the scope table marks Retain, does not exist at all: not as qty 0, not as "provisional", not as "placeholder avoided". It is one sentence in `internal_notes`.
