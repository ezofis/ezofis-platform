# EZOFIS for Outlook — UI rebuild guide

> **Who this is for:** the developer (or Claude session) rebuilding the EZOFIS Outlook add-in task pane so it matches the approved prototype on **every screen**.
> **Source of truth:** [`prototype.html`](./prototype.html) (open it in a browser and use **Go to screen**). Reference renders of every state are in [`screens/`](./screens).
> If this guide and the prototype disagree, **the prototype wins**. Fix the guide.

---

## 0. How to use this guide (read first)

1. Open `prototype.html` next to the add-in you're building. Set the add-in pane to **360 px** wide to compare like for like.
2. Build the **foundations first** (§2 tokens, §3 icons, §4 components). Most "doesn't look like the prototype" bugs come from wrong tokens or ad-hoc components, not from the screens.
3. Then rebuild each screen in §6, in order. Each screen lists **layout → exact copy → states → behaviour**.
4. When a screen is done, tick its rows in the **acceptance checklist** (§10). Compare against the PNG in `screens/` at the same width.
5. Only the **task pane** (the right panel in the prototype) is the add-in. The Outlook window, ribbon, mail list and reading pane in the prototype are a *simulation* of Outlook. See §8 for how those simulated bits map to real Office.js calls.

**Rules that apply everywhere**

- Use the tokens. No hex values in screen code, no one-off sizes. If you need a value that isn't a token, the design is probably wrong.
- Plain language. Never show technical IDs, GUIDs, API field names or error stack text to the user. Request numbers (`REQ-…`, `WF-…`) are fine; they're user-facing.
- One primary (violet) button per view, or per footer.
- Every icon-only button has `aria-label` **and** `title`.
- Dates shown to users are `DD-MM-YYYY` (e.g. `02-12-2026`); AI prose may use `16-Jan-2027`. Date inputs use the native `type="date"`.

---

## 1. Shell and layout

![Ask AI](./screens/02-ask-ai-empty.png)

```
┌─────────────────────────────── panel (fluid, designed at 360px) ─┐
│ Header  56px  [logo][Title ............][✦][⌕][⇪][PS]           │  fixed
├───────────────────────────────────────────────────────────────────┤
│ (optional fixed strip: AI scope + context line)                   │  fixed
├───────────────────────────────────────────────────────────────────┤
│ Body  — flex:1, overflow-y:auto, flex column                      │  scrolls
│                                                                   │
├───────────────────────────────────────────────────────────────────┤
│ Footer — sticky (pfoot / composer), border-top                    │  fixed
└───────────────────────────────────────────────────────────────────┘
  Overlays live INSIDE the panel: scrim + bottom sheet, toast, menus.
```

| Part | Spec |
|---|---|
| Panel | `display:flex; flex-direction:column; position:relative; overflow:hidden; background:#fff`. Height = 100% of the task pane (`100vh` in the add-in). |
| Width | Designed at **360 px**. Must hold from **320 px to 450 px** (Outlook lets users resize the pane). Nothing may overflow horizontally; long names ellipsize or wrap as noted per component. |
| Body | `flex:1; min-height:0; overflow:auto; display:flex; flex-direction:column`. Only the body scrolls — never the whole pane. |
| Footer | `flex-shrink:0; border-top:1px solid line; padding:10px 14px; display:flex; gap:10px; background:#fff`. |
| Horizontal gutter | **14 px** left/right on everything inside the pane (header uses 14 left / 8 right). |
| Overlays | Scrim, sheet, toast and row menus are `position:absolute` **inside the panel**, not `fixed` to the window, not a portal to `body` outside the pane. |

---

## 2. Design tokens

Put these in one place (CSS custom properties, a Tailwind theme, or a TS tokens file) and reference them only by name.

### 2.1 Colour

| Token | Hex | Use |
|---|---|---|
| `--v` (primary) | `#6B47EE` | Primary buttons, active tab icon, links, focus border, user chat bubble, checkbox/radio accent |
| `--v-d` (primary-dark) | `#5634D6` | Primary hover; text on violet tints |
| `--v-t` (primary-tint) | `#EFEBFE` | Active tab bg, chips, source tags, avatar bg, tile icon bg |
| `--v-b` (primary-border) | `#C8BBFA` | Chip/suggestion borders, focus ring (2 px outline) |
| `--v-s` (primary-surface) | `#F8F6FF` | Suggestion pill bg, selected request card, tile hover |
| `--ink` | `#1F2433` | Main text; toast bg |
| `--ink2` | `#3A4052` | Labels, secondary button text |
| `--mut` | `#5F6577` | Muted text, inactive icons, meta lines |
| `--line` | `#E3E6EC` | Borders, dividers |
| `--line2` | `#EEF0F4` | Row separators inside lists |
| `--bg` | `#F4F5F8` | Skeleton field bars |
| `--field` | `#DDE1E8` | Input / secondary-button borders |
| `--teal` / `--teal-t` | `#0E8C98` / `#DDF6F8` | "Read again" icon button only |
| `--grn` / `--grn-d` / `--grn-t` | `#23A26D` / `#1D7A52` / `#E3F6EC` | Done steps, success banner, success icon, "Approved" pill |
| `--grn-b` | `#9FDDBE` | Success banner/pill border |
| `--or` / `--or-t` / `--or-b` | `#E07B1A` / `#FFF4E6` / `#F6C189` | Warning banner (left bar / bg / border) |
| `--or-icon` | `#C2610E` | Warning banner icon |
| `--warn-border` / `--warn-bg` | `#F0A05A` / `#FFFCF8` | Empty required field |
| `--red` | `#D93B3B` | Required asterisk, PDF/file icon |
| `--blu` / `--blu-t` / `--blu-b` | `#1B6FA8` / `#E4F3FD` / `#A9D6F5` | Email icon; default "in-progress" pill |
| `--doc` | `#1F5FBF` | Word/other document icon in Find |
| `--yel-fg` / `--yel-t` / `--yel-b` | `#6B5A00` / `#FFF7D6` / `#EAD48A` | "Draft" pill |
| `--hover` | `#F2F3F7` | Hover on tabs, menu items, field-list rows; type badge bg |
| `--hover-2` | `#ECEEF3` | Icon-button hover; open "more" button; skeleton label bar |
| `--row-hover` | `#FAFAFC` | Result-row hover |
| `--subtle` | `#F7F8FA` | Table header strip, doc chip, form-card header, saved-items strip |
| `--ai-bubble` | `#F7F5FB` | Assistant bubble + typing bubble |
| `--seg` | `#F1EEF6` | Segmented control track |
| `--brand-grad` | `linear-gradient(135deg,#6B47EE,#19C1D4)` | Logo tile, AI hero tile, assistant avatar, nothing else |
| `--scrim` | `rgba(31,36,51,.45)` | Sheet backdrop |

