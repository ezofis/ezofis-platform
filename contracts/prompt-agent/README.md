# Prompt agent step

A step either keeps its own prompt in the workflow JSON, or (older steps) names a prompt saved in the agents' table.

## Block settings (`settings.promptAgent`)

| Field | Meaning |
|---|---|
| `prompt` | The step's own prompt. It is copied with the workflow. |
| `format` | `{ kind: "json" \| "text", fields, source }`, checked by the user. A field is `{ name, type, required, fields? }`; `type` is `text`, `number`, `date`, `yes_no`, `list` or `group`. |
| `model` | Optional model preset; the default is the agents' `STEP_MODEL`. |
| `routes` | `[{ when, to }]`: `SUCCEEDED` is Success, `*` is Failure. |
| `form` | Answer to form field mapping. |
| `step` | Older steps only: `classification` or `ocr_to_json`. |

## API to agents: `POST /chat`, intent `prompt`

`payload.prompt_step` is `own` with `prompt_text`, `output_format` and `model`, or the older step name without them.
`prompt_result.status` is `SUCCEEDED` or `FAILED` and is set by the system, never by the model. A required field that is
empty gives `FAILED` with the answer still in `json`. Success does not mean approved.

## Saved answer

`Status`, `result` (JSON answer) or `text`, `ERROR CODE`, `finished_at`. `classification` and `extraction` are added when the
answer has them, for a later FTP step.

## Endpoints (admins)

- `POST /api/workflows/{id}/prompt-agent/prompts/own/format` with `{ prompt }` returns `{ kind, fields, source }`. `source` is
  `sample` when the prompt has a JSON sample (used as it is, no AI call), else `ai`. Nothing is saved.
- `POST /api/workflows/{id}/instances/{instanceId}/prompt-agent/run-again` queues a new run while the request waits on the step.
