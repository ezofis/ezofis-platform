# EZOFIS for Microsoft 365 — Product Story

Dec 1, 2026 · Arasu

## Overview

EZOFIS for Microsoft 365 brings EZOFIS documents, workflows, e-sign and AI agents into Word, Excel, PowerPoint, Outlook, Teams and Microsoft 365 Copilot through one add-in. Users store, find, approve and sign without leaving the Office app they are working in.

**The pitch:** *Hand any email or document to EZOFIS from Outlook, Word or Copilot, and an AI agent files it, routes it, gets it approved and signed.* Few competitors offer DMS, workflow, e-sign and AI agents in one product, so features that combine all four (A, B and C below) are where EZOFIS can claim to be first. Competitor research is still needed before using "first in the world" in marketing.

**Users**

| User            | Who they are                    | What they need                                                                |
|-----------------|---------------------------------|-------------------------------------------------------------------------------|
| Client IT admin | Runs the client's Microsoft 365 | Install once for everyone, control who gets it, see an AI audit trail         |
| Tenant user     | Daily EZOFIS user in Office     | Find, save, edit, share and route documents and emails without switching apps |
| External user   | Vendor, customer or partner     | Open a shared document or sign it safely, with no EZOFIS account              |

**Office apps covered:** Word, Excel, PowerPoint and Outlook (one add-in, one install), plus Teams (Feature H) and Microsoft 365 Copilot (Feature A).

This is the starting point for the old version's features: install from Office 365, sign in, search and retrieve, comment, share internally and externally, check in and check out, and start workflows from documents and Outlook emails.

## What EZOFIS V6 already has

Most of the add-in can reuse existing V6 APIs. The largest new back-end piece is check-in/check-out with version history. This was checked against the code on 1 Dec 2026.

| Capability                             | In V6 today                                                                       | Where in the code                                                  | Used by            |
|----------------------------------------|-----------------------------------------------------------------------------------|--------------------------------------------------------------------|--------------------|
| Microsoft sign-in                      | Yes, the web app uses Microsoft login (MSAL)                                      | apps/web/src/main.tsx                                              | Story 2            |
| Document search                        | Yes                                                                               | RepositoriesController, agents global_search                       | Stories 3, 12      |
| Comments                               | Yes, on documents and requests                                                    | RepositoriesController, WorkflowsController                        | Story 4            |
| Internal and external sharing          | Yes: share links, guest access, password setup                                    | RepositoryItemShareService                                         | Stories 5, 14      |
| Check-in / check-out                   | **Partial:** permission switches only; no lock or version-on-check-in logic found | RepositorySecurityContracts.cs                                     | Story 6, Feature F |
| Start a workflow with attachments      | Yes                                                                               | WorkflowsController                                                | Stories 7, 8       |
| Email to PDF                           | Yes, EML→PDF                                                                      | services/ocr                                                       | Story 8            |
| E-sign                                 | Yes                                                                               | SignRequestsController                                             | Feature C          |
| AI summary, extraction, classification | Yes                                                                               | agents summary_skills, document_intelligent, classification_skills | Stories 10–13      |
| Ask questions about documents          | Yes                                                                               | RepositoryAssistantController                                      | Story 12           |
| Sensitive-data (PII) detection         | Yes                                                                               | agents pii_redact                                                  | Story 14           |
| AI agents that do multi-step work      | Yes, Agent Builder                                                                | agents agent_builder                                               | Feature B          |
| MCP server for outside AI tools        | Yes                                                                               | services/mcp                                                       | Feature A          |
| Office add-in                          | **No, new**                                                                       | —                                                                  | All                |

## Core stories (1–9)

These nine stories bring the old version's features to V6 and add Save to EZOFIS. Stories 1–3 and 6–9 are Must; 4 and 5 are Should.

### Story 1: Install from Microsoft 365

*As a client IT admin, I want to install the EZOFIS add-in for my organisation from Microsoft 365, so that every user sees it in Word, Excel, PowerPoint and Outlook without setting it up themselves.*

