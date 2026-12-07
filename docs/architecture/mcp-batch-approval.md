# MCP: approve several changes once (batch)

Status: **approved; forms, workflow design, portals and agent saves (sections and tools) built**, with readable batch summaries. Single calls still show ids. Not yet tried with a real assistant. It amends section 5.4 of [mcp-server-design.md](mcp-server-design.md).

## 1. Problem

A change that is live asks the person for confirmation, one call at a time. One request such as "tidy up this form" can become 30 calls and 30 prompts. The same happens when editing a live workflow, a live portal, or an agent whose saves take effect at once. People who are asked 30 times stop reading, so the prompt protects less.

## 2. Proposal

One new always-on tool, `ezofis_batch`. The assistant sends the list of changes, the person sees one summary of all of them and answers once.

```json
{
  "title": "Tidy up the Enquiry form",
  "calls": [
    { "name": "form_field_update", "arguments": { "form_id": "…", "etag": "…", "field_id": "…", "settings": { "width": "full" } } },
    { "name": "form_field_move",   "arguments": { "form_id": "…", "field_id": "…", "after_field_id": "…" } }
  ],
  "confirm": "<token, only for clients that cannot show a prompt>"
}
```

The prompt:

> **Tidy up the Enquiry form** (2 changes). Form *Enquiry* is used by published workflows (*Incoming enquiry*), so people see each change at once.
> 1. Change the field *Content*: width → full.
> 2. Move the field *Summary* after *Content*.
>
> If a change fails, the ones before it stay.

## 3. Which tools may be in a batch

**Opt in, not opt out.** A tool is allowed only if its definition says `batch: true`. A new tool is not batchable until someone decides it is. Reads and drafts that never ask are not listed in a batch.

First release:

| Area | Allowed |
|---|---|
| Forms | `form_panel_add`, `form_field_add`, `form_field_update`, `form_field_move`, `form_rules_set` |
| Workflow design | step add, update, move, connect, disconnect, assignees (users by e-mail and groups by name, so the prompt can be read) |
| Portals | `portal_page_add`, `portal_page_update`, `portal_page_move`; `portal_update` for name and look only |
| Agent building | `agent_section_set` (not `starter_update`), `agent_tool_set`. The whole-definition save and the data saves are left out: see below |

**Never allowed, always asked one at a time:**
- changing who can reach a portal or its address (`portal_update` with `audience` or `slug`): the same tool, refused inside a batch
- anything `destructive`
- publish, unpublish, rollback, restore
- send or share outside, sign requests, comments, support tickets
- approve, reject, submit, start or move a request
- roles, users, security, organization settings, switching the evaluation gate
- connectors, mailboxes, storage, retention

Removing a field, step or page is **left out of the first release** (open question 1).

Record and document changes (`form_entry_save`, `doc_metadata_update`) are not in the first release. They are `live` and touch business data, so they deserve their own decision (open question 2).

## 4. Rules

1. **One object per batch.** All calls change the same form, workflow, portal or agent. The summary stays readable and ETags stay simple.
2. **At most 25 calls.** More is refused with `batch_too_large`.
3. **Check everything before asking.** For every call: the tool is allowed, the key and toolset permit it (the same `whyNotCallable` check), and the input matches its schema. Where the API can try changes in memory (`…/design/validate` with `changes`), use it. One bad call refuses the whole batch, and nothing is changed or asked.
4. **The server writes the summary.** Names come from a read of the object, never from the model's text. Today's summaries show field ids (`Move the field {field_id}`), which nobody can check in a list, so each batchable tool needs a summary that uses names and shows the new values. The `title` is shown as the assistant's wording.
5. **One approval covers exactly that list.** The token is an HMAC over the key, the ordered list of tool names and arguments, the facts hash and the expiry (10 minutes). Any change, including order, needs a new summary.
6. **Only ask when needed.** If the object is not live, the batch runs without a prompt, as single calls do today.
7. **Run in order, stop at the first failure.** No rollback. The answer lists `applied`, `failed` (with the error) and `not_run`, plus the new ETag.
8. **ETags.** The caller gives the ETag once. Each later call uses the ETag returned by the batch's own previous write. The server still never fetches a fresh ETag to force a write through (section 10.4): if someone else edits in between, the next call fails with `stale_etag` and the batch stops.
9. **Live while running.** If the object becomes live after the check but before a write, and the person was not asked, stop and ask. A batch that starts as a draft must not write live silently.
10. **New ids.** A later call may refer to something an earlier call creates, written `{"from_call": 1, "field": "field_id"}`. The summary shows the new item's label. Only these references are resolved; no expressions.
11. **Time.** Stop starting new calls after 100 seconds and report the rest as `not_run` (no tool call runs longer than 120 seconds, section 3.2).

## 5. What stays the same

- Each call goes to its usual API route, with the same permissions, evaluation gate and audit entry. The writes of one batch share its correlation id.
- Rate limits count each call (section 3.5). Each write keeps its own `Idempotency-Key`.
- `mcp-read` keys cannot use it.
- Single calls work and ask exactly as today.

The tool is marked `destructiveHint: true`, so the coding agent's own permission prompt still applies, once for the batch instead of once per change.

## 6. Telling assistants to use it

A tool that exists but is not chosen helps nobody:
- Server instructions: "For two or more changes to the same form, workflow, portal or agent, use `ezofis_batch`."
- The same sentence in the descriptions of the batchable tools.

This is guidance. A weaker model may still send single calls.

## 7. Build

1. Server: `batch` flag in tool metadata, `ezofis_batch` in the MCP server, list token, unit tests. **Forms only.**
2. Readable summaries for the form tools.
3. Try on nonprod with Claude and OpenCode: count the prompts for "tidy up this form".
4. Then workflow design, portals, agent building.

Tests to include: a changed or reordered list is refused; an excluded tool refuses the whole batch; failure at call 3 of 5 reports correctly; someone else's edit gives `stale_etag`; the object turning live mid-batch asks; a read-only key is refused.

Confirmed in the code for forms: creates answer `field.field_id` or `panel.panel_id`, and every write answers the new `etag`. The in-memory check covers the changes before the first one that refers to a new id, and does not repeat the rename check, so a risky rename fails when it runs. Agent saves are not checked yet.

Portals have no in-memory check: the server checks page ids, page settings and the workflows named by new pages before asking, and the API checks each change again when it runs. New pages answer `page.page_id`.

Agents: section and tool saves share the agent's ETag, so they chain. A save nobody was asked about sends `X-Expect-Save-Mode: draft`, so the API refuses it if the gate was switched off meanwhile. Left out: `agent_definition_put` (one call already replaces everything) and the data saves (each table or rulebook has its own ETag; `agent_data_rows` already takes many changes at once).

## 8. Open questions (recommendation first)

1. **Removals in a batch?** *No for now.* Later, perhaps, listed first and marked "Remove".
2. **Records and documents?** *Separate decision*, after seeing how people use the design batch.
3. **Approve once for a period instead** ("don't ask for 10 minutes")? *No.* Changes would go live unseen.
