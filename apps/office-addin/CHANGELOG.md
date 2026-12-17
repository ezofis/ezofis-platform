# Changelog

What changed in each version of the Office add-ins (Word lines start with **Word:**). Newest first. Every pull request adds a line under
**Unreleased**; on release, "Unreleased" becomes the version number and date.

## Unreleased

- **The organisation is shown under the title**, and an account that belongs to more than one organisation (EZOFIS testers) can
  switch with a tap: a list of its organisations (a Sandbox is left out, as EZOFIS's own list does), the same Microsoft
  account, no password. With one organisation (live users) the name is plain text and there is no switcher.
- **No repository in the organisation:** the message names the organisation (and points to the switcher). Archive no longer
  shows the green "ready" banner or an active Upload, and Choose a folder says "No repositories are available…" instead of
  "No repository matches".
- The Entra client-id setting is now `VITE_MSAL_CLIENT_ID_PLUGIN` everywhere (`.env.local`, the Docker build, one GitHub
  repository variable for non-prod and production). **Rename it in your `.env.local`.** The hosted image build now fails
  with a clear message when it is empty.
- Console messages for a hosted (non-prod / production) build no longer tell the administrator to edit `.env.local` or
  restart `npm run dev`; they name the repository variable and the rebuild.
- Docs: the `ezofis-platform` CI patch (add-in job + `CLAUDE.md` row) next to the hosting patch.
- Docs: `docs/HOSTING.md`, how to build and host the add-in for team testing (dev.ezofis.com, or any HTTPS host).
- Ask AI: the "This email / All my EZOFIS files" switch is gone; Ask AI opens on the open email (or document) and shows
  its name. A question sent from Find ("Ask AI about it") still searches every file.
- The "Extracting fields…" loading ring is a true circle (it was squashed into an oval).
- Ask AI: an answer is just the reply, with no icon beside it (the typing dots too).
- Archive success: the box under "Archive Success" that listed the uploaded files is gone. The page shows the folder
  path, the document details as EZOFIS returns them, and the **version history of every uploaded file** (the email and
  each attachment, each named, newest version first, 4 files per page). A file that failed still shows with Retry.
- **AI Summary results as V6 shows them.** EZOFIS's summary is JSON (`document_summary`, `key_facts_extracted`,
  `confidence_score`…); the add-in used to show it as text. It now reads it as V6's page does (`summary.ts`, a port of
  V6's mapper; the request asks `?language=en` with a 180 s wait, as V6) and shows a header (AI Summary, file name,
  Confidence %), **Document Summary** and **Key Facts Extracted**, one result per file, in Outlook and Word. Bold and
  underlined words in the AI's text are shown as real formatting through a safe renderer (everything else is dropped).
  V6's compliance, recommendations and trend-insight cards are switched off in V6 and are not shown. A long result opens
  at its top; Copy and Insert use the summary and facts as plain text.
- Archive form: the Save buttons (top and bottom) read **Upload**; progress reads "Uploading 1 of 3…"; file status and
  failure messages say uploaded / not uploaded.
- Outlook: the link under the Archive success actions reads "Do you want to save this mail to another folder?" (Word:
  "Save Document").
- Archive success: Open, Start workflow, Link to workflow and the "save this mail to another folder" link are pinned to the bottom of the pane, so a long
  page (many attachments or sections) never hides them below the fold (scrollbars are hidden).