- One install covers Word, Excel, PowerPoint and Outlook.

- The add-in is offered in Microsoft AppSource and through the Microsoft 365 admin center's central deployment.

- Admins can deploy it to everyone or to chosen groups.

- A single user can add it themselves, if the admin allows it.

- It works in Office on Windows, Mac and the web.

### Story 2: Sign in

*As a tenant user, I want to sign in to EZOFIS from inside Office, so that I work with my own tenant's documents.*

- "Sign in with Microsoft" uses my Office account (single sign-on). Email and password also work.

- If I belong to more than one tenant, I pick one and can switch later.

- I stay signed in until I sign out or my session expires.

- I only see what my EZOFIS permissions allow.

### Story 3: Search and open documents

*As a tenant user, I want to search EZOFIS and open a document in Office, so that I don't have to switch to the browser.*

- Search by name, content and metadata (index fields), with filters for folder, date and type.

- Results show name, folder, last modified, and whether the file is checked out (and by whom).

- Word opens .docx, Excel opens .xlsx and PowerPoint opens .pptx. Other file types open in the EZOFIS preview.

- Recent documents and favourites are one click away.

### Story 4: Comment

*As a tenant user, I want to read and add comments on a document from the Office side panel.*

- I see the comment thread with names and times, add a comment, and `@mention` a user.

- Comments are the same ones the EZOFIS web app shows.

### Story 5: Share with internal and external users

*As a tenant user, I want to share a document with colleagues or outside people from Office.*

- Internal sharing: pick users or groups and set view or edit access.

- External sharing: enter an email address, with an optional expiry date and password. The recipient opens it through the existing guest share page.

- I can see and remove existing shares.

- Before an external share, the sensitive-data check runs (Story 14).

### Story 6: Check out and check in

*As a tenant user, I want to check out a document, edit it in Office, and check it back in, so that nobody overwrites my changes.*

- Check out locks the file. Others see "Checked out by \<name\>" and can only read it.

- Check in saves a new version with a note, then unlocks the file. AI can write the note (Feature F).

- "Undo check-out" throws away my changes. An admin can force an unlock.

- The version history is visible, and old versions can be opened or restored.

- Both actions follow the existing checkOut and checkIn folder permissions.

### Story 7: Start a workflow from a document

*As a tenant user, I want to start a workflow with the open document attached, so that it goes for review or approval straight away.*

- Pick a workflow I'm allowed to start. Its form opens in the side panel with the document attached.

- AI fills the form from the document (Story 11).

- After I submit, I see the request number and a link to it in EZOFIS.

### Story 8: Outlook add-in

*As a tenant user, I want to work with EZOFIS from Outlook, so that emails and attachments reach the right place without downloading and uploading.*

- Save the email (as PDF or EML) and its attachments to an EZOFIS folder, with metadata.

- Start a workflow from the email: the email and attachments are attached, and the subject and sender fill form fields.

- When writing an email, insert an EZOFIS document as an attachment or a share link.

- Search, comment and share work the same as in Word, Excel and PowerPoint.

### Story 9: Save to EZOFIS

*As a tenant user, I want to save the document I'm working on to EZOFIS from Word, Excel or PowerPoint, so that it's stored, indexed and controlled.*

- Pick a folder, enter the file name, and fill in the folder's metadata (index fields). Required fields must be filled before saving.

- Works for new, unsaved documents and for files from my computer or OneDrive.

- If a file with the same name exists, I choose **save as a new version** or **save as a new file**.

- After saving, the side panel shows a link to the file. The document stays linked, so I can check it in later.

- Optional: save as PDF instead of the original format.

## AI stories (10–14)

All five reuse AI services EZOFIS already runs; the add-in adds the screens. Every AI feature shows the EZOFIS AI icon, and the user stays in control: AI suggests, the user confirms. Every suggestion is logged (Feature I).

### Story 10: AI suggests the folder and metadata on save

*As a tenant user, I want AI to suggest where to save a document and fill its metadata, so that filing takes seconds and stays consistent.*

- When I save a document or email, AI suggests the folder and fills the metadata from the content, such as invoice number, vendor and date.

