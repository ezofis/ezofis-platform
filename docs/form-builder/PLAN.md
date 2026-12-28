# Form builder new UI: plan

Status: **waiting for your OK**. No code is changed and no branch is made until you confirm.

## Goal

Move the form builder in `apps/web` to the new UI from the design artifact ("EZOFIS Form Builder design"). This changes **only the UI**.

- Every setting the current builder has stays, and works as it does today. Nothing is left out.
- The saved form stays the same: the same settings keys and the same values. Forms already saved open and work without any change. This includes forms that came from V5.
- Preview, request forms, rules, validation, the mobile app and the API read the same saved form, so they keep working. They are not changed.

## Branch and folder

- New branch `feature/form-builder-new-ui`, made from `origin/main` with `--no-track`.
- It goes in its own worktree, `E:/ezofis-platform-form-builder-ui`, so the workflow builder servers in `E:/ezofis-platform-wf-builder` keep running.
- There is one short commit after each step below. Test files stay out of the commits, as you asked before.
- No PR is opened until you ask for one.

## The two MD files

Both files go into the new branch at `docs/form-builder/`.

### 1. `settings-inventory.md`: everything the current builder has

This is made **before** any UI work. It covers each field type (all 35), each table column type (all 28), and the section, form and publish settings. For every setting it gives:

| Column | What it holds |
|---|---|
| Field / column type | for example Short Text, Table › Number column |
| Setting (label today) | the exact label in the current builder |
| Saved as | the key in the saved form, for example `settings.specific.defaultValueType` |
| Choices / default | the values it can take and the starting value |
| Shown when | the condition that shows it, for example only when Options come from a table |
| Where it is today | file and line, for example `QuestionSettings.tsx:1234` |
| Used by | what reads it when the form is filled: Preview, rule engine, validation, runtime adapter |

How it is made:

1. Go through each file that shows settings, part by part, and note every control and the condition that shows it:
   - `QuestionSettings.tsx` (7,111 lines);
   - `TableColumnSettingsPanel.tsx` and the other 6 `TableColumn*` files;
   - `GeneralSettings.tsx`, `FormulaBuilder.tsx`, `ChoiceCardSettings.tsx`, `MasterPreselectSettings.tsx`, `MasterAccessSettings.tsx` and `ChatAgentPicker.tsx`;
   - the section logic (`SectionLogic.tsx`), the publish screens (`PublishSidebar.tsx`, `PublishModal.tsx`) and the header (`Header.tsx`).
2. Run a check script that lists every settings key that the store (`formStore.ts`), the helpers and the runtime files (`LivePreview`, `ruleEngine`, `runtimeValidation`, `runtimeFieldAdapter`) read or write. Any key that is in that list but has no control in the builder goes in a separate list called **"Kept but has no control"**. It is still kept as it is.
3. Compare the list with the design artifact. Anything the current builder has that the artifact does not goes in a list called **"Missing from the design"**. Some I already expect to check:
   - Ask for a middle name
   - Hide the field name
   - Show if answered
   - Update open requests when the master changes
   - Allow import and export (table)
   - Table column AI settings
   - Master access settings

**Stop here.** You review the inventory and the "Missing from the design" list before the UI work starts.

### 2. `new-ui-settings-checklist.md`: proof that the new UI has them all

It has the same rows as the inventory, plus these columns:

| Column | What it holds |
|---|---|
| New UI place | tab › card › control, for example Validation › Limits › Min Length |
| Status | Done / Not yet / Kept but has no control |
| Checked by | the test or manual check that shows it saves the same key and value as today |

A row is ticked only when the setting is in the new UI **and** it saves the same key and value. At the end, every row must be Done or Kept but has no control. No row may be Not yet.

## Build steps (after you OK the inventory)

The UI follows the design: the field list on the left, the form in the middle, and the settings panel on the right with these tabs:

- **Setup:** Basics, plus the field type's own settings.
- **Validation:** Limits.
- **Fill data:** the Value comes from dropdown.
- **Rules**
- **Advanced**

The new screens use `components/base`, Tailwind tokens and Lingui text, and they keep the same store actions (`updateQuestion` and the others), so the saving code doesn't change.

| Step | What | Checklist part ticked |
|---|---|---|
| 1 | Page frame: header, left field list, form area, resizable right panel and its tabs | — |
| 2 | Form area: sections, field cards, drag and drop, insert, copy, delete, section logic | Section settings |
| 3 | Setup tab: Basics and each type's own settings | Setup rows, all types |
| 4 | Validation tab: Limits | Validation rows |
| 5 | Fill data tab: dropdown, tables and master forms, URL pre-fill, QR scan, outside data lookup, search field sync | Fill data rows |
| 6 | Rules tab: show or hide fields and panels, option rules | Rules rows |
| 7 | Table columns: column setup, format, number range, choices, rules, AI, fill | Column rows, all 28 types |
| 8 | Form settings, publish screens, Build with code (read-only, as today), AI panel | Form and publish rows |
| 9 | Preview: keep the current `LivePreview` and give it the new frame only | — |
| 10 | Final check: no Not yet rows; remove the old settings files only if nothing still uses them | All |

## How we check that nothing broke

- **Open and save test:** take sample forms of every field type, plus a V5 form, open them in the new UI and save with no change. The saved form must be exactly the same as before.
- **Same-value test:** for each setting, change it in the new UI and check that the saved key and value match what the old UI saves.
- **Key check script:** every settings key that the old settings files use must also be used in the new UI files. The script fails if one is missing.
- `npm run lint`, `npm run type-check` and the form-builder tests.
- Click through on local `:3000` against the local API: build a form with every field type, publish it, fill it as a request, and check the rules and validation. No test writes to `cloud.ezofis.com` or `dev.ezofis.com`.

## Risks

- `QuestionSettings.tsx` is very long and many settings show only for some types or sources, so one is easy to miss. The inventory, the key check script and the checklist are there to catch this.
- Saved forms change by accident. The open and save test catches this, because the saved form must stay exactly the same.
- A change to the store or runtime spreads further. These are not changed; only screen files change.

## Decisions (answered 24 Dec)

1. **Old and new side by side:** a switch at the top of the builder flips between the old and the new settings UI, so the team can compare them and report anything missing.
2. **Share link, embed and Entries** from the design were built, then taken out of this work on 28 Dec; they are not part of the new UI release.
3. **Missing settings** go into the design artifact first. Each one is reported with its field and its place. The app work starts only after the artifact is confirmed.
4. **Branch:** `feature/form-builder-new-ui`, cut from the latest `origin/main`, in `E:/ezofis-platform-form-builder-ui`.