- **File names and versions follow the repository's configuration in V6.** The add-in asks for an attachment's own name
  and for an .eml named from the repository's naming field (else "<date> <subject>.eml"), and never renames a file to
  avoid a version: when the folder already has that name, the repository's Version Strategy (Incremental, Timestamp or
  Replace) decides, as for any upload. Note: EZOFIS's `items/upload` stores a file under the repository's naming
  field (plus the file's extension) unless that field is "Filename", so an attachment keeps its own name only then,
  until the server accepts `keepOriginalFileName` on that upload.
- **Choose a folder** lists repositories only: no subfolders and no folder navigation (loading folders made it slow).
  It opens first when Archive starts, and the metadata extraction starts when a repository is chosen.
- **Cancel** and **Discard draft** do the same: leave the Archive flow and clear the draft.
- **After saving:** "Archive Success" with the full saved folder path under it, then Document Details as V6 shows them,
  from `GET …/items/{id}/workspace`: EZOFIS's own sections, labels, order and values, none named or ordered in the
  add-in. The "save to another folder" link reopens the repository picker for the same email.
- Sign-in is **Microsoft only** in every app: Word now signs in silently with the Microsoft account, as Outlook does.
  The email-and-password sign-in screen, its two-factor step, the account sheet and Sign out are removed, and the
  sign-in API has only the Microsoft sign-in.
- **Archive** (was Save email): opens on Choose folder; once a folder is chosen the fields are extracted from the email
  and the ticked attachments as V6's upload does (EZOFIS OCR per file, "Extracting fields…"), then shown for review.
  "Fill with EZOFIS AI" is gone; required fields are still checked. After saving, **Document details**: file name,
  folder path, metadata, Uploaded by, Upload date, Document ID and Version history (`…/items/{id}/versions`), with
  Open / Start workflow / Link to workflow and "Do you want to save this document to another folder?" (Choose folder
  again for the same email). Word's Save gets the same flow.
- Ask AI, This email: the first question about each email checks it is archived (from this computer); if not, "This
  email hasn't been saved to EZOFIS yet." with **Save Document** instead of an answer.
- Find's filters wrap onto new lines (More filters and Reset too) instead of scrolling sideways. No visible scrollbars
  anywhere; long lists (attachments, repository and value menus, version history) show a page at a time.
- Sign-in with several EZOFIS organisations: the add-in tries them in turn (the one used last on this computer first)
  and signs in to the first that accepts the Microsoft account; an organisation where the account signs in with a
  password (or has no user) is skipped. A connection or server problem still stops at once. If none accepts Microsoft,
  one message says so (or the shared reason, e.g. a locked account).
- Clear messages everywhere: EZOFIS server replies are reworded when they don't say what to do (e.g. "You should login
  with password." → your account is set to password sign-in, ask your administrator to switch it to Microsoft), and
  technical text (exceptions, SQL) is never shown; each HTTP status has a plain sentence. Sign-in, Save, Find, Ask AI,
  workflow, Outlook and Word messages reviewed. New console logging (`src/app/log.ts`): every step and problem as
  `[EZOFIS] <area>: …`, never tokens, passwords or document content; see "Reading the console" in TESTING.md.
- **One source for every Office app.** The add-in lives once in `src/app/` (was `src/shared/`); Outlook and Word are
  each one configuration file, `src/config/outlook.tsx` and `src/config/word.tsx` (labels, tour, first tab, sign-in,
  what is open and what Save saves). One page, `index.html`, replaces `outlook.html` and `word.html`: it asks Office
  which app opened it and loads only that app's configuration. All six manifests point at `index.html`: remove and
  add both add-ins again. The two app stylesheets are merged into `base.css`.
- One Save screen for Outlook and Word (`src/shared/screens/SaveScreen.tsx`); each app gives a source (what can be
  saved, what the item already says, what EZOFIS AI reads, what happens after saving). **AI credits:** opening Save no
  longer runs EZOFIS AI. The form starts from what the email or document says and the last repository used;
  **Fill with EZOFIS AI** picks the folder and reads the fields from a *ticked* file, and its result is kept with the
  draft so the same item is never read twice. Word now has drafts, the What to save list, Retry and Save again too;
  the step bar and the Ask AI tile are gone from Word as they were from Outlook. Draft storage moved to
  `src/shared/screens/saveDrafts.ts`.
- One Ask AI screen for Outlook and Word (`src/shared/screens/AskScreen.tsx`); each app only says what is open, how a
  question about it is answered and where an answer is inserted. No change in behaviour.
- One panel for Outlook and Word (`src/shared/screens/Shell.tsx`): the same header (Home button, title, tabs), tabs,
  workflow sheets, first-use tour and toasts; each app only sets its labels, first tab and screens. Word now matches
  Outlook: no launcher (opens on Ask AI), Home button, tour on first use only, Find without the workflow items. Word
  keeps its sign-in screen and avatar until silent sign-in is set up for it. The launcher is removed.
- Find: the filter bar starts with Repository and Document date only; every other field is under More filters and
  gets its own pill (with ×) once set.
- Outlook navigation: no home page or welcome screen. EZOFIS opens on Save email when an email is selected, otherwise
  on Ask AI; the header's Home button (where the EZOFIS label was) opens Ask AI. Selecting another email opens Save
  email for it; repeated Outlook events for the same email are ignored, so the form isn't reset and the tab doesn't
  switch. The manifests allow the pinned pane with no email selected (SupportsNoItemContext); Ask AI's "This email"
  then says "Select an email to use this action", and All my EZOFIS files still works.
- Save email drafts: partial values are autosaved ("Draft saved") per Outlook account, organisation and email, and come
  back after switching tabs, emails or windows or reopening EZOFIS. Save still checks required fields; the draft is
  cleared after a successful save or with Discard draft. Drafts older than 30 days are removed.
- Onboarding: the pin tip card and the "Take the tour" link are gone; the tour shows once, on first use.
- The pane shows "Opening EZOFIS…" with a spinner from the first moment, instead of blank white while it loads.
- Save done screen (Outlook and Word): Open, Start workflow and Link to workflow are one card, side by side; hovering one
  fills its icon violet.
- Outlook: the pin steps (tip card and tour) now say ribbon → More apps → right-click EZOFIS → Pin; Outlook no
  longer has Message surface / Toolbar under Settings → Customize actions.
- Outlook: Approvals removed everywhere (not required): no Approvals tab, launcher card, badge or tour step; the
  approvals screen and API code are deleted. Requests are approved in the EZOFIS web app.
- Fix: the pane could not start on Windows ("findFilters.ts does not provide an export named FilterBar"). Windows ignores
  letter case, so `./FindFilters` loaded `findFilters.ts`; that file is now `filterState.ts`, and a test stops two
  files from ever differing only in case again.
- Every screen (Find, Approvals, Save, workflow sheets, sign-in, Ask AI) shows a spinner with what it is loading,
  "Still working…" if it takes long, and on a failure the problem with **Try again** instead of an empty screen.
- Startup: if the pane can't start (Office.js blocked, Office never ready, a setup error in `.env.local`, or a crash
  in a screen), Outlook and Word now show a message with the cause and a Reload button instead of a blank pane.