- Suggested values are highlighted. I accept or change each one before saving.

- If AI is unsure, the field is left empty rather than guessed.

### Story 11: AI fills the workflow form

*As a tenant user, I want AI to fill the workflow form from the document or email, so that I don't retype what's already there.*

- When I start a workflow from a document or email, AI fills the form fields from its content. The sender, subject and body are used too.

- Each filled field shows where the value came from.

- I check the form and submit it myself; nothing is submitted automatically.

### Story 12: AI summary and "Ask about this document"

*As a tenant user, I want a quick summary and answers about a document or email thread, so that I understand it without reading it all.*

- "Summarize" shows a short summary of the open document or email thread.

- I can ask questions such as "What's the payment term?" and the answer cites the part of the document it came from.

- I can ask across EZOFIS, for example "Find the latest contract with Acme". Results follow my permissions.

### Story 13: AI sorts incoming emails in Outlook

*As a tenant user, I want EZOFIS to suggest what to do with an email, so that routine emails are handled in one click.*

- For an open email, AI suggests an action such as "Save to AP Invoices" or "Start the Invoice Approval workflow", based on its content and attachments.

- One click accepts the suggestion. I can always choose something else.

### Story 14: Sensitive-data check before sharing outside

*As a tenant user, I want a warning before I share sensitive data externally, so that I don't leak it by mistake.*

- Before an external share, AI checks the document for personal or sensitive data, such as ID numbers or bank details.

- If it finds some, I see a warning listing the fields. I can cancel, share anyway (this is logged), or share a redacted copy.

- Admins can make the check required for some folders.

## Next-generation features (A–I)

These nine features are where EZOFIS can lead. A, B and C together make the headline: one action in Office hands work to an AI agent that files, routes, gets approval and gets signatures. Uniqueness ratings are our estimate and need competitor research.

### Feature A: EZOFIS inside Microsoft 365 Copilot

*As a tenant user, I want to ask Copilot to work with EZOFIS, so that I can find documents and start or approve work from the same chat I already use.*

- In Copilot, `@EZOFIS` can search documents, answer questions, start a workflow, send a document for signature, and list or approve my pending requests.

- Examples: `@EZOFIS start invoice approval for this email`, `@EZOFIS which contracts with Acme expire this quarter?`

- Copilot always asks me to confirm before anything is created, approved or sent.

- Every result follows my EZOFIS permissions and tenant.

- Built on the existing EZOFIS MCP server (services/mcp), connected through Copilot Studio.

### Feature B: "Delegate to EZOFIS" — an AI agent finishes the job

*As a tenant user, I want to hand an email or document to an EZOFIS agent, so that it carries the work through to the end while I do other things.*

- A "Delegate" button in Outlook and Word sends the item to an EZOFIS agent with an optional instruction, such as "get this quote approved".

- The agent files it, starts the right workflow, reminds the approvers, and drafts the reply once the work is done.

- The side panel shows each step the agent took and what it is waiting for.

- I approve the agent's plan before it starts, and I approve any email before it is sent to an outside person.

- I can stop or take over at any step.

- Admins choose which agents can be used for delegation (built with Agent Builder).

### Feature C: Approve and sign inside the email

*As an approver, I want to approve, reject or sign straight from the email, so that requests don't wait for me to open EZOFIS.*

- The approval email shows the key form data and Approve, Reject and Sign buttons inside Outlook.

- AI adds a one-line risk note when something looks unusual, for example "Amount is 18% above the PO; vendor is new."

- Signing uses EZOFIS e-sign and records the same audit trail as the web app.

- If the request already changed (approved by someone else, withdrawn), the card says so and the buttons are disabled.

### Feature D: Live policy check while writing in Word

*As a tenant user writing a contract or policy, I want EZOFIS to compare my text with our approved templates, so that I catch non-standard terms before sending.*

- While I write, the side panel lists clauses that differ from the company's approved clauses stored in EZOFIS, for example "Payment term 90 days; your standard is 45."

