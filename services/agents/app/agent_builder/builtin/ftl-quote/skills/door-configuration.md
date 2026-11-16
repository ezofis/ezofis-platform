---
mode: on_demand
description: "Door type from the entrance type; the existing-equipment schedule."
---
Door type almost always comes from the existing-equipment schedule, not the prose. Map its `Entrance Type` exactly:
- CO (center opening, two panels) -> 2C
- SSSO or SSO (single speed SIDE opening, one panel) -> 1S. "Side opening" is the opposite of center opening; never read SSSO as 2C.
- 2SSO, 2S or TSO (two speed side opening, two panels) -> 2T
A modernization kit keeps the existing entrance configuration unless the spec says otherwise. `Door Operator Type` in that table names the OLD control brand (for example a legacy controller name); it is not a 1S/2C/2T signal and never overrides the Entrance Type. Resolve each car's own row (type, width, openings) before grouping lines; never apply the first car's configuration to the others.
A numbered "New Equipment" checklist is a scope list: a category named in it is in scope even without a prose section ("Car Door Equipment" means car door panels with the operator it matches).