- Outlook: a "Pin EZOFIS for one-click access" tip card at the top of the launcher until dismissed, and the tour's last
  step with the same exact steps (Settings → Mail → Customize actions → Message surface / Toolbar; classic Outlook's
  EZOFIS tab; the panel's pin). Outlook leaves pinning to each user, so the add-in can't pin itself (items 9 and 11).
- The saved email's file name comes from the repository's Filename field (or "File name" / "Document name") when it
  has one (change request C10). The field starts as "<date> <subject>", so the name is visible and can be changed;
  attachments keep their own names.
- Save email with many attachments (change request C8): the list scrolls inside the form after five rows, long names
  end in "…" with the full name as a tooltip, and Select all / Clear appear above more than three items. While saving,
  each file shows its own progress; a file that fails is named at the top of the Done screen with a Retry that saves
  just that file (and links it to the email). Inline pictures stay out of the list, as before.
- Find's filters work like the V6 web app's (change request B6): one row of pills that scrolls sideways (Repository,
  Document date, the first three fields, More filters), each opening a dropdown inside the pane. List fields: search,
  several values with counts, Clear / Apply. Date fields: V6's presets and a custom range. Number fields: Min / Max.
  Reset clears them. Replaces the bottom-sheet filters and the "contains" filter; Word's Find gets the same bar.
- Outlook, change request A5: no sign-in screen, account sheet, avatar or sign-out. The add-in signs in silently with
  the Outlook account (Nested App Authentication → EZOFIS Microsoft login) and picks the organisation itself (the one
  used last on this computer, else the first). If that fails, one message with Retry; Retry may open Microsoft's own
  consent window. An expired session signs in again silently. "Take the tour" moved to the launcher. Word unchanged.
- Outlook, change request round 1 (A1–A4): no logo in the panel header (Outlook's own bar shows it; the title now leads
  back to the start), no step bar on the Save screens, the Done screen's tiles are Open · Start workflow · Link to
  workflow in one row, and Find's "…" menu keeps Open in EZOFIS, Attach to new email and Ask AI about it (workflows
  start from Save). Word is unchanged. Fix: an empty dropdown's "Select…" no longer picks up the header's style.
