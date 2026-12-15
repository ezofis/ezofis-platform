# EZOFIS for Word: context for a new Claude session

> **Historical plan.** Word was built from this plan; since then both add-ins became one source (`src/app/`, with
> `src/config/word.tsx` and `src/config/outlook.tsx` for what differs). For the current layout see the README.

Paste this whole file as the first message of a new Claude Code session, attach the Word prototype
(`ezofis-word-addin-prototype-v2.html`) and the V6 platform context (`V6-Context-Office-Plugin.md`), and add the
repository `MoHamed-BiLaL-ez/V6-Office-Plugin` to the session. Then say: **"Read the repository's CLAUDE.md and README,
then start Phase 0."**

The same file is in the repository at `docs/word/START-HERE.md`. If the two differ, the repository copy is newer.

---

## 1. Who you are working with and how

- The developer (Bilal) is a **beginner**. Act as a senior developer and mentor: explain what you do and why in
  plain words, one step at a time, and teach good habits along the way (small branches, tests, reading errors).
- They work on **Windows, Command Prompt**, in `D:\Bilal\V6\PlugIns\V6-Office-Plugin`. Give commands for that (`cd /d …`,
  `copy`, `dir`), one command per code block.
- They test on their PC by pulling `main` (or downloading the testing zip) after you merge-ready a pull request.
  Always say exactly what to run and what they should see.
- Check what folder they are in when something "doesn't update": an old copy at
  `D:\Bilal\V6\PlugIns\ezofis-platform\apps\office-addin` exists and does **not** get updates.
- Keep answers short and concrete. When a decision is genuinely theirs, ask; otherwise pick the sensible default and
  say so.

## 2. What you are building

**EZOFIS for Microsoft Word**: a Word task-pane add-in for EZOFIS V6 (multi-tenant SaaS: document management with
typed metadata, workflows, AI). It must match the attached prototype screen for screen, the way the finished
Outlook add-in matches its prototype.

The Outlook add-in in the same repository is **complete and in user testing**. Word is built **in the same project,
reusing its code and following its format exactly**: same stack, same folder shape, same API layer, same test style,
same docs (developer guide + test checklist), same pull-request workflow. Do not break Outlook while building Word:
`npm run check` must stay green and Outlook's manifests and pages must keep working.

### The prototype (attached), in short
Read the attached HTML fully before Phase 1; this list is only an index.

| Prototype screen | What it does | Main API / Office.js |
|---|---|---|
| Ribbon | Custom **EZOFIS** tab: Ask EZOFIS AI, Find a document, Upload, Hide/Show panel | Manifest `CustomTab`, buttons open `index.html?tab=ai\|find\|save` |
| Sign in (first time) | Workspace, Microsoft sign-in or email + password, organisation picker, 2FA | Reuse Outlook's `SignIn` + `src/app/auth` |
| Ask AI (landing) | Scope **This document** / **All my EZOFIS files**, suggestions, answers with sources; answer actions **Insert into document**, Copy, Helpful | `askAssistant`; Word `insertText`/`insertHtml` at the selection |
| Find a document | Search, filter chips, add a filter (contains / options / date); row menu: **Open in EZOFIS**, **Open in new Office file**, Ask AI about it, Start workflow request, Link to existing workflow | Reuse `items.ts`; `GET /repositories/{id}/items/{itemId}/file` + `Word.createDocument(base64).open()` |
| Save – AI reads document | Steps while AI picks the repository and reads the fields | `getFileAsync` → `suggestRepository`, `readFieldsFromFile` |
| Save – check details | Fields (filled by AI marked), required-field banner, folder, **Save as: New version (vN) of existing file / Separate new document**, **After saving: Just save / Start a workflow request / Link to an existing workflow** | `formFields`, `missingRequired`, `uploadToRepository` |
| Save – done | Saved to EZOFIS: version, status, workflow | as Outlook's Done screen |
| Start a workflow request / Link to existing workflow | Same sheets as Outlook | Reuse `WorkflowSheets.tsx` (move to shared) |