### 2.2 Typography

Font: **Poppins** 400 / 500 / 600 / 700, fallback `system-ui, sans-serif`. Set it on `html, body` **and** on `button, input, select, textarea` (`font-family: inherit`) — form controls don't inherit by default, and missing this is a common cause of "looks off".

| Role | Size / weight / line-height |
|---|---|
| Sign-in headline | 22 / 600 / 1.25 |
| Wordmark | 24 / 700 |
| AI hero title | 18 / 600 |
| Success title ("Saved to EZOFIS") | 17 / 600 |
| Sheet title | 16 / 600 |
| Header title | 15 / 600 |
| Section title ("Email details") | 14 / 600 |
| Search input (Find) | 14 / 400 |
| Body, inputs, buttons, menu items, chat bubbles | 13 (buttons 600; chat line-height 1.45 user / 1.55 assistant) |
| Item list rows | 12.5 / 400–500 |
| Labels, banners, chips, suggestion pills, toast | 12 / 500 (chips/pills 500, "add filter" 600) |
| Meta, captions, sub-labels, pills, source tags | 11 / 400–500 |
| Fine print under composer | 10.5 / 400 |
| Type badge in field list | 10 / 700 |

### 2.3 Radius, spacing, elevation

| Token | Value | Where |
|---|---|---|
| radius-xs | 4 px | Skeleton bars, bubble "tail" corner |
| radius-sm | 6 px | Source tags, type badge, folder-pane items |
| radius-md | 8 px | Inputs, icon buttons, menu items, segmented buttons, step dots, picker field |
| radius-lg | 10 px | Buttons, tabs, banners, search box, item list, doc chip, send button |
| radius-xl | 12 px | Cards, step bar, menu, composer box, tiles, toast |
| radius-2xl | 14 px | Chat bubbles, AI hero tile |
| radius-sheet | 18 px (top corners only) | Bottom sheet |
| pill | 999 px | Chips, pills, suggestion pills, presets |
| Spacing scale | 2, 4, 6, 8, 10, 12, 14, 16, 24 | Gutter 14; field gap 14; footer gap 10 |
| shadow-menu | `0 8px 24px rgba(31,36,51,.16)` | Row menu |
| shadow-sheet | `0 -8px 24px rgba(31,36,51,.18)` | Bottom sheet |
| shadow-toast | `0 8px 24px rgba(0,0,0,.2)` | Toast |
| shadow-seg | `0 1px 2px rgba(27,21,48,.12)` | Active segment |

### 2.4 Control heights (do not deviate)

| Control | Height |
|---|---|
| Header | 56 |
| Header tab / avatar hit area | 40 × 40 (avatar circle inside: 30) |
| Button, input, select, picker | 40 |
| Sign-in button | 48 |
| Composer box | min 48 (send button 40 × 40) |
| Find search box | 44 |
| Sheet search box | 40 (select-option search: 38) |
| Icon button | 36 × 36 (re-read button: 40 × 40) |
| Segmented control button | 34 |
| Suggestion pill | min 36 |
| Filter chip / "+ Filter" | 32 (chip close: 24 × 24) |
| Menu item | 38 |
| Field-list row | 44 |
| Radio/option row | min 42 |
| Preset pill | 30 |
| Step dot | 30 × 30 |
| Tile | 84 |
| Checkbox / radio | 18 × 18, `accent-color: var(--v)` |

---

## 3. Icons

All icons are **24 × 24 viewBox, `fill:none`, `stroke:currentColor`, `stroke-linecap:round`, `stroke-linejoin:round`**, coloured by the parent's `color`. Default size 18, stroke-width 2. Copy the paths from the `P` object in `prototype.html` (lines 259–283) into one `<Icon name size strokeWidth />` component. Do **not** swap in a different icon library — the glyph shapes are part of the look.

| Name | Used for | Typical size / stroke |
|---|---|---|
| `spark` | Ask AI tab, AI hero, assistant avatar, "Ask AI" menu item/tile, section icon | 20/1.9 tab · 26 hero · 14 avatar |
| `search` | Find tab, search boxes, "all files" context | 20/1.9 tab · 18 Find · 16 sheet |
| `upload` | Save tab, Save buttons | 20/1.9 tab · 16 button |
| `scan` | "Filled by EZOFIS AI" field marker | 15 |
| `mail` | Email items, doc chip for email | 16–20 / 1.8 |
| `file` | Attachments/documents | 15–18 / 1.8 |
| `folder` | Folder picker, folder rows | 16 / 1.8 |
| `flow` | Start workflow | 16 |
| `flowlink` | Link to workflow | 16 (28 / 1.6 empty state) |
| `clip` | Attach to new email | 16 |
| `open` | Open in EZOFIS | 16–20 |
| `more` | Row overflow (uses filled dots) | 18 |
| `refresh` | Read the email again | 18 |
| `reply`, `copy`, `thumb` | AI answer actions | 16 |
| `send` | Composer send | 18 |
| `shield` | Composer fine print | 12 |
| `info` | Warning banner | 16 |
| `check` | Success banner (16), done step (14 / 3), toast (16 / 2.4), success circle (26 / 2.6) | — |
| `x` | Close sheet (20), remove chip (14) | — |
| `plus` | "+ Filter" | 14 |
| `back`, `chev` | Sheet back, field-list chevron | 18 / 16 |
| `cal` | Date-range field type badge | 14 |
| `chevR` | Inside the logo tile (white, stroke 3) | 16 header · 22 sign-in |

**Logo tile:** 28 × 28, radius 8, `--brand-grad`, white `chevR` 16 px stroke 3, centred. Sign-in version: 40 × 40, radius 11, icon 22.

---

## 4. Components

Build each as a reusable component. Class names below are the prototype's — keep them as component names to make side-by-side comparison easy.

### 4.1 Buttons