- Each finding offers the approved wording, which I can insert with one click.

- Admins choose which folders hold the approved clauses and templates.

- The check runs on demand or as I type, as I choose.

### Feature E: Related items for every email

*As a tenant user, I want to see everything EZOFIS knows about the sender when I open an email, so that I have the context without searching.*

- The side panel shows the sender's open requests, recent documents, waiting approvals and unpaid invoices.

- It only shows items I have permission to see.

- Each item opens in one click.

### Feature F: AI writes the check-in note

*As a tenant user, I want AI to describe my changes when I check in, so that version history is useful without extra effort.*

- At check-in, AI proposes a note, such as "Changed delivery date; removed clause 7.2". I can edit it.

- Reviewers can see what changed in meaning between two versions, not just a line-by-line diff.

### Feature G: Live EZOFIS data in Excel

*As a finance or operations user, I want live EZOFIS data in Excel, so that my spreadsheets stay current without exports.*

- Formulas such as =EZOFIS.REPORT("Open invoices") pull report or form data into Excel.

- Refresh updates the data; results follow my permissions.

### Feature H: Turn a Teams meeting into tasks

*As a meeting organiser, I want EZOFIS to turn meeting decisions into tracked work, so that action items aren't lost.*

- After a Teams meeting, EZOFIS proposes workflow requests or tasks from the decisions and action items, with owners.

- The organiser reviews and confirms before anything is created.

- The minutes are filed to the chosen EZOFIS folder.

### Feature I: AI audit trail (EU AI Act ready)

*As a client IT admin, I want a record of every AI action, so that we can show auditors how AI was used.*

- Every AI suggestion and agent step is logged: who, when, what was suggested, which document it used, and whether the user accepted, changed or rejected it.

- Admins can filter and export the log.

- Applies to Stories 10–14 and Features A–H.

## Competitor check (A–I)

None of A–I is clearly first in the world on its own. The defensible claim is the combination: **one click in Outlook hands an email to an agent that files it, routes it for approval and gets it signed, all in one product** (B + C). Box and M-Files already have Copilot agents and agentic workflows, so A alone is not a differentiator.

| Feature                       | Already offered by                                                                                                                                    | Verdict    | Where EZOFIS can still lead                                                                                                                                    |
|-------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------|------------|----------------------------------------------------------------------------------------------------------------------------------------------------------------|
| A. EZOFIS in Copilot          | Box AI Agent in Microsoft 365 Copilot and Box MCP server; M-Files Connector for Copilot. Copilot Studio supports any MCP server.                      | Not new    | Competitors mainly search and answer. EZOFIS can lead on **actions**: start, approve and sign from Copilot.                                                    |
| B. Delegate to an agent       | Box Agent (Apr 2026) and Box Architect (Nov 2026); M-Files Custom Agents (beta, Jun 2026). Inbox agents (Lindy, Carly) act on forwarded email.        | Partly new | Found no DMS that takes an email from Outlook in one click and carries it through approval and signing. Strongest candidate.                                   |
| C. Approve and sign in email  | Power Automate actionable approvals in Outlook; a Microsoft sample shows AI risk flags on the approval. Signing is a separate DocuSign or Adobe step. | Partly new | Approve, AI risk note and e-sign in **one card from one vendor** was not found. External approvers are a gap: Power Automate cards don't work for guest users. |
| D. Policy check in Word       | Microsoft Word legal agent and Copilot playbook review; Spellbook, Harvey, LegalOn, Lexion (DocuSign).                                                | Not new    | Crowded legal market. Only lead: non-legal teams checking against clauses kept in EZOFIS. Suggest lower priority.                                              |
| E. Related items for an email | CRM sidebars (Pipedrive, Creatio, ServiceNow, Acumatica); M-Files advanced Outlook add-in detects customers from email headers.                       | Not new    | Table stakes, not unique. Worth building for workflow context (pending approvals, unpaid invoices).                                                            |
| F. AI check-in note           | Copilot in SharePoint explains what changed across versions and compares files (Oct 2026).                                                            | Partly new | Found no AI-written note **at check-in**. Small, quick differentiator.                                                                                         |
| G. Live data in Excel         | Generic connectors (CData) do live Excel data for many systems.                                                                                       | Likely new | Found no DMS or workflow vendor with Excel formulas like =EZOFIS.REPORT(). Likely new in this category, but a niche claim.                                     |
| H. Teams meeting to tasks     | Copilot Facilitator pulls action items into Planner; Planner Agent builds plans from meetings.                                                        | Not new    | Microsoft covers it. Only lead: turning decisions into **EZOFIS workflow requests**. Suggest lower priority.                                                   |
| I. AI audit trail             | EU AI Act Article 26 requires deployers of high-risk AI to keep logs at least 6 months. No Box or M-Files AI-log details found.                       | Partly new | A selling point for EU clients rather than a first. Dates for high-risk obligations are in flux (2 Aug 2026 vs 2 Dec 2027).                                    |

