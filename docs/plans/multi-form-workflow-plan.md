# Plan: more than one start form per workflow

Status: **plan only, nothing built yet** (25 Nov 2026).
Goal: an admin links several forms to one workflow. When a user starts a request, they pick which form to fill in, and the request runs through the same stages with that form.

This file is also the knowledge base for whoever builds it: it lists where the single form lives today and every place that has to change.

---

## 0. Decisions agreed (25 Nov 2026)

1. **Option C is chosen** (real multi-form workflows). Everything else in the app stays as it is today.
2. **The form is fixed when the request starts.** The form picked at start is saved on the request and used until the request is completed: every stage, action, view, PDF and the portal. It never switches, even if an admin later removes that form from the workflow's list.
3. **Portal:** each workflow connected to a portal has a form setting:
   - **All forms** → the portal user picks a form when starting (same picker as the app).
   - **One form** → that form opens directly, with no picker.
   See §6, Phase 5 "Portal".
4. **The forms mostly share fields.** So stage settings are reused by field matching (§4a), not set again by hand for every form.

---

## 1. How it works today (one form)

```mermaid
flowchart LR
  B[Workflow builder<br/>Settings → General → Initiate using] -->|formId, repositoryId| J[(workflowJson.settings.general.initiateUsing)]
  J -->|UpdateWorkflowCommandHandler<br/>SetInitiateLinks| W[(Workflow.FormId<br/>Workflow.RepositoryId)]
  U[User clicks New request] --> S[WorkflowStartBootstrapService]
  W --> S
  S --> E[(ezfb_FORM_items<br/>one row = the filled form)]
  S --> P[(workflow.process_form_WF<br/>request ↔ form entry, w_form_id)]
  S --> F[(Folder / repository<br/>archived files)]
  S --> N[Stages: inbox, actions, conditions, SLA ...]
  N -->|reads Workflow.FormId again| W
```

Key facts:
- The form is stored **once per workflow**: `initiateUsing.formId` in the JSON and the `Workflow.FormId` column ([Workflow.cs](../../services/api/src/Modules/Workflow/Workflow.Domain/Entities/Workflow.cs)).
- Every later step asks the **workflow** "which form?", not the request. That's the main thing to change.
- Good news: `workflow.process_form_<wf>` already has a `w_form_id` column **per request**. The storage half of the idea already exists.

---

## 2. What it will look like (several forms)

```mermaid
flowchart LR
  B[Builder: Initiate using<br/>+ list of forms] -->|formChoices + default formId| J[(initiateUsing)]
  U[User clicks New request] --> Q{More than one form?}
  Q -- no --> D[Open the only form<br/>same as today]
  Q -- yes --> C[Choose a form screen<br/>cards: name + description]
  C -->|chosen formId| D2[Open the chosen form]
  D --> S[Start API]
  D2 -->|POST start ... formId| S
  S -->|checks formId is in formChoices| I[(WorkflowInstance.FormId<br/>+ process_form.w_form_id)]
  I --> R[Request form resolver<br/>instance.FormId ?? workflow.FormId]
  R --> V[Request view, actions, conditions,<br/>stage security, inbox, PDF, reports]
```

The one rule everything follows:

> **The request's form = `instance.FormId`, or `workflow.FormId` if the request doesn't have one.**

Old requests have no form of their own, so they fall back to the workflow form and keep working with no data migration.

---

## 3. Before building: are there simpler options?

| Option | Code needed | When it is enough |
|---|---|---|
| A. **One form with sections**: form-builder visibility rules show section A or B from a "Request type" dropdown | None | The forms share most fields |
| B. **One workflow per form**, with the shared stages in a sub-workflow | None or little | Few forms, and the stages really are the same |
| C. **This plan**: real multi-form workflows | Big (see §6) | The forms are different and an admin wants one workflow, one inbox, one report |

Recommendation: check A with the business first. If the forms really are different, build C in the phases below.

---

## 4. Data shape

Workflow JSON (backward compatible: `formId` stays and means the **default** form):

```json
"initiateUsing": {
  "type": "DOCUMENT_FORM",
  "repositoryId": "…",
  "formId": "<default form id>",
  "formChoices": [
    { "formId": "<default form id>", "label": "Leave request",    "description": "Annual / sick leave", "isDefault": true },
    { "formId": "<form 2 id>",       "label": "Overtime request", "description": "Extra hours" }
  ]
}
```

- No `formChoices`, or only one → the workflow behaves exactly like today. That's the natural on/off switch.
- API DTO: add `FormChoices` to `WorkflowInitiateUsingDto` ([WorkflowJsonDto.cs](../../services/api/src/Modules/Workflow/Workflow.Application/Workflows/Commands/CreateWorkflow/WorkflowJsonDto.cs)).
- New nullable column `FormId` on the workflow **instance** (tenant schema change: SQL in `services/api/scripts/postgres/` **and** the schema-ensuring middleware, per CLAUDE.md). Keep writing `process_form.w_form_id` as well.

