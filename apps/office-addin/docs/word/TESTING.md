# Testing the Word add-in on dev.ezofis.com

Run this before raising the pull request. Use a test organisation on `dev.ezofis.com` only (never `cloud.ezofis.com`):
saving, starting requests and inserting into documents create or change real records.

Rows are added phase by phase as the screens are built (`docs/word/START-HERE.md`, section 8). Rows marked
_(Phase n)_ are not built yet: skip them.

## Before you start

- [ ] `npm install`, `npm test` (all tests pass), `npm run certs` once, `npm run dev`
- [ ] `.env.local` has `VITE_MSAL_CLIENT_ID_PLUGIN` = the non-prod Entra app (the same one Outlook uses)
- [ ] Word with `manifest/word.dev.xml` sideloaded:
      Word on the web: open a document → **Home → Add-ins → More add-ins → My add-ins → Upload My Add-in**;
      Word for Windows: `npx office-addin-debugging start manifest/word.dev.xml desktop`
- [ ] The same email is a user on `dev.ezofis.com` with login type Microsoft
- [ ] If Word says custom add-ins are blocked: the Microsoft 365 admin must allow them (Integrated apps / user role
      "My Custom Apps"). Until then, open `https://localhost:3100/index.html` in a browser to check the screens.

## Reading the console (when something doesn't work)

Right-click inside the EZOFIS pane → **Inspect** → **Console**, and type `[EZOFIS]` in the filter box. Every step and
problem is one line: `[EZOFIS] <area>: <what happened>`, with the details after it. Areas: Start-up, Sign-in, API,
Outlook, Word, Save, Find, Ask AI, Workflow, Drafts. Grey (info) lines are the steps that went well; yellow (warning)
lines are problems the screen told the user about; red (error) lines stopped the add-in. Failed server calls show the
method and path, the status, EZOFIS's own words (`server`) and what the user was shown (`shown`). Tokens, passwords and
document content are never logged. Send the yellow and red lines with a bug report.

## Checklist

Mark each row Pass / Fail. For a failure note what you saw, a screenshot and the red lines from the console
(Word on the web: browser developer tools; Word for Windows: right-click the panel → Inspect → Console).