| Variant | Spec |
|---|---|
| `Button` (secondary) | h40, px14, radius 10, 1 px `--field` border, white bg, `--ink2` text 13/600, icon gap 6. Hover: border + text `--v`. |
| `Button primary` | bg + border `--v`, white text. Hover bg `--v-d`. |
| `full` | `flex:1` — footer buttons are always two equal-width buttons: **[Secondary] [Primary]**, primary on the right. |
| `IconButton` (`ibtn`) | 36 × 36, radius 8, transparent, `--mut`. Hover bg `--hover-2`, colour `--ink`. |
| Header tab (`ptab`) | 40 × 40, radius 10, transparent, `--mut`. Hover bg `--hover`. **Active:** bg `--v-t`, colour `--v`, `aria-pressed="true"`. |
| Send | 40 × 40, radius 10, bg `--v`, white `send` icon 18. |
| Link button (`clr`) | No border/bg, `--mut` 12 px, underlined, padding 6. |

### 4.2 Form fields

- **Label row (`lbl`)**: flex, `justify-content:space-between`, margin-bottom 6, 12/500 `--ink2`. Left: label text + required `*` in `--red`. Right: optional AI marker (`scan` icon 15, `--v`, `title="Filled by EZOFIS AI"` + visually hidden text) **only when the field has an AI-filled value**; or a muted counter ("3 of 3 selected").
- **Input / select (`inp`)**: h40, px12, 1 px `--field`, radius 8, 13 px `--ink`, white. Focus: border `--v` + `outline:2px solid var(--v-b)`.
- **Warning state (`warn`)**: border `--warn-border`, bg `--warn-bg`. Applied **live** to every required field that is empty (not only after submit) on the Save form; on the workflow form only after a submit attempt.
- **Field spacing (`fld`)**: margin-bottom 14. Two-up rows use a 2-col grid, gap 10, `minmax(0,1fr)` so they shrink.
- Optional fields: label suffix "(optional)" in `--mut`, weight 400.

### 4.3 Picker field (`pickf`) — folder

Button styled like an input: min-h 40, padding `6px 8px 6px 12px`, 1 px `--field`, radius 8, gap 10. Left `folder` icon 16 `--v`; value text flex:1 (placeholder "Choose a folder" in `--mut`); right "Change" 12/600 `--v`. Hover border `--v`. Opens the folder sheet. Gets `warn` when empty.

### 4.4 Banner

flex, gap 8, padding 10 × 12, radius 10, 12/500, margin-bottom 14.
- **Warning:** 1 px `--or-b` border, **4 px left border `--or`**, bg `--or-t`, `info` icon 16 in `--or-icon`.
- **Success (`ok`):** 1 px `--grn-b`, 4 px left `--grn`, bg `--grn-t`, `check` icon 16 in `--grn-d`.
- `role="status"` normally; `role="alert"` after a failed submit.

### 4.5 Status pill

11/500, padding 1 × 8, radius 999, 1 px border, no wrap.

| Status | Style |
|---|---|
| Approved | green: `--grn-d` on `--grn-t`, border `--grn-b` |
| Draft | yellow: `--yel-fg` on `--yel-t`, border `--yel-b` |
| Anything else (Verifier, In review, Open, Waiting, …) | blue: `--blu` on `--blu-t`, border `--blu-b` |

### 4.6 Selectable item list (`items`)

Bordered box (`--line`, radius 10, overflow hidden). Each row is a `<label>`: padding 10 × 12, gap 10, 12.5 px, bottom border `--line2` (none on last). Content: checkbox 18 → icon 16 (`mail` in `--blu` for the email, `file` in `--red` for attachments) → name (flex:1, ellipsis) → size 11 `--mut`. The email row always reads **"Email message (.msg)"**, never the subject.

### 4.7 Segmented control (`scope`)

Track: margin `12px 14px 0`, padding 4, gap 4, radius 10, bg `--seg`. Buttons: flex:1, h34, radius 8, 12/600, `--mut`. Active: white bg, `--ink`, `shadow-seg`. Use `role="group"` + `aria-pressed`.

### 4.8 Suggestion pill (`sg`)

min-h 36, padding 6 × 12, 1 px `--v-b`, radius 999, bg `--v-s`, `--v-d` 12/500. Hover bg `--v-t`. Wrap, centred, gap 8.

### 4.9 Chat

- **Messages container:** padding 14, flex column, gap 14.
- **User bubble:** right-aligned, max-width 85%, padding 10 × 14, radius `14 14 4 14`, bg `--v`, white 13/1.45.
- **Assistant row:** avatar 26 × 26 radius 7 `--brand-grad` with white `spark` 14, gap 8, then a column:
  - bubble: padding 10 × 14, radius `4 14 14 14`, bg `--ai-bubble`, 13/1.55; lists `padding-left:18px`; bold for key values.
  - **Sources** row (only if sources): "Sources:" 11 `--mut`, then tags (11/500 `--v-d` on `--v-t`, padding 3 × 8, radius 6, clickable).
  - **Actions** row, gap 2, margin-top 4: icon buttons `reply` ("Insert into reply"), `copy` ("Copy"), `thumb` ("Helpful"), icon 16.
- **Typing indicator:** assistant avatar + bubble (`--ai-bubble`, radius `4 14 14 14`, padding 12 × 14) with three 6 px dots `#A9A3C2`, opacity 0.3↔1 over 1 s, delays 0 / .2 / .4 s. `aria-label="EZOFIS AI is typing"`.
- Auto-scroll the body to the bottom after every new message.

### 4.10 Composer

Wrapper padding `10px 14px 12px`, border-top `--line`. Box (`<form>`): min-h 48, padding `4px 4px 4px 14px`, 1 px `--field`, radius 12, gap 8; `:focus-within` → border `--v` + 2 px `--v-b` outline. Input borderless, 13 px. Send button on the right. Fine print below: margin-top 6, 10.5 px `--mut`, `shield` 12, gap 4. Enter submits; empty input does nothing; input clears on send.

### 4.11 Search box (`sbox`)

Find: h44, padding 0 × 12, **1.5 px `--v` border**, radius 10, margin `14px 14px 10px`, `search` 18 `--v`, input 14 px borderless. Inside sheets: margin `0 0 8px`, h40, 1 px `--field` border (select-option search: h38, `--v-b` border, no icon).

### 4.12 Filter chip, add-filter, clear-all

