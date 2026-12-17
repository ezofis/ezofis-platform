# Testing the Outlook add-in on dev.ezofis.com

Run this before raising the pull request. Use a test organisation on `dev.ezofis.com` only (never `cloud.ezofis.com`):
saving and starting requests create or change real records.

## Before you start

- [ ] `npm install`, `npm test` (all tests pass), `npm run certs` once, `npm run dev`
- [ ] `.env.local` has `VITE_MSAL_CLIENT_ID_PLUGIN` = the non-prod Outlook Entra app
- [ ] Test mailbox in Outlook on the web (outlook.office.com), with `manifest/outlook.dev.xml` sideloaded
- [ ] The same email is a user on `dev.ezofis.com` with login type Microsoft
- [ ] In that organisation: a repository with documents, a published workflow with a simple start form (text,
      number, date, dropdown), and an open request of yours to link to
- [ ] An email in the mailbox with a PDF attached (an invoice works best)
- [ ] Open https://localhost:3100/index.html in the browser first: it must load with no certificate warning. A
      warning, or "This site can't be reached", means Outlook will show a blank EZOFIS pane: restart `npm run dev`
      or run `npm run certs` again (the certificate lasts 30 days).

## If the EZOFIS pane is blank or shows an error

The pane now always shows a message when it can't start ("could not load Office.js", "did not finish opening",
"could not start" or "stopped with an error", with the cause). A pane that is still pure white means Outlook never
reached `https://localhost:3100`: check `npm run dev` is running, then the certificate step above. Then close the
pane and open it again.

## Reading the console (when something doesn't work)

Right-click inside the EZOFIS pane → **Inspect** → **Console**, and type `[EZOFIS]` in the filter box. Every step and
problem is one line: `[EZOFIS] <area>: <what happened>`, with the details after it. Areas: Start-up, Sign-in, API,
Outlook, Word, Save, Find, Ask AI, Workflow, Drafts. Grey (info) lines are the steps that went well; yellow (warning)
lines are problems the screen told the user about; red (error) lines stopped the add-in. Failed server calls show the
method and path, the status, EZOFIS's own words (`server`) and what the user was shown (`shown`). Tokens, passwords and
document content are never logged. Send the yellow and red lines with a bug report.

## Checklist

Mark each row Pass / Fail. For a failure note what you saw, a screenshot and the red lines from the console
(right-click the panel → Inspect → Console).