## 3. Repositories and access

| Repository | Access | Use |
|---|---|---|
| `MoHamed-BiLaL-ez/V6-Office-Plugin` (personal; renamed from `V6-Outlook-Plugin`) | read + push **branches** | All work happens here. |
| `ezofis/ezofis-platform` | **read only, never push** | The V6 API source (`services/api`), web app (`apps/web`), AI agents (`services/agents`). Use it to confirm endpoints and request shapes. Bilal moves the finished add-ins into it himself as `apps/office-addin`. |

GitHub from a Claude Code session:
- `gh pr create` fails (GraphQL is blocked). Open pull requests with REST:
  `gh api repos/MoHamed-BiLaL-ez/V6-Office-Plugin/pulls -f title='…' -f head='<branch>' -f base=main -F body=@pr.md`
- Push with `git -c push.negotiate=true push -u origin <branch>`.
- Repository settings (rename, branch rules) can't be changed from the session: ask Bilal.

## 4. Hard rules (also in the repository's CLAUDE.md)

- **Never commit to `main`.** Branch (`feat/word-…`, `fix/…`, `chore/…`), pull request, CI green, Bilal reviews and
  merges. Every PR adds a line under "Unreleased" in `CHANGELOG.md` (prefix Word lines with **Word:**).
  When several PRs are open at once, put each changelog line in a different place in the list, or they conflict.
- **No secrets or real data** in commits. `.env.local` is never committed; test data uses `@example.com`.
- **Never call write endpoints on `cloud.ezofis.com`.** Test on `dev.ezofis.com` (a dev build refuses production).
- Every API call carries the bearer token and `X-Tenant-Id` (`src/app/api/client.ts`). Never mix organisations.
- Workflow start forms: the API does not check required fields at start, so only fill forms the add-in fully
  understands (`parseWorkflowForm` blockers); otherwise open in EZOFIS.
- **Shared code is moved, never copied.** If Word needs something in `src/config/outlook.tsx`, move it to `src/app/` and
  update Outlook's imports in the same PR.
- Tests next to the code (`*.test.ts`) for every logic change; a bug fix starts with a failing test.
- `npm run check` (type-check + tests + build) before every push.
- Screens follow the prototype: colours, sizes, class names. Reuse Outlook's CSS classes where the prototypes share them
  (both prototypes use the same `.ph`, `.ptab`, `.ptitle`, `.lbl`, `.inp`, `.btn`, `.chip`, `.banner` … family).
- No model names or AI attribution inside code or docs, apart from the commit/PR attribution lines.

## 5. The project today

Stack: React 19, TypeScript, Vite 6, Office.js (CDN), MSAL `createNestablePublicClientApplication` (Nested App
Authentication), axios, Vitest 5 + jsdom. Node 22.22+. Never run `npm audit fix --force`.

```
index.html                   Outlook entry page (Office.js from Microsoft's CDN) → src/app/main.tsx
manifest/outlook.{dev,nonprod,prod}.xml
public/assets/                 icon-16/32/64/80/128.png (real EZOFIS logo), btn-{ai,find,save}-{16,32,80}.png
src/app/config.ts           apiBaseUrl (default https://dev.ezofis.com/api), webBaseUrl, msalClientId, loggedFrom
src/app/api/                client, auth, repositories, items, save, assistant, workflows (+ tests)
src/app/auth/               microsoft.ts (NAA), session.ts (localStorage)
src/app/office/mailbox.ts   Outlook-only Office.js helpers
src/config/outlook.tsx                   App.tsx, main.tsx, styles.css, screens/, ui/ (icons.tsx incl. Logo, Sheet.tsx, brand/)
src/manifests.test.ts          manifests well-formed, version = package.json, unique Ids, URLs per environment
src/assets.test.ts             every icon a manifest names exists at its size
docs/WORKFLOW.md               the development process
docs/outlook/architecture.html Outlook developer guide (format to copy for Word)
docs/outlook/TESTING.md        Outlook test checklist (format to copy for Word)
.github/workflows/ci.yml       npm run check on push and PR
.github/workflows/release.yml  every push to main → release "testing-latest" with office-addin.zip; tag v* → version
```

