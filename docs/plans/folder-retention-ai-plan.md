# Folder Retention: AI policy builder (plan)

Status: plan only, waiting for confirmation. Branch: `feature/folder-retention`.
Sample screens: [`folder-retention-ai-sample.html`](folder-retention-ai-sample.html).

## 1. What runs on AI today

Nothing. Checked on the current branch:

- The retention code in `services/api/.../Repository.Infrastructure/Retention/` has no LLM or agent calls. The daily sweep, preview, approvals and purge are plain SQL rules.
- The wizard's **Suggest from field names** button (`retentionModel.ts` `suggestRule`) is a fixed rule with no AI: it picks an expiry/due date field, otherwise last activity. Decision D9 in [`folder-retention-plan.md`](folder-retention-plan.md) replaced the old fake "AI suggest" with this helper and left a real agent call for later.
- The data model is already ready for AI: `RetentionPolicies."AiGenerated"` exists and is shown in the API DTO, but nothing sets it to true yet.

## 2. Options for "create it with AI"

| # | Option | What the admin does | Value | Risk | Recommend |
|---|---|---|---|---|---|
| A | **Describe a rule** (prompt → one policy) | Types "Delete paid invoices 7 years after the invoice date, ask me first" in the wizard. The AI fills every wizard field. | High, easy to understand | Low: one draft, reviewed in the wizard | **v1** |
| B | **Suggest policies for this folder** (folder → set of policies) | Clicks "Suggest with AI". AI reads the folder's fields and value lists and proposes 2–5 rules in run order, each with a reason and a live match count. Admin accepts, edits or dismisses each one. | High, it builds the "whole" set | Medium: rule order matters (first match wins) | **v1** |
| C | **Import a retention schedule** (PDF/DOCX → policies) | Uploads the company's retention schedule document. AI maps each row to this folder's fields. | High for regulated customers | Medium: needs OCR and document parsing, and mapping is fuzzy | Later (v2) |
| D | **Check my rules** | Shows warnings on the policy list: rules that can never match because an earlier rule claims everything, permanent delete without approval, missing date field values. | Medium | None | v1, **without AI** (plain rules) |
| E | AI decides per document during the daily sweep (reads content) | Nothing; AI classifies each document | Low to medium | **High**: not repeatable, not auditable, costly per document | **No** |

The recommendation is **A + B in one agent, plus D as plain code.** The AI only *drafts* policies. The existing validator, preview, approval queue and sweep stay unchanged and deterministic. An AI result is never saved or enabled by itself.

## 3. Where the AI runs