Field-based stage settings become **per form**. Today a stage stores `formEditAccess`, `formVisibilityAccess`, `formSecureControls`, `mandatoryFields` (see [SecurityTab.tsx](../../apps/web/src/pages/workflows/components/settings/manual-user/SecurityTab.tsx)), all as field IDs of the single form. New shape:

```json
"formSecureControls": [ … ],          // still = default form (unchanged, old workflows keep working)
"formOverrides": {
  "<form 2 id>": { "formEditAccess": "CUSTOM", "formSecureControls": [ … ], "mandatoryFields": [ … ] }
}
```

The same pattern goes for conditions (rules), folder metadata mapping and dynamic assignees whenever they point at form fields.

### 4a. Shared fields: one set of settings for all forms

The forms mostly share fields, so admins shouldn't have to set every stage up again for each form. All stage settings are made on the **default form**. At runtime, each field ID they name is translated to the matching field in the request's form:

```mermaid
flowchart LR
  S["Stage setting<br/>mandatory: Amount (default form field id)"] --> M{"Request form has a field<br/>with the same name/label?"}
  M -- yes --> A["Apply it to that field"]
  M -- no --> O{"formOverrides for this form?"}
  O -- yes --> X["Use the override"]
  O -- no --> E["Publish error: field missing in form 2"]
```

- Match on the field's **name/label** (to confirm while building: check whether the form builder field IDs are per form, and which property is stable, the label or an internal key).
- `formOverrides` (above) is only for the few fields that differ.
- The builder shows a "Field check" list per form: matched, overridden, missing. Publishing is blocked while anything is missing.

---

## 5. The user's journey

```mermaid
sequenceDiagram
  actor User
  participant Web as Web app
  participant API
  participant DB as Tenant DB
  User->>Web: New request on "HR Requests"
  Web->>API: GET workflow (formChoices)
  Web-->>User: "Which form?" Leave / Overtime
  User->>Web: Overtime
  Web->>API: GET form schema (form 2)
  User->>Web: fills form, uploads file, Submit
  Web->>Web: validateBeforeAction (form 2 settings, then stage settings)
  Web->>API: POST start { formId: form 2, formData, files }
  API->>API: formId in formChoices? user allowed?
  API->>DB: instance.FormId = form 2, ezfb_form2_items row, process_form row
  API-->>Web: request created
  Note over API,DB: Every later step asks the resolver which form this request uses
```

---

## 6. Build phases

Each phase can merge separately. The feature stays invisible until phase 2 ships the picker.

### Phase 1: Builder can save several forms (no runtime change)
- Web: in [WorkflowSettings.tsx](../../apps/web/src/pages/workflows/components/WorkflowSettings.tsx), turn the single form select into a list (add, remove, label, description, mark default). Store it in `useWorkflowStore`, and export it in `exportWorkflow.ts`.
- `validateWorkflowSettings`: at least one form, exactly one default, no duplicates.
- API: DTO plus `WorkflowInitiateLinksHelper` (default form → `Workflow.FormId`, as today).
- **Phase 1 limit:** block multi-form on workflows with AP / FTL / MJB agent blocks, email ingest or PO flows. Those services are tied to one form (`AgentFormWriter`, `AgentOutputMapper`, `FtlAgentPipelineService`, `WorkflowApAgentMoveNextService`, `EmailIngestNormalWorkflowStarter`, `MjbUs*`). Show a validation message instead.

### Phase 2: Start with a chosen form
- Web: a "Choose a form" step before the new-request screen (`components/base`, Lingui strings). Skip it when there is only one choice. Files: [WorkflowRequest.tsx](../../apps/web/src/pages/requests/components/workflow-request/WorkflowRequest.tsx), [useWorkflowForm.ts](../../apps/web/src/pages/requests/components/workflow-request/hooks/useWorkflowForm.ts), `newrequest/FileUpload.tsx`.
- API: optional `FormId` on `StartWorkflowCommand`. Check that it's in `formChoices` (never accept any form ID: tenant and security). In [WorkflowStartBootstrapService.cs](../../services/api/src/Modules/Workflow/Workflow.Infrastructure/Services/WorkflowStartBootstrapService.cs), use `chosen ?? workflow.FormId` in `InsertFormEntryAsync`, `ApplyStartFormDataAsync`, `InsertProcessFormRowAsync`, `ResolveWFormIdInt`, `InsertWorkflowFormRowAsync` and `BuildStartPayload`, and save it on the instance.
- Instance details API returns `formId`.

### Phase 3: Every screen and step uses the request's form
- API: add one `IRequestFormResolver.GetFormIdAsync(instanceId)` and replace `workflow.FormId` wherever an instance is known (about 44 files, 174 uses. The main ones: `MoveToNextStepCommandHandler`, `WorkflowConditionRouter`, `WorkflowDynamicAssigneeService`, `WorkflowSlaTimerService.*`, `WorkflowLegacyMailbox*`, `WorkflowTicketSearchService`, `WorkflowPdfGenerationService`, `WorkflowConnectorRunner`, `WorkflowSubProcessService`).
- Web: one helper `getRequestFormId(request, workflow)`. Replace every `settings.general.initiateUsing.formId` read (about 20 places: `Request.tsx`, `requestOverviewLoader.ts`, `documentGenerateTemplate.ts`, `useTicketFormRows.ts`, `portalWizardLoad.ts`, `PoSetupFlowPage.tsx`, `WorkflowChatPage.tsx`, mobile inbox hook, report builder).
- `validateBeforeAction` keeps its order (form settings, then stage settings), but loads the **request's** form settings.