Environments: dev manifest → `https://localhost:3100/`; nonprod → `https://dev.ezofis.com/office-addin/`;
prod → `https://cloud.ezofis.com/office-addin/`. Build base is `/office-addin/`; dev serves from `/`.

### Shared code Word can use as it is
- `api/auth.ts`: tenant lookup, password login, Microsoft login (`POST /api/auth/social/login`), 2FA.
- `api/repositories.ts`: `listRepositories`, `getRepository` (fields), `getBrowseStructure`, `getFolderLevel`,
  `folderToValues`, `valuesToFolderPath`.
- `api/items.ts`: `queryItems`, filters/facets, "contains" filters, all-repository search (`planSearch`,
  `mergeNewestFirst`, `runLimited`), `createDownloadLink`, `getItemStatus`, `itemSummary`, `fileKind`.
- `api/save.ts`: `formFields`, `parseOptions`, `missingRequired`, `safeFileName`, `suggestRepository`
  (document-intelligent-agent), `readFieldsFromFile` (uploadForOcr), `mapOcrValues`, `toIsoDate`,
  `uploadToRepository` (`POST /repositories/{id}/items/upload`, multipart `file` + `metadata` JSON), `linkRelated`.
  Email-specific: `valuesFromEmail`, `emailFileName`, `wasSaved`/`rememberSaved` (Outlook key).
- `api/assistant.ts`: `askAssistant` (`POST /repositories/assistant/chatbot`), `parseAssistantAnswer`,
  `summariseDocument` (`POST …/items/{itemId}/ai-summary`).
- `api/workflows.ts`: list/get workflows, `parseWorkflowForm`, `startRequest` (stagedFiles by item id),
  `listMyRequests`, `linkDocumentToRequest`.
- `auth/microsoft.ts`, `auth/session.ts`.

### Outlook-specific things that must become host-aware (Phase 0)
- `config.loggedFrom` is hard-coded `'OUTLOOK'`. The API stores any short text (login history, `varchar(32)`), so
  Word sends `'WORD'`.
- localStorage keys start with `ezofis.outlook.` (`auth/session.ts`, `api/save.ts`, `Home.tsx`, `SaveEmail.tsx`,
  `Find.tsx`). Both add-ins run on the same origin, so in a browser they share localStorage. **Keep Outlook's keys
  exactly as they are** (testers are signed in with them); Word uses `ezofis.word.…`.
- Suggested shape: `src/app/host.ts` with `type Host = 'outlook' | 'word'`, set once by each `main.tsx`
  (`setHost('word')`), and a `storageKey(name)` helper → `ezofis.<host>.<name>`. Tests for both hosts.
- UI shared by both (`ui/icons.tsx` incl. `Logo`, `ui/Sheet.tsx`, `ui/brand/`, `styles.css` tokens and common
  classes, `SignIn.tsx`, `FolderSheet.tsx`, `WorkflowSheets.tsx`) moves to `src/app/ui/` and `src/app/screens/`
  when Word first needs it.

## 6. Word technical notes

**Manifest** (`manifest/word.{dev,nonprod,prod}.xml`): add-in-only XML, `xsi:type="TaskPaneApp"`,
`<Hosts><Host Name="Document"/></Hosts>`, `<Permissions>ReadWriteDocument</Permissions>`, `VersionOverrides 1.0`
with `DesktopFormFactor` → `PrimaryCommandSurface` → **`CustomTab id="ezofis.tab"`** labelled EZOFIS, one group,
buttons ask / find / save (`ShowTaskpane` → `index.html?tab=…`). New GUID per environment (different from the
Outlook Ids). Same `<Version>` as `package.json` + `.0`. Icons: reuse `assets/icon-*.png`; ribbon buttons reuse
`btn-{ai,find,save}-*.png`. "Hide panel" is Word's own close button on the task pane; check the prototype before
adding a command for it. Extend `src/manifests.test.ts` to check all six manifests (per host: three environments,
unique Ids, URLs per environment, buttons and tabs).