- Saved emails are named "<date> <subject>.eml" without the "[8a5f5b]" tag. To keep two files from becoming versions
  of each other, the add-in checks the folder first and adds " (2)" only when the name is taken, for emails and
  attachments (Word's Save already did this; the helper is now shared). The Done screen shows full file names.
- **One EZOFIS button and a launcher** (both add-ins). Outlook on the web and new Outlook showed our three buttons as a
  plain dropdown under Apps; now Apps → EZOFIS (and the EZOFIS ribbon tab) is a single button with the EZOFIS logo. It
  opens the panel on a launcher in the prototype's style: a greeting, the open email or document with whether it is in
  EZOFIS, and a card per feature (saving is suggested when it isn't). After the first time the panel reopens on the
  last feature used; the logo in the header returns to the launcher. Re-add the manifests.
- Fix: dropdown fields (e.g. Document type) showed no options when the repository stores them as JSON inside a JSON
  string or as `{ values: [...] }`. Options are now read exactly as the V6 web app reads them, and a dropdown field
  with no options set up is a text box, as in V6.
- **Outlook UI guide** (`EZOFIS-Outlook-Addin-UI-Guide.md`), checked screen by screen against the prototype at 320, 360
  and 450 px:
  - Save: one **Folder** field (repository › folder) and a "Choose a folder" sheet listing every folder with its path,
    searchable (also in Word's Save). One "Please fill: …" toast for every problem. Each email keeps its form while
    other emails are selected; an email saved before opens on Done ("Save this email again" to save it once more).
  - Ask AI: "This email" offers Summarise this email · What is the amount? · When is it due? · Summarise the
    attachments; questions are answered from the email's own lines, saved or not (`passages.ts` moved to shared).
  - Find: 44 px search box, 250 ms search delay, result line Type · Supplier · PO · date, filter choices by name,
    Escape closes the "…" menu.
  - Workflow sheets: "Filled by EZOFIS AI" wording and marker; Link starts with no workflow chosen; focus rules.
  - Sheets focus their first field; every icon-only button has a tooltip; curly apostrophes as in the copy deck.
- **Word:** Phase 5, polish and docs. Narrow panes (≤ 345 px): the narrow-pane rules are shared, so Word gets them
  too, and Save's step bar now fits at 320 px in both add-ins. New developer guide `docs/word/architecture.html`, full
  Word test checklist (rows 35–40), README Word section; the Outlook guide's code map shows the shared screens.
- **Word:** Phase 4, Ask AI. **This document**: "Summarise" uses the EZOFIS summary of the saved copy (save first
  otherwise); other questions show the paragraphs of the open document that answer them (no AI credits, and the
  source chip selects the text in Word); "related" asks EZOFIS AI. **All my EZOFIS files** asks EZOFIS AI. Insert into
  document, Copy, Helpful. The Ask AI parts moved to `src/shared/screens/AskParts.tsx`; Outlook's Ask AI uses them.
- **Word:** Phase 3, Save. Reads the open document (unsaved changes included), EZOFIS AI picks the repository and
  fills the fields, then saves it as a .docx. A document that came from EZOFIS is saved as a **new version** of that
  file by default (same name and folder, its stored values first) or as a separate new document (a free name is
  picked). The document remembers where it was saved. Done screen with version and status; after-save workflow. The
  Save form parts and the folder sheet moved to `src/shared/screens/` and Outlook's Save email uses them.
- **Word:** Phase 2, Find. Search all repositories or one, filters, row menu: Open in EZOFIS, **Open in new Office file**
  (Word documents open in a new Word window and remember which EZOFIS document they are), Ask AI about it, start or
  link a workflow. Find and the workflow sheets moved to `src/shared/screens/`; Outlook passes its "Attach to new email".
- **Word:** Phase 1, the panel. Header with the EZOFIS mark, tab title and the prototype's three tabs (Ask AI, Find a
  document, Save this document); the ribbon buttons open their tab; avatar → account sheet → sign out. The header,
  account sheet and toast are shared with Outlook (`src/shared/screens/Panel.tsx`).
- **Word:** Phase 0. Word manifests (dev, non-prod, prod) with an **EZOFIS** ribbon tab (Ask EZOFIS AI, Find a
  document, Save to EZOFIS), `word.html` with the shared sign-in, and a Word test checklist. Outlook and Word keep
  separate sessions and settings (Outlook's stored keys are unchanged) and sign in as `OUTLOOK` / `WORD` in the login
  history. Sign-in, icons, sheets and base styles moved to `src/shared/`; the manifest tests cover all six manifests.
- Fix: the ribbon-button manifest test failed with older jsdom versions (prefixed `<bt:Url>` elements); it now
  matches elements by local name.
- Workflow guide: troubleshooting for stale `node_modules` after an update.
- Development workflow: testing package published after every update, version releases from tags, pull request and
  test-failure templates, workflow guide (`docs/WORKFLOW.md`), `npm run check`.
- Developer guide `docs/architecture.html`: architecture, every feature's flow with its API calls and source files,
  how files are stored and displayed, local storage, errors, debugging.
- Release sign-off section in `TESTING.md`; a test keeps the add-in and manifest versions in step.
- One repository for both add-ins (`V6-Office-Plugin`): Outlook's page is now `outlook.html` (manifests updated, re-add
  `manifest/outlook.dev.xml` in Outlook), its docs are in `docs/outlook/`, and `docs/word/START-HERE.md` holds the
  context for building the Word add-in. Issue and PR templates cover both add-ins.
- First-run tour in both add-ins: after the first sign-in on a computer, a few steps explain each tab (highlighting it)
  and, last, where EZOFIS lives in Outlook (Apps, pinning, the classic ribbon tab) or Word. Skip at any time; the
  Account sheet has "Show the tour again".
- Real EZOFIS logo from the V6 brand kit (same files as the web app): the full logo on sign-in, the chevron mark in
  the panel header, and the Outlook icons (16–128 px). A test checks every icon the manifests name exists at its size.
- Outlook ribbon as in the prototype: the three buttons on their own **EZOFIS** tab in classic Outlook (Outlook on the
  web and new Outlook keep them under Apps), and cleaner button icons (prototype size and stroke). Re-add the manifest.
- Dropdowns and dates drawn like the V6 web app (`InputSelect`, `InputDate`) instead of the browser's: a list with a
  search box and radio rows (repository fields also take a typed value, as in V6), and a calendar with month and year
  pickers, Clear and Today; dates can be typed as DD-MM-YYYY. In the Save form, workflow forms, the workflow pickers
  and Find's date filter, in Outlook and Word.

## 0.1.0 – first complete build (not yet signed off)

- Sign-in: Microsoft work account (Nested App Authentication) or email and password, organisation picker, 2FA.
- Ribbon: Ask EZOFIS AI, Find a document, Save email to EZOFIS.
- Ask AI: all files through the EZOFIS assistant; this email (once saved): summary of the email and its attachments.
- Find: all repositories or one, field filters, "contains" filters, date filter; open in EZOFIS, attach to a new
  email, ask AI, start or link a workflow.
- Save email: AI picks the repository and reads the fields, folder picker, email (.eml) and attachments saved and
  linked, "Saved in EZOFIS" bar on the email; start or link a workflow after saving.
- Approvals: requests waiting for you, Approve / Reject with a comment when the step allows it, otherwise Open in
  EZOFIS.
- Manifests for local, non-prod (dev.ezofis.com) and production (cloud.ezofis.com).