### Phase 4: Per-form stage settings
- Builder: a "Settings for form: [Leave ▾]" switch at the top of Security, Conditions, folder mapping and dynamic assignee panels, saved in `formOverrides`.
- Runtime: read `formOverrides[requestFormId]`, or the flat keys for the default form.
- Publish check: every condition or mapping that names a field must exist in the form it is set for. **Never skip a rule silently.** A missing field is a publish error, because wrong routing is worse than a blocked publish.

### Phase 5: Lists, search, reports, portal, mobile
- Inbox / my requests: show a **Form** column and the columns all forms share. Per-form columns appear when the user filters on one form.
- Search (`WorkflowTicketSearchService`): search each form's `ezfb` table, or only the selected form's.
- Reports (`ReportQueryService`, `ReportDefinitionService`, report builder source step): add a "form" choice to the workflow source. Combining forms by field label is a later step.
- **Portal.** Portals keep a list of connected workflows (`workflows: [{ id, name }]` in [PortalConfiguration.tsx](../../apps/web/src/pages/settings/components/PortalConfiguration.tsx)). Add a form setting to each one:

  ```json
  "workflows": [
    { "id": "<wf id>", "name": "HR Requests", "formId": "ALL" },
    { "id": "<wf id 2>", "name": "Vendor onboarding", "formId": "<form 2 id>" }
  ]
  ```
  - Portal settings: next to each connected workflow, a "Form" select with **All forms** plus each of the workflow's `formChoices`. Missing value = `ALL` (old portals behave as today with one form).
  - Portal start ([portalWizardLoad.ts](../../apps/web/src/pages/portal/helpers/portalWizardLoad.ts) and `PortalWizard.tsx`): `ALL` with more than one choice → show the picker; a fixed form → load that form and skip the picker.
  - The portal start call sends `formId`. The API checks it is in the workflow's `formChoices` **and**, when the portal fixes a form, that it equals that form (a portal user can't change it by editing the request).
  - Portal drafts (`usePortalDraftAutoSave.ts`) save the chosen `formId`, so reopening a draft opens the same form.
  - Portal request details and comments open the request's own form (the Phase 3 resolver).
- `apps/mobile` is a separate app (its own owners and rules). Make a separate change after web works; until then it opens the default form.

### Phase 6: Tests and rollout
- API xUnit: start with a valid choice, start with a form outside the choices (rejected), old request with no instance form (falls back), condition routing per form.
- Web Vitest: picker hidden with one form, `getRequestFormId` fallback, settings validation.
- Test on a local tenant with `@example.com` users only, then on nonprod. There's no flag: a workflow with one form is the "off" state.

---

## 7. Risks and open questions

| # | Item | Note |
|---|---|---|
| 1 | Which form wins when a request is restarted, copied or sent to a sub-workflow? | Proposal: the same form as the original request |
| 2 | Can a user switch forms after starting? | **Decided: no.** The form is fixed until the request is completed |
| 3 | `workflow_forms_<wf>.w_form_id` is an **int** (`ResolveWFormIdInt`), while forms use GUIDs | Check that the GUID → int lookup works for every form, not just the default one |
| 4 | Who may use which form? | Optional per-choice user/group visibility on the picker (phase 2+) |
| 5 | Dashboards and KPIs built on one form's columns | Keep them on the default form unless changed |
| 6 | Agent / email / PO workflows | Out of scope until phase 1 limit is lifted on purpose |

---

## 8. Quick reference: where the single form lives today

| Layer | Place |
|---|---|
| Builder UI | `apps/web/src/pages/workflows/components/WorkflowSettings.tsx` (`initiateOptions`, `showFormFields`) |
| Builder state / export | `pages/workflows/stores/useWorkflowStore.ts`, `pages/workflows/utils/exportWorkflow.ts`, `validateWorkflowSettings` |
| JSON DTO | `Workflow.Application/.../CreateWorkflow/WorkflowJsonDto.cs` → `WorkflowInitiateUsingDto` |
| Save | `UpdateWorkflowCommandHandler.cs` → `WorkflowInitiateLinksHelper.FromInitiateUsing` → `Workflow.SetInitiateLinks` |
| Start | `WorkflowStartBootstrapService.cs`: form entry (`ezfb_<form>_items`), `process_form_<wf>`, `workflow_forms_<wf>`, payload |
| Per-request link (already exists) | `workflow.process_form_<wf>.w_form_id` |
| Stage form security | node data `formEditAccess`, `formVisibilityAccess`, `formSecureControls`, `mandatoryFields` |
| Web reads of the form | grep `initiateUsing?.formId` under `apps/web/src` |
| API reads of the form | grep `workflow.FormId` / `.FormId` under `services/api/src` |