**Suggested changes to the plan:** keep B and C as the headline; position A as "act from Copilot", not "search from Copilot"; move D and H to "Could" or drop them.

Method: web searches on 1 Dec 2026. Most findings come from vendor pages and third-party summaries, not hands-on testing; confirm before using any claim in marketing.

**Sources**

- [Introducing the Box AI Agent for Microsoft 365 Copilot](https://blog.box.com/introducing-box-ai-agent-microsoft-365-copilot-0) · [Box MCP Server (Preview), Microsoft Learn](https://learn.microsoft.com/en-us/connectors/boxmcpserver)

- [M-Files Connector for Copilot](https://catalog.m-files.com/?p=68235) · [M-Files AI agents press release](https://www.m-files.com/press-releases/m-files-ai-agents/)

- [Introducing the New Box Agent (Apr 2026)](https://support.box.com/hc/en-us/articles/50484310851347-Introducing-the-New-Box-Agent-Apr-2026) · [Box agentic workflow automation announcement](https://www.boxinvestorrelations.com/news-and-media/news/press-release-details/2026/Box-Unveils-the-Next-Generation-of-Enterprise-AI-with-New-Agentic-Workflow-Automation-and-Advanced-Threat-Detection/default.aspx)

- [Inbox AI agents](https://www.ability.ai/blog/inbox-ai-agents-executive-adoption)

- [Microsoft 365 Copilot release notes (federated connectors)](https://learn.microsoft.com/en-us/microsoft-365/copilot/release-notes)

- [Human in the loop connector (Power Automate approvals)](https://learn.microsoft.com/en-us/connectors/advancedapprovals/) · [AI-assisted support email workflow with Power Automate](https://techcommunity.microsoft.com/blog/azuredevcommunityblog/build-an-ai-assisted-support-email-workflow-with-power-automate-and-microsoft-fo/4554297)

- [Legal AI Word add-ins compared (2026)](https://www.vaquill.ai/blog/legal-ai-word-add-ins-compared) · [Copilot for Legal in Word](https://www.terapep.com/blog/microsoft-copilot-for-legal-word-playbook-review-vs-other-legal-ai-2026/)

- [M-Files Outlook integration](https://m-files.com/integrations/outlook) · [Creatio Outlook add-in](https://academy.creatio.com/guides/creatio-apps/creatio-basics/communications/creatio-ai-outlook-teams/use-crm-automation-in-outlook-add-in)

- [What's new in Copilot in SharePoint, Oct 2026](https://techcommunity.microsoft.com/blog/spblog/what%E2%80%99s-new-in-copilot-in-sharepoint-october-2026/4535423) · [Compare your files with AI](https://support.microsoft.com/en-us/SharePoint/copilot-in-sharepoint/compare-your-files-with-ai)

- [CData: live data in Excel](https://cdata.com/excel)

- [AI-powered work management in Planner](https://techcommunity.microsoft.com/t5/planner-blog/the-next-chapter-for-ai-powered-work-management-in-microsoft/ba-p/4469796) · [Use Copilot in Teams meetings](https://support.microsoft.com/en-us/office/use-copilot-in-microsoft-teams-meetings-0bf9dd3c-96f7-44e2-8bb8-790bedf066b1)

- [EU AI Act Article 26](https://artificialintelligenceact.eu/article/26/) · [What the EU AI Act requires for AI agent logging](https://www.helpnetsecurity.com/2026/04/16/eu-ai-act-logging-requirements/)

## Roadmap

Phase 1 rebuilds the old add-in on V6, Phase 2 adds AI and the A + B + C headline, and Phase 3 expands into Word policy checks and Teams. No dates are set yet.

![Roadmap: 3 phases, 23 stories and features](media/roadmap.png)

roadmap · 3 phases, 23 stories and features

Each phase builds on the one before: the AI features and agents need Phase 1's sign-in, search and save.

| \#  | Story or feature                 | Phase   | Priority | Size |
|-----|----------------------------------|---------|----------|------|
| 1   | Install from Microsoft 365       | Phase 1 | Must     | M    |
| 2   | Sign in                          | Phase 1 | Must     | M    |
| 3   | Search and open                  | Phase 1 | Must     | M    |
| 4   | Comments                         | Phase 1 | Should   | S    |
| 5   | Share internally and externally  | Phase 1 | Should   | S    |
| 6   | Check out and check in           | Phase 1 | Must     | L    |
| 7   | Start a workflow from a document | Phase 1 | Must     | M    |
| 8   | Outlook add-in                   | Phase 1 | Must     | L    |
| 9   | Save to EZOFIS                   | Phase 1 | Must     | M    |
| E   | Related items for every email    | Phase 1 | Should   | M    |
| F   | AI writes the check-in note      | Phase 1 | Should   | S    |
| I   | AI audit trail                   | Phase 1 | Must     | S    |
| 10  | AI suggests folder and metadata  | Phase 2 | Should   | M    |
| 11  | AI fills the workflow form       | Phase 2 | Should   | M    |
| 12  | AI summary and Q&A               | Phase 2 | Could    | M    |
| 13  | AI sorts emails in Outlook       | Phase 2 | Could    | M    |
| 14  | Sensitive-data check             | Phase 2 | Could    | S    |
| A   | EZOFIS in Microsoft 365 Copilot  | Phase 2 | Should   | L    |
| B   | Delegate to EZOFIS               | Phase 2 | Should   | L    |
| C   | Approve and sign in email        | Phase 2 | Should   | M    |
| G   | Live EZOFIS data in Excel        | Phase 2 | Could    | M    |
| D   | Live policy check in Word        | Phase 3 | Could    | L    |
| H   | Teams meeting to tasks           | Phase 3 | Could    | M    |

Size is relative (S, M, L), not an estimate in days. Phase and priority are dropdowns, so the team can change them here.

## Technical notes and open questions

**Proposed build approach**

- One codebase for all Office apps: a new apps/office-addin (React, using Microsoft's Office JavaScript API), sharing UI pieces with apps/web where practical.

- The add-in calls the existing V6 APIs through the same /api route as the web app, always scoped to the signed-in tenant.

- New back-end work: check-in/check-out with locking and version history (Story 6), an AI audit log (Feature I), and Excel custom functions (Feature G).

- Copilot (Feature A) connects through the existing MCP server; Teams (Feature H) needs a Teams app and meeting-transcript access.

- Publishing needs Microsoft AppSource validation, plus Microsoft 365 certification if enterprise clients require it.

**Open questions**

- [ ] Should the old add-in's users be moved to the new one automatically, or install it fresh?

- [ ] Which client will pilot Phase 1?

- [ ] Is any client blocked from AI features (data residency, AI policy)? If so, AI must be switchable per tenant.

- [ ] Should external users ever act inside Office (for example, sign in Outlook), or only through the EZOFIS share page?

- [ ] Competitor research: confirm which of Features A–I are truly new before claiming "first in the world".

**Next steps**

- [ ] Review this story with the product and engineering leads.

- [ ] Confirm the phase split and priorities.

- [ ] Break Phase 1 into sprint-sized tickets with estimates.
