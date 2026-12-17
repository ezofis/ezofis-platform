# EZOFIS Decide: internal agents endpoint

Provider: `services/agents` (`app/decide_api.py`, client `app/integrations/decide.py`). Consumers: `services/api` (later PRs; the web
app only through the API, never directly). nginx never proxies `/internal/` from outside (`apps/web/tests/nginx-routes.sh`).

## `POST /internal/decide`

Headers: `X-Gateway-Key` (the agents' `GATEWAY_ADMIN_KEY`; missing or wrong = 401, unset on the server = 404), optional `X-Tenant-Id`
(logs only).

Request:
```json
{
  "state": {"subject": "Invoice 77", "sender": "ap@example.com", "body": "Please pay", "attachment_text": "Total 10.00"},
  "questions": {"invoice": {"type": "noul", "instructions": "Is this an invoice?"}},
  "caller": "email_type"
}
```
- `state`: 1 to 20 fields; names are letters, digits or `_` (start with a letter, at most 64). Values are text or numbers; empty ones
  are dropped; each is cut to `DECIDE_MAX_FIELD_CHARS`.
- `questions`: 1 to 20; each has a `type` (for example `noul`) and `instructions` (at most 2,000 characters).
- `caller`: optional, at most 64 characters, for the logs.

200:
```json
{"answers": {"invoice": {"noul": 0.93}}, "model": "typed-decisions", "ms": 412, "truncated": []}
```
Questions the server did not answer are left out of `answers`. The caller decides what a score means (for example invoice when
`noul >= 0.556`).

Errors (`{"error": "<code>", "message": "..."}`):

| Status | `error` | Meaning | Caller should |
|---|---|---|---|
| 400 | `bad_request` | wrong state or questions | fix the call |
| 422 | (FastAPI detail) | `state` or `questions` missing | fix the call |
| 503 | `decide_off`, `decide_not_configured` | switched off, or no address or key | use its normal path |
| 502 | `decide_timeout`, `decide_unreachable`, `decide_http_<status>`, `decide_bad_answer` | Decide failed | use its normal path |

Changes follow `contracts/README.md`: adding fields is free; removing or renaming one needs one release of overlap.