| # | Area | Do this | Expected |
|---|---|---|---|
| 0 | Ribbon | Remove the add-in and add `manifest/outlook.dev.xml` again (the manifest changed). Outlook on the web / new Outlook: **Apps → EZOFIS**. Classic Outlook: **EZOFIS** tab | One **EZOFIS** item with the EZOFIS logo, no menu: it opens the panel directly. Classic: one EZOFIS button on the EZOFIS tab |
| 0a | Opening | Open EZOFIS with an email selected; then click **Home** (left of the title) | Opens on **Save email** for that email (no home page or welcome screen); Home opens **Ask AI**. No pin tip card and no "Take the tour" link anywhere |
| 0b | Selection | Pin the pane. Select another email; click the same email again; select no email (e.g. an empty folder or Ctrl-click to clear) | Another email: Save email opens for it. The same email again: nothing resets and the tab doesn't change. No email (Outlook on the web / new Outlook): the pane stays open on Ask AI; Ask AI says "Select an email to use this action" with its suggestions greyed out |
| 0c | Drafts | Save email: change a field, leave a required field empty; wait a second. Then switch to Find and back, select another email and back, open the email in a new window, close and reopen EZOFIS | "Draft saved" shows briefly, then "Your changes are kept as a draft" with **Discard draft**. Every time you return, the form is as you left it (no second "reading"). Another email has its own form. Save still asks for the empty required field |
| 0d | Drafts | Save the email; on another email press **Discard draft** | After saving, reopening that email shows Done (no draft). Discard: "Draft discarded" and the email is read afresh |
| 0e | Pinning | Tour's last step: open an email → ribbon **More apps** → right-click EZOFIS → **Pin** | EZOFIS stays on the ribbon; one click opens the panel |
| 1 | Sign in | Open an email, open EZOFIS (first time on this computer) | No sign-in screen: "Signing you in to EZOFIS…", then the panel. At most once, Microsoft's own consent window after pressing Retry. No avatar or sign-out in the header |
| 2 | Sign in | Belong to two EZOFIS organisations, with login type **MS Entra ID** in only one of them; open EZOFIS | Signs in to the one that accepts Microsoft (the other is skipped; the console shows `Sign-in: Step 3 of 3: <name> skipped`), and tries it first next time. If neither accepts Microsoft: one message saying so. No picker |
| 2a | Tour | First sign-in on this computer | A 5-step tour; each tab it explains is highlighted and opened; the last step shows how to pin EZOFIS. Skip, ×, or Get started closes it, and it never comes back on this computer |
| 3 | Ask AI | Find → … → Ask AI about it (searches every file) | An answer with source chips; a chip opens Find with that text |
| 4 | Ask AI | This email, on an email not saved yet → What is the amount? / When is it due? / Summarise this email | The first two quote the matching lines of the email (source chip "This email"); the summary asks you to save the email first |
| 5 | Find | Type part of a supplier or file name | Results from all repositories after a short pause; each line reads Type · Supplier (or the repository) · PO · date |
| 6 | Find | Narrow the pane (about 300 px). The bar shows only Repository, Document date and More filters, side by side, wrapping onto new lines (More filters and Reset too); no sideways scrolling and no scrollbars anywhere. Repository pill → one repository; Status (or another list field) → tick two values → Apply; Document date → This month, then Custom range; More filters → a number field → Min / Max → Apply; Reset | Pills scroll sideways in one row; menus drop down inside the panel; values show counts; active pills turn violet with their value and ×; results match; Reset clears all filters |
| 7 | Find | "…" → Open in EZOFIS | The document opens in EZOFIS in the browser |
| 8 | Find | "…" → Attach to new email | A new email opens with the file attached |
| 9 | Archive | Select an email with a PDF; the Archive tab opens | **Choose a folder** opens first and lists **repositories only** (no folders, no navigation, nothing slow to load). Pick one → "Extracting fields…" → the repository's fields are filled from the email and the ticked attachments (scan icons) |
| 9a | Archive | After the fields were extracted, select another email and come back; close and reopen EZOFIS | The form and its extracted values are still there: nothing is extracted again |
| 9b | Archive | Save an email with two attachments, twice into the same folder, in a repository whose **Version Strategy** is Incremental, then Timestamp, then Replace | Names follow the repository's naming field (the email is an .eml); the second save is a new version as the strategy says (`_v2`, `_yyyyMMdd_HHmmss`, or the same name with the earlier file in the trash), never a name the add-in made up. An attachment keeps its own name only when the naming field is "Filename" (see CHANGELOG) |
| 9c | Archive | After saving | **Archive Success** at the top with the **full folder path** right under it; no box listing the uploaded files; then the same sections, labels, order and values as the document's Details in V6 (compare with EZOFIS → the file → Details); **Version history of every uploaded file** (the email and each attachment, each named, with its versions); Open, Start workflow, Link to workflow; the link **Do you want to save this mail to another folder?**. Open, Start workflow, Link to workflow and the link "Do you want to save this mail to another folder?" stay pinned at the bottom of the pane even when the page is long |
| 9d | Archive | **Do you want to save this mail to another folder?** | The repository picker opens for the same email; pick another repository → fields extracted → a second copy is saved there |
| 9e | Archive | Change a field (Draft saved shows), then press **Cancel**. Repeat, pressing **Discard draft** | Both do the same: the Archive flow is left (Ask AI opens), the draft is cleared ("Draft discarded"), and opening Archive again starts at Choose a folder |
| 9f | Ask AI | On an email **not** archived, This email → a suggested question (or a typed one) | "This email hasn't been saved to EZOFIS yet." with **Save Document** (opens Archive); the next question is answered. On an archived email the first question is answered at once. A question from Find (all files) is never checked |
| 10 | Save email | Clear two required fields, press Save | Stops; one toast names both ("Please fill: …"); the first is focused |
| 11 | Save email | Folder → Change → search part of a folder name → pick one → Select folder (also try a folder in another repository); then Upload | The folder fields are filled; Done screen shows Folder, Type and Status; the email shows "Saved in EZOFIS · …" at the top; in EZOFIS the PDFs are related documents of the email |
| 11a | Save email | Save two different emails with the same subject and date to the same folder | The first is "<date> <subject>.eml", the second "<date> <subject> (2).eml"; both are separate documents in EZOFIS (no versions). The Done screen shows each full name |
| 11b | Save email | Emails with 0, 1, 5 and 15+ attachments (one over 20 MB, a signature logo in the body); save the 15+ one | Logos/signatures are not listed; every file shows its size; long names end in "…"; Select all / Clear above more than 3; the list scrolls; each file shows progress while saving and becomes its own document. If one fails, it is named at the top of Done with Retry, which saves just that file |
| 11c | Save email | Save to a repository with a **Filename** field; change it to e.g. "INV-51 Velotics" | The field starts as "<date> <subject>"; the email is saved as "INV-51 Velotics.eml" in EZOFIS (Done shows that name) |
| 12 | Save email | Select another email, then the saved one again, Save tab | Opens on Done (folder, type, status); "Save this email again" shows the form with "Already saved to … on …" |
| 13 | Ask AI | This email (now uploaded) → **Summarise this email**, then **Summarise the attachments** | The result looks like V6's AI Summary page for that file (compare with EZOFIS → the file → AI Summary): a header "AI Summary" with the file name and the **Confidence %**, **Document Summary**, **Key Facts Extracted** (a tick on each fact; bold/underlined words as V6 shows them). One result per attachment, each named. It opens at its top. Copy and Insert into reply use the summary and the facts as plain text. Nothing from V6's hidden cards (compliance, recommendations, trend insight) appears |
| 14 | Workflow | Save another email with "After saving: Start a workflow request" | Start sheet opens (workflows with a form say "· has form"); form pre-filled; Submit gives a request number; Done card shows it |
| 15 | Workflow | Choose a workflow whose form has rules or a table | "This request needs EZOFIS" and Open in EZOFIS, no Submit |
| 16 | Workflow | Find → "…" → Link to existing workflow → a workflow → a request | Your inbox/sent requests listed; Link adds the document to the request in EZOFIS |
| 21 | Panes | Pin the panel; on the Save tab, change a field, select another email, then the first again | Each email keeps its own form (no second "reading"); Ask AI's conversation clears on each new email |
| 22 | Panes | Narrow the reading pane (or use new Outlook) | Everything still fits; buttons on one line |
| 23 | Session | Wait for the 1-day token to expire, or clear it, then click something | Back to sign-in with a message; after signing in you are on the same tab |
| 24 | Controls | Save tab: open Document type, type part of a value, then a new value → "Use …"; open Received date, pick a day, type 7/12/2026, try 31-02-2026; open After saving near the bottom | V6-style list with search and radio rows; the calendar opens above or below so it is always fully visible; typed dates become 07-12-2026, an impossible date goes back to the last good one; Escape closes only the list |
| 25 | Loading and errors | Turn Wi-Fi off (or block dev.ezofis.com in the browser's DevTools → Network → Block request URL), then open Find, Save and a workflow sheet; turn it back on and press **Try again** | Each screen shows a spinner with what it is loading ("Still working…" after a few seconds), then the problem with **Try again** instead of an empty or frozen screen; Try again loads it |
| 26 | Organisation | Open the pane and look under the title | The name of the organisation you are signed in to, in small grey text. With one organisation it is plain text; with more than one it has a small arrow and is a button |
| 27 | Organisation | (An account in more than one organisation) tap the organisation name → choose another → **Switch** | The panel starts again in that organisation: its name shows under the title, Ask AI is empty, Find and Archive use that organisation's repositories. A Sandbox is not in the list (open it from the EZOFIS web app) |
| 28 | Organisation | In the switcher choose an organisation where your login type is not Microsoft | A plain sentence names it and says to ask your administrator; the sheet stays open and the current organisation keeps working |
| 29 | Archive | In an organisation where you have no repository, open Archive | "You don't have access to any repositories in <organisation>…" (with the switcher hint when you have several); **no** green "All required fields are filled" banner; both Upload buttons are off; **Choose a folder** says "No repositories are available for your account in this organisation" and Select is off |

## After testing

- [ ] All rows pass, or each failure is reported as an issue (**Issues → New issue → Test failure**)
- [ ] `npm run check` passes

## Release sign-off (before integrating into ezofis-platform)

Fill this in only when **every** row above passes on the same testing build, then commit it. See
`docs/WORKFLOW.md`, step 7.

| | |
|---|---|
| Testing build (release title) | |
| Version to tag | v |
| Tested by | |
| Date | |
| Outlook versions tested | Outlook on the web / new Outlook / classic Outlook |
| dev.ezofis.com organisation | |
| Rows passed | __ of 24 |
| Open issues accepted for later | (none, or issue numbers) |
| TL approval to integrate | |
