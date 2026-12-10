# Chat agents: conversational form filling

Built: the `chat` agent type, Try it and the runtime calls (below). Not built: portals, the daily limit as a setting, saving check results on the request. The Conversational layout and its in-app chat screen are in `apps/web`. Plan: `docs/plans/conversational-form-plan.md`.

## Agent type and Try it

- `kind: chat`, with `chat.max_follow_ups` (0 to 10, default 3). `POST /agent-builder/agents` takes `kind: "chat"`; the draft section `chat` reads and writes `{max_follow_ups}`.
- Try it: the first turn takes `form` (the field list below). The answer adds `chat: {reply, values, missing, matches, notes, checks, follow_ups_left}`.
- A test case saved from Try it keeps `form`, `today` and, after the first turn, `conversation`, so it can be run again. Its expected answer is `{values}`.
- Evaluation judges such a case on the fields named in `expected.values`: choices, numbers, dates and table rows must match; a short text must keep at least half of the expected words; a long text only has to be filled.
- Field ids are not shown to the model or to people. The model gets a plain name made from each label (`quantity`), mapped back to the id before the run is stored. Try it's `chat.expected`, save-case's `expected.values` and an evaluation's case explanation use the labels; stored cases use ids.

## Calls

All under the API, for the signed-in user (app or portal). The agent comes from the form's settings; the request never names it.

| Call | Does |
|---|---|
| `POST /api/chat-forms/files` | Upload up to 5 files of 20 MB; answers `{files: [{name, blobPath, size}]}` |
| `POST /api/chat-forms/{workflowId}/conversations` | First turn: `{message?, files?, values?}` |
| `POST /api/chat-forms/conversations/{id}/turns` | Next turn: `{message?, files?, values, edited[]}` |
| `GET /api/chat-forms/conversations/{id}` | The current turn (`running`, `done` or `failed`) |

`values` is the form as it is on screen. `edited` lists field ids the user changed; the server drops any agent value for them.

## What the agent receives

- `inputs.form`: fields as `{id, label, type, required, options?, columns?, help?}`. Hidden, read-only, calculated, signature and layout fields are left out.
- `inputs.values`, `inputs.message`, `inputs.conversation` (as Try it), `inputs.today`.
- Attached files as documents. A chat agent always reads documents, without declaring `inputs.documents`.
- Platform instructions, added before the agent's own:
  - Fill as much as possible on every turn.
  - Pick a listed option when the words point to it; write titles and summaries from what was said.
  - Never invent names, numbers, codes or dates.
  - If several records fit and the user named none, pick none and offer them as matches.

## What the agent returns

The output schema is generated from the form, so agents define none.

```json
{
  "reply": "up to two sentences",
  "values": {"<fieldId>": "…", "<tableId>": [{"<columnId>": "…"}]},
  "matches": [{"field": "<fieldId>", "row": 0, "options": [{"label": "…", "values": {"<columnId>": "…"}}]}],
  "notes": [{"text": "…", "source": "rule book or table name"}]
}
```

## What the API answers

`{chat: {conversation, status, turn, follow_ups_left, reply, values, missing[], matches[], notes[], checks[]}}`

Form settings: `settings.general.layout = "CONVERSATIONAL"` and `settings.general.chatAgent = <slug>`.

- `missing` is computed by the server from the form and its rules, including empty required table cells. The model's own list is not used.
- `values` that are not valid for the field (unknown option, bad date) are dropped.
- `checks`: `{id, name, outcome: passed|failed|skipped|errored, message}`. Only `passed` may be shown as passed; a check skipped for lack of data shows nothing.
- A failed business check never triggers an agent retry and never blocks submit. Retries are only for output that does not fit the schema.
- On submit, the latest check results are saved on the request for approvers.

## Limits

Follow-ups per conversation (agent setting, default 3), 50 conversations per user per day, 5 files of 20 MB each. Portal visitors: only the agent's tables, rule books and documents; every other data or outbound tool is refused by the server.\n\n## Asking for what is missing\n\nThe answer carries `ask`, the one required field to ask for now (null when none). `missing[]` entries add `type` and `options`, with choices, yes/no and dates first. The screen offers those as buttons or a date picker; a tapped answer fills the form without a turn, so it does not use a follow-up.\n