**Sign-in:** Nested App Authentication works in Word (Windows, Mac, web) with requirement set `NestedAppAuth 1.1`.
The same Entra app registration and client id as Outlook can be used (the redirect URI `brk-multihub://<host>` is
per origin, not per Office app). Its display name says "Outlook": ask Bilal's TL to rename it to
"EZOFIS for Office" later. Where NAA isn't supported, email + password, as in Outlook.

**Reading the document**
- Text for AI and for field suggestions: `Word.run(async (ctx) => { const b = ctx.document.body; b.load('text'); await ctx.sync() })`.
- The file itself, for saving: `Office.context.document.getFileAsync(Office.FileType.Compressed, { sliceSize: 4194304 })`,
  read every slice with `getSliceAsync`, join the bytes, **always `closeAsync()`** (Word allows only two open file
  handles). Gives the .docx as it is now, including unsaved changes.
- File name: `Office.context.document.url` (may be empty for a new, never-saved document: then use the first
  heading or ask in the form). Keep `.docx`.

**Writing to the document**
- Insert an AI answer: `ctx.document.getSelection().insertText(text, Word.InsertLocation.replace)` (or
  `insertHtml` for formatted answers). WordApi 1.1.
- Open an EZOFIS file in a new Word document: `GET /api/repositories/{id}/items/{itemId}/file?disposition=attachment`
  with the bearer token (`responseType: 'arraybuffer'`; CORS allows any origin), base64 it, then
  `Word.createDocument(base64).open()` (WordApi 1.3). Only for .docx/.doc/.dotx/.rtf; other types open in EZOFIS.

**Remembering which EZOFIS document this is** (needed for "New version of existing file"):
store `{ tenantId, repositoryId, itemId, fileName, folder values }` in the document itself with
`Office.context.document.settings.set('ezofis', …)` + `saveAsync()` when the file is opened from EZOFIS or saved
to it. The next Save offers "New version (vN)". The settings travel with the .docx.

**Versions in EZOFIS:** there is no "upload a new version of item X" endpoint. A new upload with the **same file
name in the same folder** (same folder-field values) becomes the next `FileVersion`. "New version" therefore re-uses
the stored file name and folder values; "Separate new document" needs a different file name (add a suffix and
warn if the name exists). Confirm the version number after upload (`getItemStatus` / query the item).

**Sideloading for testing**
- Word on the web: open a document → Home → **Add-ins** → **More add-ins** → **My add-ins** → **Upload My Add-in** →
  `manifest/word.dev.xml`.
- Word for Windows: `npx office-addin-debugging start manifest/word.dev.xml desktop` (dev dependency
  `office-addin-debugging`) sideloads and opens Word; or a shared-folder catalog (Trust Center).
- If the organisation blocks custom add-ins (as happened with Outlook), the Microsoft 365 admin must allow it
  (Integrated apps / user role "My Custom Apps"). Until then test the pages in a browser at
  `https://localhost:3100/index.html` with Office.js stubbed.

## 7. Gaps known up front (tell Bilal early; don't fake them)

