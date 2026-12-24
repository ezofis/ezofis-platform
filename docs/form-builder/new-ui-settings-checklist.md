# New UI: settings checklist

Each part of `settings-inventory.md`, and where it sits in the new UI. A row is **Done** only when the setting shows in the new UI and saves the same key and value as the old UI.

## How the new UI keeps every setting

The new panel follows the design (artifact "EZOFIS Form Builder design"): a header, four tabs and flat cards. Most cards are the old panel's sections, shown on the tab the design gives them, so their controls run the same code. Where the design asks one question in place of several, a small helper maps it onto the old keys:

- **Value comes from** (`helpers/valueSource.ts`) reads and writes `fillValueType`, `customDefaultValue`, `autoGenerateValue.enabled`, `dateDefaultValueType`, `timeDefaultValueType` and `defaultValue`, the same values the old "Start with" / "Fill Value" / "Auto-Generate Number" controls save.
- **Rules list** (`FieldRulesList.tsx`) shows `enableSettings`, `mandatorySettings` and `readonlySettings` as one list. A rule's action decides which of the three lists it is saved in.
- **Basics, Display and Instruction cards** call the same `updateQuestion` / `updateNested` actions with the same keys as the old Field setup section.

- **Switch:** Header › Old UI / New UI (`store/builderUiStore.ts`, kept in the browser as `ezofis-form-builder-ui`).
- **Header:** field name (click to rename), Ready / "N to fix" pill and a "Fix it" banner (from `getMissingRequiredSettings`), type · section, previous / next field, close.
- **Tabs:** Setup, Validation, Rules (not on Divider), Fill data (types with a value source, choice and lookup types, search fields).

## Checklist

| Inventory part | New UI place | Status | Checked by |
|---|---|---|---|
| 1. Field types (37) and column types (28) | Field library (unchanged); Setup › Basics › Field type | Done | same control |
| 2. Field name, type, paragraph text, placeholder, hint on hover, starting value (other types), can users change, width | Setup › Basics | Done | same keys |
| 2. Name shown on the form, hide the field name, show if answered | Setup › Display | Done | same keys |
| 2. Instruction under the field | Validation › Instruction under the field | Done | same key |
| 2. Field ID | Setup › Advanced (for admins) | Done | same control |
| 3. Fill data: Short Text, Number, Counter, Date, Date & Time, Time | Fill data › Value comes from, then the card for the choice | Done | browser: both UIs show the same choice |
| 3. Table fill, copy from field, auto number, year type, shift date, date offset, fixed date/time | Fill data › card under Value comes from | Done | same controls |
| 3. Read values from QR and scan format | Fill data › Scan | Done | same controls |
| 4. Settings by field type (all types) | Setup › Field options | Done | same control |
| 5. Own validation: Required, limits, formats, file limits | Validation › Validation rules | Done | same control |
| 5. Rules for other fields: required, lock (with "not equal"), show | Rules › one WHEN / THEN list | Done | same keys |
| 5. Show or hide this field or panels | Rules › Show or hide this field or panels | Done | same control |
| 6. Outside data lookup | Fill data › Outside data lookup (for admins) | Done | same control |
| 7. Search field | Fill data › Search Field Settings | Done | same control |
| 8. Appearance | Setup › Appearance | Done | same control |
| 8. Advanced: Pre-fill from URL, Unique Value Check | Setup › Advanced (for admins) | Done | same control |
| 9. Table column settings (all 28 types) | Setup › Field options › open a column: same column panel | Done | same panel |
| 10. Form, layout, chat agent, publish option, master access | Form settings panel (unchanged) | Done | same panel |
| 10. Sections, section logic, publish screens, Ask AI | Unchanged | Done | same screens |
| 11. Kept but has no control | No control in either UI; values are kept on save | Kept but has no control | store unchanged |
| 12. The 7 settings added to the design on 24 Dec | Already in the current builder, at the places in inventory §4, §9 and §10 | Done | same control |

## Placed near the design, not in it

| Setting | Why | New UI place |
|---|---|---|
| Choice fields' "Choice that starts selected" | The design keeps it in the Choices card | Setup › Field options |
| Table "Fill from a master form" | Part of the table's own options today | Setup › Field options |
| File Upload "Fill from an uploaded document" | Part of the file's validation block today | Validation |

## Still to do (new UI work, not settings)

| Item | Status |
|---|---|
| Fill data › Value comes from | Done |
| Header, tab order, Basics / Display cards, Rules list | Done |
| Compact spacing and the Choices card as in the design | Done |
| Rows card for tables as in the design (Columns, Rows on Setup; Fill this table on Fill data) | Done |
| Share link, embed and Entries (Share in the builder header and on Entries; /f/ page; Came from column). Not for workflow forms; file uploads hidden on the link | Done |
| Editable Build with code | Done: header Code button, JSON panel, Apply (Ctrl+Enter), Discard, Copy, plain-word errors, stale notice; undo works; other settings kept |
| Open-and-save test (saved form identical in both UIs) | Done: the UI switch changes no form data; code round-trip on all 42 local forms with a design leaves the panels as the same objects (the save output differs only in formula ids, which save already re-makes each time) |