- **Chip:** h32, padding `0 4px 0 10px`, radius 999, 1 px `--v-b`, bg `--v-t`, `--v-d` 12/500. Text is a button (edit; ellipsis at 220 px). Close is a 24 px round button with `x` 14 (hover bg `#E2DBFD`), `aria-label="Remove filter"`.
- **"+ Filter":** h32, px12, radius 999, **1 px dashed `--v-b`**, white, `--v` 12/600, `plus` 14.
- **"Clear all":** link button, shown only when a query or any filter is set.
- Row: padding `0 14px 12px`, wrap, gap 6.

### 4.13 Result row (Find)

`position:relative`, flex, align start, gap 10, padding `12px 6px 12px 14px`, bottom border `--line2`, hover bg `--row-hover`.
1. Icon 18/1.8: `.msg` → `mail` `--blu`; `.pdf` → `file` `--red`; other → `file` `--doc`.
2. Column (flex:1, gap 4): **name** as a link-style button 13/500 `--v`, underline on hover, `word-break:break-all` (full name visible, wraps); **status pill**; **meta** 11 `--mut` = `Type · Supplier (or Folder if no supplier) · PO · DD-MM-YYYY`, empty parts skipped.
3. `more` icon button (colour `--ink`; while its menu is open: bg `--hover-2`, `aria-expanded="true"`).

Results header strip (`rhead`): padding 8 × 14, bg `--subtle`, top + bottom border `--line`, 12/500 `--mut`: left "Name", right "N documents" / "1 document". Sort by document date, newest first.

### 4.14 Row menu

Absolute, `right:8px; top:44px` relative to the row, width 220, padding 6, white, 1 px `--line`, radius 12, `shadow-menu`, z-index above rows. Items h38, px10, radius 8, gap 10, 13 px `--ink`, icon 16 `--v`, hover `--hover`. Separator 1 px `--line2`, margin 4 × 0. Only one menu open at a time; clicking outside, Escape, typing in search, or choosing an item closes it.

Items, in this order:
1. `open` **Open in EZOFIS**
2. `clip` **Attach to new email**
3. `spark` **Ask AI about it**
4. — separator —
5. `flow` **Start workflow request**
6. `flowlink` **Link to existing workflow**

### 4.15 Stepper (Save flow)

