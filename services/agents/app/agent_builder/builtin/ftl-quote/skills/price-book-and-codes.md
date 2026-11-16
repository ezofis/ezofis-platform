---
mode: always
description: "Where prices and codes come from; the code checks."
---
The price book (`ftl-price-book`, one row per code: description, category, price_cad, aliases) is the only source of codes and prices.
- Find a candidate with `search_table` (table `ftl-price-book`; keyword ranking, no embeddings; trust a row only when matched_words equals query_words; filter by `category` to narrow). Then CONFIRM it with `lookup` (table `ftl-price-book`, the exact code); `lookup_many` checks a whole list at once. Copy the code character for character into the line; never shorten, merge or rebuild a code from memory.
- `unit_price` equals the price-book price exactly, in dollars. Prices in rule book v1.1 are the latest and authoritative; the line `category` is the row's `category`.
- A real code has an underscore (`SGV2_DOOR_OP_2C42_L`, `WG_OL35_GOVERNOR_RC`) or is a long catalogue name. A bare family label (`ALL`, `OL35-RC`, `RG100`, `2C`) or a manufacturer reference (`FZU-1442US01`) is not a code.
- Current hand suffixes are `_L` / `_R`, adaptors `SGV2(1S)_PANEL_ADAPTOR_GAL42_LH`. Older documents say `_LH` / `_RH` or `_DP_`; use the price book's spelling (an alias resolves to the current code).
- Never take a line from the spare-parts sections of the catalogue for a new installation.
- A row with `automation_status` HOLD (car safeties, OL100 tension assembly, WRG_MOTION_GEAR150HD with no approved price), DO NOT AUTO-ADD (detector power supply) or REPLACEMENT ONLY (spare parts) is never a line: hold item.
- If `lookup` finds no row, the item is a HOLD (reason: not in the price book, needed: FTL to confirm the code and price). Do not make a line with a price you cannot show.
