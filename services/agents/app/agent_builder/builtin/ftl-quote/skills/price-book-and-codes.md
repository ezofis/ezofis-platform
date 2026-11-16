---
mode: always
description: "Where prices and codes come from; the code checks."
---
The price book (`ftl-price-book`, one row per code: description, category, price_cad, aliases) is the only source of codes and prices.
- Find a candidate with `search_memory` (collection `ftl-price-book`, keyword search; a low_confidence result is only the closest entry, not a match). Then CONFIRM it with `lookup` (table `ftl-price-book`, the exact code). Copy the code character for character into the line; never shorten, merge or rebuild a code from memory.
- `unit_price` equals the price-book price exactly, in dollars. The only exception is a 2C/2T universal car door panel, which is billed per panel (see the panel skill).
- A real code has an underscore (`SGV2_DOOR_OP_2C42_L`, `WG_OL35_GOVERNOR_RC`) or is a long catalogue name. A bare family label (`ALL`, `OL35-RC`, `RG100`, `2C`) or a manufacturer reference (`FZU-1442US01`) is not a code.
- Current hand suffixes are `_L` / `_R`, adaptors `SGV2(1S)_PANEL_ADAPTOR_GAL42_LH`. Older documents say `_LH` / `_RH` or `_DP_`; use the price book's spelling (an alias resolves to the current code).
- Never take a line from the spare-parts sections of the catalogue for a new installation.
- If `lookup` finds no row, the item is a HOLD (reason: not in the price book, needed: FTL to confirm the code and price). Do not make a line with a price you cannot show.