| # | Area | Do this | Expected |
|---|---|---|---|
| 0 | Ribbon | Re-add `manifest/word.dev.xml` (the manifest changed), open a document, look at the ribbon tabs | An **EZOFIS** tab with one **EZOFIS** button (the EZOFIS logo); it opens the panel on the launcher: "This document" with its status and cards for Ask AI, Find a document, Upload |
| 1 | Ribbon | Click each button in turn | Each opens the EZOFIS panel on the right; one panel, not three |
| 2 | Sign in | Open the EZOFIS panel (first time on this computer) | No sign-in screen: "Signing you in to EZOFIS…" with your Microsoft account, then the panel (at most once, Microsoft's own consent window after Retry). No email/password, no avatar, no Sign out |
| 3 | Sign in | Look for any other way to sign in | There is none: Microsoft only. An account that EZOFIS only allows with a password gets the message to ask the administrator to switch it to Microsoft |
| 4 | Sign in | In the same browser, Outlook on the web signed in to EZOFIS; open Word | Word signs in on its own (its own session, with the same Microsoft account); Outlook stays signed in |
| 5 | Sign in | In EZOFIS (web) → your login history | The Word sign-in is listed as WORD |
| 6 | Panel | Open the panel with the EZOFIS button | Opens on **Ask AI** (no launcher): Home button, title, the three tabs and your initials, as in Outlook |
| 7 | Panel | Click the three tab icons, then **Home** | Each opens its tab (title Ask AI / Find / Save document); Home opens Ask AI. No Outlook wording anywhere (This document, Save this document, Insert into document) |
| 8 | Panel | Look at the header | Home button, title, three tabs; no avatar or account sheet (as Outlook) |
| 10 | Find | Type part of a supplier or file name | Results from all repositories, newest first, each naming its repository |
| 11 | Find | Repository chip → one repository; + Filter → a text field → Contains; a list field → a value; Document date → Last 30 days | Chips appear; results match; Clear all resets |
| 12 | Find | "…" on a **.docx** → **Open in new Office file** | A new Word window opens with the document (Word on the web: a new tab) |
| 13 | Find | "…" on a **PDF** | "Open in new Office file" is greyed out (hover: Word documents only) |
| 14 | Find | "…" → Open in EZOFIS | The document opens in EZOFIS in the browser |
| 15 | Find | "…" → Start workflow request → a workflow with a simple form → Submit | A request number in the toast; the document is attached to the request in EZOFIS |
| 16 | Find | "…" → Link to existing workflow → a workflow → a request → Link | Toast; the document is linked to that request in EZOFIS |
| 17 | Save | New document with some text (a supplier agreement) → **Save** tab | Opens at once with no AI (same screen as Outlook: What to save, Folder, fields, Draft saved). **Fill with EZOFIS AI** → "EZOFIS AI is reading your document…", then Fields with the repository and the fields filled in |
| 18 | Save | Leave a required field empty → **Upload** | Toast "Please fill: …"; the first empty field gets the focus; nothing is saved |
| 19 | Save | Fill everything → **Upload** | Done: "Saved to EZOFIS", file name, folder, v1, status; the file is in EZOFIS with the field values |
| 20 | Save | Same document again → Save tab | **Save as** shows "New version (v2) of existing file", who saved it last; repository and folder are locked |
| 21 | Save | Change a paragraph → Upload (new version) | EZOFIS shows version 2 of the same file, with the change |
| 22 | Save | Save as → **Separate new document** → Save | A new file; if the name is taken in that folder, " (2)" is added |
| 23 | Save | Find → .docx → Open in new Office file → Save tab | Offered as a new version of that file (the link came with it) |
| 24 | Save | After saving → Start workflow request | The workflow form opens with the saved document attached |
| 25 | Save | Sign in to another organisation, open a document saved in the first one → Save | Not offered as a version (the link belongs to the other organisation) |
| 26 | Ask AI | Open a contract → Ask AI tab | "This document" with the document's name; four suggestions |
| 27 | Ask AI | **What is the notice period?** | "From this document:" with the clause; the chip "Paragraph N · this document" selects that text in Word |
| 28 | Ask AI | Ask something the document does not mention | "I couldn't find that in this document. Try asking in a different way." |
| 29 | Ask AI | **Summarise this document** on a document never saved to EZOFIS | "Save this document to EZOFIS first…"; no AI credits used |
| 30 | Ask AI | Save it (Save tab), back to Ask AI → Summarise this document | The same AI Summary result as Outlook (header with confidence, Document Summary, Key Facts Extracted), with the file as a source |
| 31 | Ask AI | Click in the document, then **+** (Insert into document) under an answer | The answer is inserted after the cursor and selected; toast "Inserted into the document" |
| 32 | Ask AI | Copy and Helpful under an answer | Toasts "Copied" (paste it somewhere) and "Thanks for the feedback" |
| 33 | Ask AI | Find → … → Ask AI about it → click a source | An answer from EZOFIS AI; the source opens Find with that name |
| 34 | Ask AI | Find → "…" → Ask AI about it | Ask AI answers (across every file) "Summarise <file>" |
| 35 | Narrow pane | Drag the panel as narrow as Word allows; open each tab | No sideways scrolling; the title hides (the highlighted tab says it); Save's step 4 stays inside its box; footer buttons fit |
| 36 | Errors | Sign out of EZOFIS in the browser (or wait a day), then use any tab | Signs in again by itself with the Microsoft account; the tab you were on stays |
| 37 | Errors | Save a document over 100 MB (e.g. with large pictures) | A note says it is over 100 MB; Save is disabled |
| 38 | Errors | Open a document from EZOFIS, delete that file in EZOFIS, then Save tab | "…could not be found. It will be saved as a new document." |
| 39 | Errors | Find with a search that matches nothing | "No documents match." |
| 40 | Both add-ins | Sign in to Outlook and Word with different organisations | Each panel shows its own organisation; Word's Save never offers a version of a file from the other organisation |
| 41 | Organisation | Look under the panel title; with an account in several organisations tap the name → choose another → **Switch** | As in Outlook: the name shows under the title; the switcher appears only for several organisations; after switching the panel starts again in that organisation |
| 42 | Save | In an organisation where you have no repository, open the Save tab | The message names the organisation; no green "ready" banner; Save is off; **Choose a folder** says no repositories are available |

## Outlook must still work

Every Word pull request also runs rows 0–2 of [`docs/outlook/TESTING.md`](../outlook/TESTING.md): Word shares
sign-in and the API with Outlook.
