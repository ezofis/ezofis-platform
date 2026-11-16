---
mode: on_demand
description: "The controlled-freight rule and ship_to_place."
---
Freight is computed by the platform; you only supply `ship_to_place`. FTL's rule (COMM-004, I-009 resolved): ONE SGV2 door package ships at a flat rate from the `ftl-freight` table: $375 in the GTA, $450 up to about 150 km outside Toronto. Anything else (several operators, governors, guides, an unknown or unlisted ship-to, or a shipping address that disagrees with the project address) is manual review (RT-015): freight 0 and a REVIEW hold item whose item says "freight" (needed: ship-to address and zone).
Set `ship_to_place` to the key of the ship-to in `ftl-freight` (lower case city or place, or the Toronto postal prefix): confirm it with `lookup`. Leave it empty when the ship-to is not stated or not in the table; do not guess a nearby place. The city lists are compiled by FTL's team and not yet confirmed by FTL: say so in `internal_notes` when freight applies. Never copy a freight figure from a past quote. HST (13 %) is charged on subtotal minus discount plus freight.
