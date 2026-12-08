# Conversational form layout

Status: design agreed with Seth on 2026-12-07; phase 0 measured. No product code yet. Code facts checked on `main` at cca13aab.

## Goal

A third form layout, **Conversational**. When starting a request, the user chats briefly with a chat agent, the form fills as they go, they review it and submit. Works for any workflow form, in the app and in portals.

## Agreed scope for the first release

- In the app and in portals.
- Input: text and files (images count as files). No voice.
- The chat shows what the agent finds: matches from its tables, policy answers, check results such as "Budget: within allocation".
- Portal visitors: the agent uses only its own tables and policies.
- At most 3 follow-up questions by default, adjustable per agent.

## Design

**Setup**
- Agent Builder gets a new agent type, `chat` (`AgentDefinition.kind`), with a follow-up limit setting. Instructions, skills, rules, tables, rule books, documents and checks work as for other agents.
- Form Settings > Form Layout gets "Conversational" and a picker of published chat agents. Stored in `formJson.settings.general`.
- No field mapping. The server describes the form to the agent: fields, types, options, required fields, table columns.

**One turn**
- Input: the user's message and files, the earlier turns, the current form values.
- Output: a short reply, field values and table rows, the missing fields to ask for, and cards.
- Cards are generic, so any agent can use them: *matches* (rows from a table), *status* (a check result), *note* (a policy answer with its source). Status cards come from the agent's checks, not from the model's wording.
- Missing fields are asked together, with the form's own controls. Picking a dropdown or chip sets the value without an AI call.
- After the limit, the user completes the rest in the form.

**Screen**
- Start screen: prompt box, attach, example prompts (set on the agent).
- Chat on the left, the real form on the right (stacked on phones), so form rules, required fields and calculations apply.
- AI-filled values are highlighted. A value the user edited is never overwritten.
- Submit is the normal submit. Chat files become request attachments.
- "Fill the form myself" is always available. The normal form opens if the agent is unpublished, fails or is out of credits.
- Later workflow steps show the normal form.

**Security and cost**
- The server picks the agent from the form. The browser never names it.
- Conversations are stored in the tenant's own data, tied to the signed-in user.
- Portal visitors: no record lookup, past-request search, web-service, connector or other-agent tools. The server enforces this.
- Limits: follow-ups per conversation, conversations per user per day, file size and count. Each turn uses AI credits.
- In the app, the agent uses whatever tools it is set up with (assumption; confirm in review).

## Things to know

- **Budget data**: a status such as "within allocation" is only as current as the data behind it. For portal visitors that is the agent's tables, so someone has to keep them updated.
- **Checks in chat**: today a failed `error` check makes the agent retry and then marks the run for review. In chat a business check must be shown to the user, not retried.
- Reply speed and filling accuracy are not measured yet.

## Phases

| Phase | Work | Done when |
|---|---|---|
| 0 | Turn contract in `contracts/agent-builder/`; test 3 forms (one with a table) | Accuracy, reply time and tokens per conversation are measured |
| 1 | Chat agent type, follow-up limit, Try it shows cards | A purchase request agent can be built and tried |
| 2 | Layout option and agent picker; turn API; chat screen in the app | A request is filled by chat and submitted on nonprod |
| 3 | Portals: limits and tool restrictions | A portal visitor submits on nonprod; blocked tools are covered by tests |
| 4 | Later: voice, richer cards | |

Phases 2 and 3 are both in the first release.

## Overlap

- PR 941 (multiple forms per workflow, open) changes `GeneralSettings.tsx`, `formStore.ts`, `WorkflowRequest.tsx`, `useWorkflowForm.ts`. Screen work follows its merge.
- PR 937 (credits by tokens, open) sets what a turn costs.

## Decision on failed checks

The user may still submit, with a warning. The result is saved on the request for approvers (Seth, 2026-12-07).

## Phase 0 results (2026-12-07)

Run with draft agents in the nonprod Test Org through Try it: 3 forms (purchase request with a table, leave, IT support), 15 turns, tenant default model, low reasoning.

| Measure | Result |
|---|---|
| Agent time per turn | 1.3 to 4.2 s, median 1.8 s (API and browser time not included) |
| Tokens per turn (in + out) | about 700 to 1,100; 2,100 to 2,400 with a catalog lookup |
| Two-turn purchase conversation | about 4,600 tokens: 4 credits under PR 937's rule |

Problems seen and what the design does about them:

| Seen | Answer |
|---|---|
| Picked one of two matching laptops without asking | Platform instruction; fixed on retest |
| "Never guess" left obvious category and summary empty | Platform instruction to infer; fixed on retest |
| Asked again for a field it had just filled | Server computes the missing fields |
| Attached file ignored | Chat agents always read documents; fixed on retest |
| Budget check skipped (no price yet) but shown as passed | Show a pass only when the check ran |

Not measured: large forms, real lookup tables (the catalog was an on-demand skill), PDFs and images, dependent drop-downs, many users at once. The agent wrote matches as free text, so the structured `matches` shape in the contract is untested.