| Choice | How | Verdict |
|---|---|---|
| Browser calls Gemini or Qwen directly (how `AiFolderBuilder` / `services/ai/folderConfig.ts` work today) | Fast to build | **No**: the LLM keys sit in the browser bundle (risk #2 in `risks-and-upgrades.md`) and nothing checks the output on the server |
| Web calls the agents service directly (as `/api/report-agent-v2/*` does) | Agents service validates the JWT and tenant itself | Possible, but needs a new nginx route, a copy of the tenant and admin checks, and DB access for field lists |
| **Web → API → agents (recommended)** | The API (already Admin-only `RetentionController`) collects the folder's fields, calls the agents service with a service token, then validates and previews the answer | **Yes**: one owner for auth, field lists, validation and preview. The agents service gets no DB access and no new nginx route |

```
Wizard / Suggest panel
   │ POST /api/repositories/{id}/retention/ai/draft        (Admin, tenant-scoped)
   ▼
API  RetentionAiService
   1. context  = GetSourcesAsync (trigger dates, condition fields, options)
               + top values for low-cardinality text fields (GetValuesAsync, capped, optional)
               + existing policies (name, action, order)  + item count
   2. call     POST {agents}/api/agents/retention/draft    (service token, X-Tenant-Id, correlation id)
   3. check    every key must be in the context; RetentionPolicyValidator on each draft
   4. safety   AiGenerated=true, IsEnabled=false, RequireApproval forced for permanent_delete
   5. preview  RetentionPreviewService (draft, Limit=0 → count only) per draft
   ▼
returns drafts + reason + match count + warnings + follow-up question (nothing saved)
   │ admin presses "Use this" / "Add selected"
   ▼
existing POST …/retention/policies  (AiGenerated=true, off until the admin turns it on)
```

## 4. The agent (`services/agents`)

New module `app/retention_agent/` (same style as `report_agent_v2`: the LLM fills a **closed JSON schema** and never writes SQL).

- `POST /api/agents/retention/draft`, service-token only (the same check as the other `/api/agents/*` calls from the API).
- Input (Pydantic): `mode` = `prompt` | `suggest`, `prompt` (max 1,000 characters), `locale`, `folder` { name, itemCount }, `triggerSources[]` { key, label, kind, role }, `conditionFields[]` { key, label, dataType, operators, options[≤50] }, `existingPolicies[]` { name, action, triggerSource, sortOrder }.
- Output (Pydantic, enums from `RetentionContracts.cs`):
  `drafts[]` { name, description, triggerSource, durationValue, durationUnit, action, matchType, conditions[] { field, op, value }, requireApproval, notifyOwner, reason, confidence }, plus `question?` (when the prompt is unclear, such as "which date: invoice date or due date?") and `warnings[]`.
- Checks inside the agent: every `triggerSource` and condition `field` must be one of the given keys, `op` must be allowed for that field type, and a duration must be 1–100 years. If a check fails, the errors go back to the model for **at most 2 repair rounds**, then those drafts are dropped with a warning.
- Prompt pack stored as data in `app/retention_skills/` (system prompt and few-shot examples: invoices, HR records, contracts) so it can be tuned without code changes and loaded from the DB like the other packs.
- LLM through the existing `llm_adapter` / gateway, so tenant model policy, BYO models, failover, `agent_request_log` (cost and audit) and PII redaction come for free. Model: the small default (`gpt-4.1-mini`); this is a small JSON task.
- Safety: field labels and values are data, not instructions (fenced in the prompt, and output limited by the schema). Document content and file names are never sent. The guardrail rejection message stays generic.
- Tests: `tests/test_retention_agent.py` with a fake LLM covering a good prompt, an unknown field key followed by a repair, an unclear prompt that returns a question, prompt injection inside a field label, and suggest mode returning a set in order. **No real LLM calls.** Optional eval cases in `app/evals` (these cost money, so run only on request).

## 5. API changes (`services/api`)

- `Repository.Application/Contracts/RetentionContracts.cs`: `RetentionAiDraftRequest(string Mode, string? Prompt)`, `RetentionAiDraft(RetentionPolicyUpsertRequest Policy, string Reason, double Confidence, int MatchCount, IReadOnlyList<string> Warnings)`, `RetentionAiDraftResult(IReadOnlyList<RetentionAiDraft> Drafts, string? Question, IReadOnlyList<string> Warnings)`, and `IRetentionAiService`.
- `Api/Services/RetentionAiClient.cs`: a typed `HttpClient` to the agents service (base URL from `Agents:ChatUrl`, the same as `AgentBuilderClient`), the service token, a 60 s timeout, and a correlation id.
- `Repository.Infrastructure/Retention/RetentionAiService.cs`: builds the context, calls the client, validates, applies the safety rules and previews (steps 1–5 above).
- `RetentionController`: `POST /api/repositories/{id}/retention/ai/draft` (Admin). It returns 503 `{ "error": "AI is not available" }` when the feature is off or the agent fails.
- Options `RetentionAi`: `Enabled=false`, `SendValueSamples=true`, `MaxValuesPerField=20`, `MaxDrafts=5`. Add them to `appsettings.example.json`; they are off by default.
- Audit: `ai_draft_requested` with the mode, the draft count and the prompt length (not the prompt text), and `policy_created` already records `AiGenerated`.
- Credits: charge the same way the other agent features do (decision R-AI-3).
- Tests (local only, not committed): mapping, unknown keys dropped, permanent delete forced to approval, drafts saved as off, agent down returns 503.

## 6. Web changes (`apps/web`)

- `api/v6/folder/retention.ts`: `retentionApi.aiDraft(repoId, { mode, prompt })`; `queries.ts`: `useRetentionAiDraft` (mutation).
- **Wizard, step 1** (`FolderRetentionPolicyWizard.tsx`): a "Describe the rule" box with `<AiBrandIcon />` and a **Generate** button. The result fills the draft through `draftToInput`'s reverse, and the AI's reason and any warning show above the form. If the AI asks a question, it shows inline with quick-answer chips. The admin still steps through and previews as today. "Suggest from field names" stays as the no-AI fallback.
- **Policy list** (`FolderRetention.tsx`): a **Suggest with AI** button opens an inline panel (no modal, per the code-style rule) with one card per suggestion: action badge, plain-language rule, reason, "matches N documents today", and **Add** / **Edit** / **Dismiss** buttons, plus **Add selected** for the set. Added rules arrive **off** with an "AI" tag and can then be reordered and turned on.
- An "AI" tag on AI-made rows in the table (`aiGenerated`), plus `<AiDisclaimer />` in both places.
- **Check my rules (D, no AI)**: `retentionModel.ts` `lintPolicies()` warns about an unreachable rule (an earlier enabled rule has the same trigger, no conditions and a shorter or equal age), permanent delete without approval, and a trigger field that is empty in this folder (the API already returns preview warnings).
- Hide every AI control when the API says the feature is off (`GET …/retention/sources` gains `aiEnabled`).
- Lingui for every string, `components/base` only, workspace colour tokens.

## 7. Steps (one at a time, tested and committed as before; test files stay local)

| # | Step | Done when |
|---|---|---|
| 1 | Agent module, schema, prompt pack, fake-LLM tests | `pytest tests/test_retention_agent.py` passes; `/api/agents/retention/draft` answers locally |
| 2 | API contracts, client, `RetentionAiService`, endpoint, options | A local call returns validated drafts with match counts; off by default; tests pass |
| 3 | Wizard "Describe the rule" | In the browser, a prompt fills the wizard, preview works, save keeps `AiGenerated` |
| 4 | "Suggest with AI" panel on the policy list | Cards show counts; Add, Add selected, Edit and Dismiss work; rules arrive off and tagged |
| 5 | "Check my rules" warnings (no AI) | Warnings show for the three cases |
| 6 | Docs and settings | Plan updated, example settings, a note in `services/agents/README.md` |

Option C (import a retention schedule) can reuse the same endpoint later with `mode=document`: OCR text goes in through the existing OCR or document-intelligence agents, and drafts come out the same way.

## 8. Open decisions

| # | Question | Suggested answer |
|---|---|---|
| R-AI-1 | Send sample field values (such as status values "Paid" or "Open") to the LLM? They make the rules better but may hold customer data. | Yes, only for fields with fixed options or ≤ 50 distinct values, capped at 20, through PII redaction; a tenant can turn it off (`SendValueSamples`) |
| R-AI-2 | Should AI-made rules ever start enabled? | No, they always start off and the admin turns them on |
| R-AI-3 | Charge billing credits per AI draft? | Yes, one small charge per call, like the other agent features (confirm the rate) |
| R-AI-4 | Which model? | Tenant default through the gateway; `gpt-4.1-mini` fallback |
| R-AI-5 | Languages | Prompt in any supported locale (en, ar, fr, ms); names and descriptions come back in the same language |
| R-AI-6 | Build option C now or later? | Later, after A and B are in use |
