# New UI: settings checklist

Each part of `settings-inventory.md`, and where it sits in the new UI. A row is **Done** only when the setting shows in the new UI and saves the same key and value as the old UI.

## How the new UI keeps every setting

The new panel is a new frame around the same controls. `QuestionSettings` takes `layout='tabs'` and shows its sections as flat cards on five tabs. Each control still runs its own code and calls the same `updateNested` / `updateQuestion` actions. So in both UIs a setting is saved under the same key, with the same value. Nothing was copied or rewritten, so nothing can drift.

- **Switch:** Header › Old UI / New UI (`store/builderUiStore.ts`, kept in the browser as `ezofis-form-builder-ui`).
- **Tabs:** Setup, Validation (types that have limits), Fill data (choice and lookup types, search fields), Rules (every field except Divider), Advanced.
- A tab shows only for types that have settings for it, using the same conditions that already decide which sections show in the old UI.

## Checklist

| Inventory part | New UI place | Status | Checked by |
|---|---|---|---|
| 1. Field types (37) and column types (28) | Field library (unchanged); Setup › Field setup › Field type | Done | same control |
| 2. Settings every field has | Setup › Field setup | Done | same control |
| 3. Fill data (pre-fill source, table fill, QR scan format, copy from field) | Setup › Field options. The type's own fill settings sit there today; step 5 gathers them under Fill data › Value comes from. | Done | same control |
| 4. Settings by field type (all types) | Setup › Field options | Done | same control |
| 5. Own validation: Required, limits, formats, file limits | Validation › Validation rules | Done | same control |
| 5. Rules for other fields: required, lock, show | Rules › Rules for other fields | Done | same control |
| 5. Show or hide this field or panels | Rules › Show or hide this field or panels | Done | same control |
| 6. Outside data lookup | Fill data › Outside data lookup (for admins) | Done | same control |
| 7. Search field | Fill data › Search Field Settings | Done | same control |
| 8. Appearance | Setup › Appearance | Done | same control |
| 8. Advanced: Pre-fill from URL, Unique Value Check | Advanced › Advanced (for admins) | Done | same control |
| 9. Table column settings (all 28 types) | Setup › Field options › open a column: same column panel | Done | same panel |
| 10. Form, layout, chat agent, publish option, master access | Form settings panel (unchanged) | Done | same panel |
| 10. Sections, section logic, publish screens, Ask AI | Unchanged | Done | same screens |
| 11. Kept but has no control | No control in either UI; values are kept on save | Kept but has no control | store unchanged |
| 12. The 7 settings added to the design on 24 Dec | Already in the current builder, at the places in inventory §4, §9 and §10 | Done | same control |

## Still to do (new UI work, not settings)

| Item | Status |
|---|---|
| Fill data › "Value comes from" dropdown, gathering each type's fill settings in one place (design Phase 12) | Not yet |
| Compact spacing to match the design | Not yet |
| Share link, embed and Entries | Not yet |
| Editable Build with code | Not yet |
| Open-and-save test (saved form identical in both UIs) | Not yet |