1. **Ask AI → This document** before the document is saved to EZOFIS: the assistant
   (`RepositoryAssistantChatbotRequest`: `message`, `sessionId`, `specificId`, `actionFrom`) searches indexed EZOFIS
   files; it has no field for the open document's text. Check in `services/agents` (chatbot) and
   `services/api/src/Modules/Repository/…/RepositoryPythonAssistantContracts.cs` whether `specificId` can scope it to
   one item. For a document already in EZOFIS (settings hold its item id): `summariseDocument` for "Summarise",
   `specificId` for questions if it works. For unsaved documents it needs a backend change (same open item as
   Outlook's "ask about an unsaved email"): show "Save this document first" like Outlook does.
2. **Check-out / check-in**: no API endpoint exists, so two people can save versions of the same file. Show the
   current version number and who saved it last before "New version"; don't promise locking.
3. Staying signed in past the 1-day V6 token: refresh tokens are mobile-only today (same as Outlook).
4. Upload limit 100 MB per request.
5. **Source chips that point into this document** ("Clause 14.2 · this document"): the prototype highlights the
   clause. The assistant returns no position in the open document, so highlight only when the chip's text can be found
   with Word's `body.search()` (first match, `select()`); otherwise the chip does nothing for this document. Chips
   for other files open Find with that text, as in Outlook.
6. The prototype's script also has handlers `m-link` (insert a link to the file) and `m-text` (insert a quoted
   passage) that no menu item reaches. They are not part of the approved screens: don't build them unless Bilal asks.

## 8. Phases (one or more PRs each; Bilal tests after each)

- **Phase 0 – make room for Word (no Word screens yet):** `host.ts` + host-aware `loggedFrom` and storage keys
  (Outlook keys unchanged, tests prove it); `index.html` + `src/app/main.tsx` + an App that shows the sign-in;
  `vite.config.ts` input `word`; `manifest/word.*.xml` and the extended manifest test; move the shared UI and sign-in
  to `src/app/`; `docs/word/TESTING.md` skeleton. Done when: `npm run check` green, Outlook still works
  (rows 0–2 of `docs/outlook/TESTING.md`), Word sideloads and shows the EZOFIS tab and sign-in.
- **Phase 1 – Sign in and the panel shell:** header with logo, tabs from `?tab=`, account sheet, sign out.
- **Phase 2 – Find:** search, filters, results, row menu (open in EZOFIS, open in new Word document, ask AI,
  start / link workflow).
- **Phase 3 – Save:** read the open document, AI repository + fields, folder, required-field banner, save as new
  version vs separate document, done screen, after-save workflow actions, document settings link.
- **Phase 4 – Ask AI:** all files; this document (within the gap above); insert into document, copy.
- **Phase 5 – Polish and docs:** narrow-pane layout (≤345 px as in Outlook), errors and empty states,
  `docs/word/architecture.html` in the same format as `docs/outlook/architecture.html`, full `docs/word/TESTING.md`,
  README Word section.
- **Sign-off:** Bilal runs both checklists on `dev.ezofis.com`; then bump version, tag `v0.2.0`, and he moves the
  repository into `ezofis-platform` as `apps/office-addin` (README, "Moving back into ezofis-platform").

For every PR: screenshot the changed screens next to the prototype at 360 px (Playwright is pre-installed in the
session; stub `office.js` with `page.route('**/office.js', …)`, and mock API routes by full URL
`https://dev.ezofis.com/api/**`; a pattern like `**/api/**` also catches Vite's `/src/app/api/*` modules in dev).
Fill in the PR template; end with the steps Bilal runs to test it.

## 9. How the Outlook add-in does the same things (read before copying a pattern)

- `src/config/outlook.tsx (OUTLOOK_SAVE) + src/app/screens/SaveScreen.tsx`: phases analysis → fields → saving → done; AI repository suggestion; OCR field
  reading; folder sheet; after-save start/link workflow. Word's Save is the same flow with one file (the document)
  instead of an email + attachments.
- `src/app/screens/Find.tsx`: all-repository search, contains/facet/date sheets, row menu.
- `src/config/outlook.tsx (OUTLOOK_ASK) + src/app/screens/AskScreen.tsx`: scope switch, suggestions, answers with sources.
- `src/app/screens/WorkflowSheets.tsx`: start and link workflow sheets, `suggestWorkflow`.
- `docs/outlook/architecture.html`: every feature's flow with its API calls; copy its structure for Word.
