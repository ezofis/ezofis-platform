# Repair inbox copies overwritten with line items

An agent step could write the line-item rows into another field of the inbox/sent/completed copy
(`form_data`). This tool puts those fields back from the form entry (ezfb). It does one workflow of one
tenant per run and is a **dry run** unless you pass `--apply`.

**Before applying:** the fix to `MoveToNextStepFormDataComposer` must already be deployed to that
environment, otherwise new tickets keep being affected.

## Run

From `services/api`. The connection string is read from the environment only; do not commit or share it.

```powershell
$env:EZOFIS_TENANT_CONNECTION = '<tenant database connection string>'
```

```powershell
dotnet run --project scripts/repair-inbox-line-copies -- --tenant-id <guid> --workflow-id <guid>
```

Check the output, then apply with a new backup file **outside the repository**:

```powershell
dotnet run --project scripts/repair-inbox-line-copies -- --tenant-id <guid> --workflow-id <guid> --apply --backup <path>
```

| Option | Meaning |
|---|---|
| `--tenant-id`, `--workflow-id` | Required. The run stops if the workflow does not belong to the tenant. |
| `--line-table <jsonId>` | The line-item table, if it is not named "Line Item" or "Line Items". |
| `--apply` | Write the changes. Without it the database session is read-only. |
| `--backup <file>` | Required with `--apply`. Must not exist yet. |

## What it changes

A field is repaired (`REPAIR`) only when its rows are the same as the line-item table's rows and none of
its own columns has a value. Only that field of `form_data` changes. The form entry is never written.
Sent and completed rows are history, and receive the form entry's **current** value.

Reported but left alone (`REVIEW`):

- the field mixes line-item cells with other cells (the copy may hold the only record of an edit);
- its line-item cells no longer match the line-item table;
- the form entry is missing, has no matching column, or holds the line items too. The last case can
  happen to a field that is not a table (for example a multi-select) once someone has actioned the ticket.

## Not covered

- The FTL "regenerate quote" path could put raw agent rows (keyed by name, not column id) into a table.
  Those do not match this check and are not reported.
- Anything already produced from a wrong copy, such as generated PDFs or master-form syncs.

## Backup

One JSON line per changed row: `table`, `id` and the old `formData`. It contains tenant data: keep it
somewhere protected and delete it when no longer needed. To undo, set `form_data` back to `formData` for
that `table` and `id`.