Card: margin 12 × 14, padding 10 × 12, 1 px `--line`, radius 12, flex, gap 6, align centre.
Four dots (30 × 30, radius 8, 12/600) joined by connectors (`flex:1; min-width:4px; height:2px`).
- Done: bg `--grn`, white `check` 14/3; connector after it `--grn`.
- Active: bg `--v`, white number.
- Upcoming: bg `#EEF0F4`, `--mut` number; connector `--line`.
- **Only the active step shows its label**, inline right after its dot: name 13/600 over sub-text 11 `--mut`, `white-space:nowrap`.
- Step names (also each dot's `title`): **Received, Analysis, Fields, Done**. On "Done" all four are green and the label sits after dot 4.
- `aria-label="Step N of 4: <label>"`.

### 4.16 Section header (`ch`)

flex, gap 10, padding 12 × 14, bottom border `--line`. Icon box 36 × 36 radius 10, 1 px `--line`, `spark` 18 `--v`. Title 14/600, sub 11 `--mut`. Optional trailing actions.

### 4.17 Skeleton + spinner

Label bar: h10, radius 4, `--hover-2`, margin-bottom 8; field bar: h40, radius 8, `--bg`, margin-bottom 16. Five pairs, label widths 90 / 120 / 70 / 110 / 80 px, container opacity .7. Spinner: 30 px, 3 px border `#E2DBFD`, top border `--v`, 1 s linear rotation, centred over the skeleton with caption 13/500 below (gap 12).

### 4.18 Action tiles

2-col grid, gap 10. Tile: h84, 1 px `--line`, radius 12, white, column centred, gap 8, 12/500 `--ink`. Icon box 38 × 38 radius 10. Hover: border `--v-b`, bg `--v-s`. First tile (Ask AI) has a solid `--v` icon box with a white icon; the rest `--v-t` with `--v` icon.

### 4.19 Key–value row (`kv`)

flex, space-between, gap 12, 13 px. Key `--mut`; value 500, right-aligned.

### 4.20 Bottom sheet (all pickers and workflow dialogs)

![Sheet](./screens/15-choose-folder.png)

- **Scrim:** absolute inset 0 of the panel, `--scrim`, z 10. Click closes the sheet.
- **Sheet:** absolute, left/right/bottom 0, `max-height:90%`, white, radius `18px 18px 0 0`, `shadow-sheet`, flex column, z 11, `role="dialog" aria-modal="true"`.
- **Grab handle:** centred 40 × 4 bar, radius 2, `#D5D9E1`, padding-top 8 (decorative, `aria-hidden`).
- **Head:** padding `4px 8px 6px 14px`; title `<h2>` 16/600 flex:1; close icon button `x` 20, `aria-label="Close"`. A "drill-in" sheet puts a `back` icon button before the title.
- **Body:** flex:1, scrolls, padding `4px 14px 12px`.
- **Footer:** padding `12px 14px 14px`, border-top, gap 10, two `full` buttons [Cancel/Clear] [Primary].
- On open: focus the first input/select inside. Escape closes. Opening a sheet closes any row menu.
- **Never** use a centred modal, a new browser window, or `Office.context.ui.displayDialogAsync` for these — they're all bottom sheets inside the pane.

### 4.21 Option rows (`opt`), field-list rows (`fitem`), presets, doc chip

- **`fitem`** (filter field list): full-width button, h44, padding 0 × 10, radius 8, gap 10, 13 px; type badge 26 × 26 radius 6 bg `--hover` `--mut` 10/700 showing **"Aa"** (text), **"▾"** (choice) or `cal` icon (date range); label flex:1; "Set" 11/600 `--v` if the filter is active; `chev` 16. Hover `--hover`.
- **`opt`** (radio rows): `<label>`, min-h 42, padding 6 × 10, radius 8, gap 10, 13 px, hover `--subtle`, radio 18.
  - **Card variant (`opt wf`)**, for requests: align top, 1 px `--line`, margin-bottom 8; when checked: border `--v`, bg `--v-s`.
- **Preset pill:** h30, px10, 1 px `--field`, radius 999, 12 px; hover border + text `--v`.
- **Doc chip:** flex, gap 8, padding 10 × 12, radius 10, bg `--subtle`, 12/500, margin-bottom 14; icon `mail` (`--blu`) for an email, `file` (`--v`) for a document; text wraps (`word-break:break-word`).

### 4.22 Toast

Absolute inside the panel: left/right 14, bottom 16, z 30. Padding 12 × 14, radius 12, bg `--ink`, white 12 px, gap 8, `check` icon 16/2.4, `shadow-toast`, `role="status"`. Auto-hides after **2.8 s**; a new toast replaces the old one and restarts the timer. Sits above the footer and above sheets.

### 4.23 Empty state

Centred, padding 40 × 24, 13 px `--mut`. Optional line-art icon above and a link button below.

---

## 5. Navigation model

- **Three tabs in the header** — Ask AI (`spark`), Find (`search`), Save this email (`upload`) — plus the account avatar. They are the only top-level navigation. No hamburger, no side nav, no bottom tab bar.
- **Header title** per screen: `Ask AI`, `Find`, `Save email` (all three Save states).
- **Active tab:** Ask AI → `ai`; Find → `find`; Save → any of `save-analysis`, `save-fields`, `saved`.
- Clicking the **Save** tab (or the ribbon "Save email to EZOFIS") always starts at *Analysis* for an unsaved email. If the current email is already saved, switching to it while on Save shows the *Done* screen.
- Ribbon commands (Outlook side) open the pane on the matching tab: **Ask EZOFIS AI**, **Find a document**, **Save email to EZOFIS**.
- **Sign-in** is a full-pane screen with no header.

**Per-email state.** State is keyed to the selected Outlook item:
- Changing the selected email **clears the AI conversation** (and typing state).
- Save-form values, selected items and "saved" status are remembered **per email** for the session.
- If the user is on a Save screen when the selected email changes, go to *Done* if that email is saved, otherwise restart at *Analysis*. On other tabs, just re-render (the AI context line updates).

---

## 6. Screens

### 6.1 Sign in (first time)

![Sign in](./screens/01-sign-in.png)

Full pane, padding `48px 24px 24px`, column, gap 16.
1. Logo tile 40 × 40 + wordmark **"ezofis"** 24/700, gap 10.
2. Headline (margin-top 24): **"Your documents, right inside Outlook"**.
3. Primary button, h48, 14 px: **"Sign in with your work account"** (Microsoft SSO).
4. Flexible spacer — pushes the next block to the bottom.
5. Field **"EZOFIS workspace"** (input, pre-filled with the tenant host, editable).

After sign-in → **Ask AI**. "Sign out" (account sheet) → back here.

### 6.2 Header + account sheet

![Account](./screens/21-account.png)

Header per §1/§4. Avatar shows the user's initials (2 letters). Clicking it opens the **Account** sheet:
- kv "Signed in as" → user's name; kv "Workspace" → workspace host (margin-bottom 16 on the last).
- Full-width secondary button **"Sign out"**. No footer.

### 6.3 Ask AI

| Empty | Conversation | All files |
|---|---|---|
| ![](./screens/02-ask-ai-empty.png) | ![](./screens/03-ask-ai-conversation.png) | ![](./screens/04-ask-ai-all-files.png) |

**Layout (top → bottom):**
1. Header "Ask AI".
2. **Segmented control** (fixed, does not scroll): **"This email"** | **"All my EZOFIS files"**, `aria-label="What should AI look at"`.
3. **Context line** (fixed): margin `8px 14px 0`, 11 px `--mut`, icon 14, single line with ellipsis.
   - This email: `mail` icon + `<subject> (+N attachment[s])` (omit the bracket if there are none).
   - All files: `search` icon + **"Searching every file you can access"**.
4. **Body** (scrolls):
   - **Empty:** hero centred vertically (flex:1, gap 14, padding 16): 52 × 52 gradient tile, radius 14, white `spark` 26 → **"Hi {FirstName}, how can I help?"** → suggestion pills.
     - This email: *Summarise this email* · *What is the amount?* · *When is it due?* · *Draft a reply*
     - All files: *Find other Northwind documents* · *Which invoices are waiting for approval?* · *Show emails from Velotics* · *Contracts expiring in 2026* (in production, generate these from the user's recent data; keep 4, keep them short).
   - **Conversation:** chat per §4.9.
5. **Composer** (fixed): placeholder **"Ask about this email or your files…"**, fine print **"Only uses files you can access. Check sources before acting."**

**Behaviour**
- Clicking a suggestion sends it as a question.
- Switching scope **clears the conversation**.
- Typing indicator shows while waiting.
- **Sources:** "This email" + the first attachment for email-scoped answers. A source that points to a search (e.g. "Open in Find", a folder name) opens **Find** with that query and filters cleared. "This email" highlights the passage in the email (toast "Highlighted in the email").
- **Insert into reply** → puts the answer (the drafted reply text for "Draft a reply", otherwise the plain-text answer) into a reply to the current email; toast **"Inserted into a reply draft"**.
- **Copy** → clipboard (plain text); toast **"Copied"**.
- **Helpful** → toast **"Thanks for the feedback"**.
- No answer: *This email* scope → "I couldn’t find that in this email. Try **All my EZOFIS files**, or ask in a different way." All files → "I couldn’t find a clear answer. Try naming the supplier, document type or date."
- "Ask AI about it" from a Find row → switch to Ask AI, scope **All my EZOFIS files**, clear chat, and send *"Summarise {document name}"*.

### 6.4 Find

| Results | Row menu | Filters applied | No results |
|---|---|---|---|
| ![](./screens/05-find-results.png) | ![](./screens/06-find-row-menu.png) | ![](./screens/11-find-with-filters.png) | ![](./screens/07-find-empty.png) |

**Layout:** header "Find" → body containing: search box (`role="search"`, placeholder **"Search by name, supplier, PO…"**) → filter row (chips, "+ Filter", "Clear all") → results header strip → result rows. No footer.

**Behaviour**
- Search is **live** (filter as you type; debounce the API call ~250 ms) across name, supplier, PO and type.
- Filters AND together with the query.
- Chip text formats:
  - Text: `PO number: “6001”` (curly quotes)
  - Choice: `Status: Verifier`
  - Date range: `Date: 01-11-2026 – 30-11-2026`, `Date: from 01-11-2026`, `Date: until 30-11-2026`
- Clicking the chip text reopens that filter's detail sheet to edit; × removes it.
- Clicking a **document name** = Open in EZOFIS (toast "Opening {name} in EZOFIS").
- Menu actions: Open → toast as above; **Attach to new email** → new compose with the file attached (toast "New email opened with {name} attached"); **Ask AI about it** → §6.3; **Start workflow request** → §6.10 (document mode); **Link to existing workflow** → §6.11 (document mode).
- Empty: **"No documents match."** + link **"Clear search and filters"**.

### 6.5 Find → Add a filter (sheet)

| Field list | Choice | Date range |
|---|---|---|
| ![](./screens/08-filter-field-list.png) | ![](./screens/09-filter-select.png) | ![](./screens/10-filter-date.png) |

**Step 1 — field list.** Title **"Add a filter"**. Search box **"Search fields…"** (filters rows live). Rows (`fitem`): *File name* (Aa), *PO number* (Aa), *Document type* (▾), *Status* (▾), *Supplier* (▾), *Folder* (▾), *Document date* (calendar). In production, build this list from the tenant's index fields. No footer.

**Step 2 — field detail.** Title = back button + field label. Footer: **Clear** | **Apply**.
- **Text:** label **"Contains"**, input placeholder **"Type text…"**.
- **Choice:** compact search (placeholder **"Search"**), caption **"Choose one"** (11 px `--mut`), radio rows with the value and its count in `--mut` — `Verifier (3)`. Single select.
- **Date range:** two-up **From** / **To** date inputs → caption **"Quick pick"** → presets **Last 7 days · Last 30 days · This month · This year** (presets fill both inputs; they don't apply until Apply). If From > To, swap them on apply.

Apply with an empty value removes that filter. **Clear** removes it and closes. Back returns to the field list without applying.

### 6.6 Save email — Step 2: Analysis

![Analysis](./screens/12-save-analysis.png)

Header "Save email" →
1. Stepper at **2 · Analysis / "Reading email…"** (step 1 done).
2. Email card (`filec`): padding `0 14px 12px`, bottom border; `mail` 20 `--blu`; subject 13/600 single-line ellipsis; below it 11 `--mut` `"{Sender} · N attachment[s]"`.
3. Section header: **"Email details"** / **"Reading email and attachments…"**.
4. Skeleton form with centred spinner and **"EZOFIS AI is reading your email…"**.

No footer. When analysis returns, go to **Fields** automatically. If it fails, go to Fields with whatever was extracted and the warning banner listing what's missing — never leave the user on the spinner.

### 6.7 Save email — Step 3: Check details

| Ready | Missing fields |
|---|---|
| ![](./screens/13-save-fields-ready.png) | ![](./screens/14-save-fields-errors.png) |

Header "Save email" →
1. Stepper at **3 · Fields / "Review before saving"**.
2. Section header **"Email details"**, sub **"{filled} of 5 fields ready · {n} item[s]"** (fields counted: Folder, Document type, Supplier, Reference no., Received date). Trailing: **re-read** button (40 × 40, radius 8, bg `--teal-t`, `--teal` `refresh` 18, label "Read the email again") and a compact primary **"Save"** button (`upload` 16).
3. Form (padding `14px 14px 4px`), in this order:
   1. Banner — warning *"N required field(s) need(s) to be filled."* / *"Select at least one item to save."* (when that's the only problem), or success *"All required fields are filled. Ready to save."*
   2. **What to save \*** — counter *"N of M selected"*; item list (email + each attachment, all checked by default).
   3. **Folder \*** — picker (§4.3) + AI marker.
   4. **Document type \*** — select, placeholder "Select…", + AI marker.
   5. **Supplier / sender company \*** — input, placeholder "Enter supplier", + AI marker.
   6. Two-up: **Reference no.** (placeholder "e.g. invoice no.") | **Received date \*** (date).
   7. **After saving** (optional) — select: *Just save* (default) · *Start a workflow request* · *Link to an existing workflow*.
4. Footer: **Cancel** | **Save to EZOFIS** (primary, `upload` 16).

**Behaviour**
- AI pre-fills folder, type, supplier, reference and received date; each pre-filled field shows the AI marker.
- Banner, counters and `warn` borders update **live** on every input/change.
- Save (either button) with problems: banner becomes `role="alert"`, focus + scroll (centre) to the first problem, toast **"Please fill: Folder, Document type, …"** (labels: What to save, Folder, Document type, Supplier, Received date).
- Re-read discards edits for this email and returns to Analysis.
- Cancel → Ask AI.
- On success → **Done**, then, if *After saving* was set, immediately open the Start or Link sheet for this email.

### 6.8 Choose a folder (sheet)

![Folder](./screens/15-choose-folder.png)

Title **"Choose a folder"**. Search **"Search any folder…"** (live; matches the full path). One radio row per folder: indent `10px + depth × 14px`; `folder` icon 16 `--v`; leaf name, with the full path (`A › B › C`) underneath in 11 px `--mut`. Current folder pre-selected. No match → **"No folder matches."** Footer: **Cancel** | **Select folder**. Nothing selected → toast "Please choose a folder". Success → close, update picker, toast **"Folder set to {path}"**. Path separator is ` › ` (U+203A with spaces).

### 6.9 Save email — Step 4: Done

![Done](./screens/16-save-done.png)

Header "Save email" →
1. Stepper all done, label **"Done" / "Saved to EZOFIS"**.
2. Success block (centred, padding `12px 0 16px`, gap 8): 52 px circle `--grn-t` with `check` 26/2.6 `--grn-d`; **"Saved to EZOFIS"** 17/600.
3. Summary card (margin `0 14px 16px`, 1 px `--line`, radius 12):
   - Top strip (bg `--subtle`, bottom border, padding 8 × 14): one line per saved item — icon 15 + name in 12.5/500 `--v`, single-line ellipsis. The email line shows **"{subject}.msg"**.
   - kv rows (padding 12 × 14, gap 8): **Folder**, **Type**, **Status** (pill, e.g. Verifier), **Workflow** (only if one was started/linked; value in `--v-d`, e.g. "Invoice Approval (P2P) · WF-2026-0148 submitted" or "… · linked to REQ-2026-0419").
4. Tiles: **Ask AI** · **Open** · **Start workflow** · **Link to workflow**.

No footer. Open → open the saved item in EZOFIS (toast "Opening the saved email in EZOFIS").

### 6.10 Start a workflow request (sheet)

| With form | No form needed |
|---|---|
| ![](./screens/17-wf-start-form.png) | ![](./screens/18-wf-start-no-form.png) |

Opened from: Done tile, *After saving = Start*, or a Find row (document mode).
Title **"Start a workflow request"**.
1. Doc chip — email mode: `"{subject} (+N attachments)"`; document mode: the file name.
2. **Workflow \*** select, placeholder **"Select a workflow…"**; options that have a form get the suffix **" · has form"**. **Pre-select** the AI-suggested workflow (from the email/document type).
3. Then one of:
   - No workflow chosen → nothing more.
   - Workflow without a form → success banner **"No form needed – the email and attachments are submitted as is."** Document mode: **"No form needed – the document is submitted as is."** (the prototype says "the email" here; that's a prototype slip, use "the document").
   - Workflow with a form → **form card**: 1 px `--line`, radius 12; header (bg `--subtle`, padding 10 × 12, bottom border): 32 × 32 radius 8 `--v-t` box with `flow` 16, title (13/600, e.g. "Invoice approval form"), sub 11 `--mut` **"Filled by EZOFIS AI from the email – please check"** ("document" in document mode). Body padding 12: status banner (*"N required field(s) need(s) to be filled."* / *"Form complete – ready to submit."*) and the workflow's form fields rendered with the standard field components, AI marker on AI-filled values, placeholder **"Enter {label}"**.
4. Footer: **Cancel** | **Submit request** (primary, `flow` 16).

**Behaviour.** Changing the workflow re-renders the form with fresh AI values and focuses its first field. Banner updates live. Submit with no workflow → select gets `warn`, focused, toast "Please choose a workflow". Missing form fields → `warn` on them, focus first, toast "Please fill: …". Success → close, toast **"Request {WF-id} submitted to {workflow} with form + email & attachments"** (variants: "with email & attachments", "with document", "with form + document"); in email mode record it on the Done screen's Workflow row.

### 6.11 Link to an existing workflow (sheet)

| No workflow chosen | Requests |
|---|---|
| ![](./screens/19-wf-link-empty.png) | ![](./screens/20-wf-link-requests.png) |

Title **"Link to a workflow"**.
1. Doc chip (as §6.10).
2. **"1. Workflow \*"** select, **"Select a workflow…"**; options show the open-request count: `Contract Approval (3)`.
3. No workflow → empty state with `flowlink` 28/1.6 and **"Choose a workflow to see its requests."**
4. With a workflow → **"2. Request \*"** label, search box **"Search request number, e.g. REQ-2026-0412"** (matches number + title; focus moves here after choosing a workflow), then request cards (`opt wf`): radio · number (600) over title (12 `--mut`) · status pill. No match → **"No request matches that number in {workflow}."**
5. Footer: **Cancel** | **Link email** / **Link document** (primary, `flowlink` 16).

**Behaviour.** No workflow → select `warn` + focus + toast "Please choose a workflow first". No request → toast "Please choose a request". Success → close, toast **"Linked to {REQ-id} ({workflow})"**, record on Done screen in email mode.

### 6.12 Toast

![Toast](./screens/22-toast.png)

See §4.22. All confirmation messages in this guide are toasts; never use `alert()` or a modal for confirmations.

---

## 7. Copy deck

All user-visible strings in one place. Keep wording, punctuation (en dash `–`, ellipsis `…`, curly quotes `“ ”`, `›`) and sentence case exactly. Put them through your i18n layer.

| Key | Text |
|---|---|
| tab.ai / tab.find / tab.save | Ask AI · Find a document · Save this email (tooltips/aria) |
| title.ai / title.find / title.save | Ask AI · Find · Save email |
| ribbon | Ask EZOFIS AI · Find a document · Save email to EZOFIS · Show panel / Hide panel |
| signin.headline | Your documents, right inside Outlook |
| signin.cta | Sign in with your work account |
| signin.workspace | EZOFIS workspace |
| account | Account · Signed in as · Workspace · Sign out |
| ai.scope | This email · All my EZOFIS files |
| ai.ctx.all | Searching every file you can access |
| ai.hello | Hi {firstName}, how can I help? |
| ai.placeholder | Ask about this email or your files… |
| ai.fine | Only uses files you can access. Check sources before acting. |
| ai.sources | Sources: |
| ai.actions | Insert into reply · Copy · Helpful |
| ai.typing | EZOFIS AI is typing |
| find.placeholder | Search by name, supplier, PO… |
| find.filter / clear | Filter · Clear all |
| find.head | Name · {n} documents / 1 document |
| find.empty | No documents match. · Clear search and filters |
| menu | Open in EZOFIS · Attach to new email · Ask AI about it · Start workflow request · Link to existing workflow |
| filter.title | Add a filter · Search fields… · Set |
| filter.text | Contains · Type text… |
| filter.choice | Search · Choose one |
| filter.date | From · To · Quick pick · Last 7 days · Last 30 days · This month · This year |
| filter.foot | Clear · Apply |
| save.steps | Received · Analysis · Fields · Done |
| save.analysis | Reading email… · Email details · Reading email and attachments… · EZOFIS AI is reading your email… |
| save.fields.sub | Review before saving · {x} of 5 fields ready · {n} items |
| save.fields | What to save · {n} of {m} selected · Email message (.msg) · Folder · Choose a folder · Change · Document type · Select… · Supplier / sender company · Enter supplier · Reference no. · e.g. invoice no. · Received date · After saving (optional) · Just save · Start a workflow request · Link to an existing workflow |
| save.banner | {n} required field(s) need(s) to be filled. · Select at least one item to save. · All required fields are filled. Ready to save. |
| save.buttons | Save · Save to EZOFIS · Cancel · Read the email again |
| save.ai | Filled by EZOFIS AI |
| save.done | Saved to EZOFIS · Folder · Type · Status · Workflow · Ask AI · Open · Start workflow · Link to workflow |
| folder | Choose a folder · Search any folder… · No folder matches. · Cancel · Select folder |
| wf.start | Start a workflow request · Workflow · Select a workflow… · · has form · No form needed – the email and attachments are submitted as is. · Filled by EZOFIS AI from the email – please check · Form complete – ready to submit. · Enter {label} · Submit request |
| wf.link | Link to a workflow · 1. Workflow · 2. Request · Choose a workflow to see its requests. · Search request number, e.g. REQ-2026-0412 · No request matches that number in {workflow}. · Link email / Link document |
| toasts | Inserted into a reply draft · Copied · Thanks for the feedback · Highlighted in the email · Opening {name} in EZOFIS · New email opened with {name} attached · Please fill: {labels} · Please choose a folder · Folder set to {path} · Opening the saved email in EZOFIS · Please choose a workflow · Please choose a workflow first · Please choose a request · Request {id} submitted to {wf} with … · Linked to {id} ({wf}) |

---

## 8. Mapping prototype → real Outlook (Office.js)

The prototype fakes some Outlook behaviour. In the add-in:

| Prototype | Real add-in |
|---|---|
| Ribbon group "EZOFIS" with 3 buttons + Show/Hide panel | `manifest` `ExtensionPoint` (MessageReadCommandSurface) with three `ShowTaskpane` buttons that open the same pane on different routes (e.g. `taskpane.html#/ai`, `#/find`, `#/save`). Show/Hide is Outlook's own pane toggle; don't build it. Enable **pinning** (`SupportsPinning`) so the pane follows the selected email. |
| Selecting another email | `Office.context.mailbox.addHandlerAsync(Office.EventType.ItemChanged, …)` → apply the per-email rules in §5. |
| Email subject / sender / attachments | `item.subject`, `item.from`, `item.attachments` (exclude inline images from "What to save"). |
| "Insert into reply" + reply draft box | `item.displayReplyForm({ htmlBody })` (or `displayReplyAllForm`). |
| "Attach to new email" | `Office.context.mailbox.displayNewMessageForm({ attachments: [{ type:'file', name, url }] })`. |
| "In EZOFIS" tag in mail list / "Saved in EZOFIS · folder · workflow" flag in reading pane | Outlook UI can't be drawn into. Use an Outlook **category** (e.g. "In EZOFIS", green) via `item.categories.addAsync`, and keep the details in item `customProperties`. On load, read them so the Save tab opens on **Done** for already-saved emails. |
| Toasts, sheets, menus | Inside the pane only (§4.20, §4.22). Do not use `displayDialogAsync` for them. Sign-in may use the dialog API / NAA for the SSO popup only. |
| `dev.ezofis.com` workspace | Tenant host; every API call carries the tenant (`X-Tenant-Id` / JWT `tid`). |

Office themes: keep the pane white with the EZOFIS palette regardless of Outlook theme (the prototype is light-only). If dark mode is added later, define it as a second token set — never per-component overrides.

---

## 9. Accessibility and interaction details

- Every icon-only control: `aria-label` + `title`. Decorative SVGs: `aria-hidden="true"`.
- Tabs/segments/toggles use `aria-pressed`; the row "more" button uses `aria-expanded`; menus `role="menu"` / `role="menuitem"`.
- Inputs have real `<label for>`; visually hidden labels where the design shows none (search boxes, composer).
- Escape closes the open sheet, else the open row menu.
- Focus: first field when a sheet opens; the search box after choosing a workflow in Link; first invalid field on failed submit (scroll it to the centre).
- Toast and status banners are live regions (`role="status"`); failed-submit banner `role="alert"`.
- Hit areas ≥ 36 px; primary controls 40 px.
- Long text: names in Find wrap (`break-all`); everything single-line elsewhere ellipsizes (context line, email card subject, item names, chip text, saved-item names).

---

## 10. Acceptance checklist

Compare each item at 360 px against `prototype.html` and the PNG in `screens/`. Also spot-check at 320 px and 450 px.

**Foundations**
- [ ] Poppins loaded and applied to form controls too.
- [ ] All colours come from the §2.1 tokens; no other hex in screen code.
- [ ] Control heights match §2.4 (measure buttons, inputs, header, tabs).
- [ ] Icons are the prototype's SVG paths, stroke style per §3.
- [ ] Only the body scrolls; header, AI scope/context, composer and footers stay fixed.
- [ ] Sheets, toasts and menus are positioned inside the pane.

**Header** — logo tile gradient; title per screen; 3 tabs in order AI/Find/Save; active state violet tint; avatar initials.

**Sign in** — layout, copy, workspace field pinned to bottom.

**Ask AI** — segmented control; context line ellipsis; hero + 4 suggestions per scope; bubble shapes/colours; sources tags; 3 action icons; typing dots; composer focus ring; fine print; scope switch clears chat; email change clears chat; auto-scroll.

**Find** — 1.5 px violet search box; chips + dashed "+ Filter" + "Clear all"; results strip with count; row icon colours by file type; name link wraps; status pill colours; meta order; row menu items/order/separator; empty state.

**Filter sheet** — field list badges (Aa / ▾ / calendar) and "Set"; back button; text/choice/date variants; counts on choices; presets; Clear/Apply.

**Save – Analysis** — stepper step 2; email card; skeleton + spinner; auto-advance; failure path.

**Save – Fields** — stepper step 3; section header with re-read (teal) and Save; live banner; item list with "Email message (.msg)"; AI markers; folder picker; two-up row; After saving; Cancel/Save to EZOFIS; validation focus + toast.

**Folder sheet** — indented tree rows with path subtitle; search; empty text; Select folder.

**Save – Done** — all-green stepper; success circle; summary card (items, Folder, Type, Status pill, Workflow); 2 × 2 tiles with the first solid; auto-open sheet per "After saving".

**Start workflow** — doc chip; "· has form" options; AI pre-selection; no-form banner; form card header + banner + fields; validation; success toast; Workflow row on Done.

**Link workflow** — numbered labels; counts in options; empty state; request search; card selection style; status pills; no-match text; Link email/document; toasts.

**Account sheet** — kv rows + Sign out.

**Toast** — dark, bottom of pane, check icon, 2.8 s.

---

## 11. Common reasons the build drifts from the prototype

Check these first when something "looks off":

1. Fluent UI / Mantine / browser defaults leaking in (button heights 32, Segoe UI font, blue focus rings, default select arrows padding). Reset or wrap them with the §4 components.
2. Centred modals or `displayDialogAsync` instead of in-pane **bottom sheets**.
3. Whole-pane scrolling instead of body-only scrolling, so footers/composer scroll away.
4. Wrong gutters (16 or 12 instead of **14**) and wrong radii (everything 4 px).
5. Icons from another set, or filled instead of stroked.
6. Stepper showing all four labels instead of only the active one.
7. Validation only on submit on the Save form (should be live) or live on the workflow form (should start after first submit).
8. Toasts rendered at the window level, or using Outlook notification messages instead.
9. Chips/pills using square corners or the wrong tint (chips are `--v-t` with `--v-b` border; status pills are blue/green/yellow).
10. Technical IDs or raw API field names shown in labels, toasts or errors.
