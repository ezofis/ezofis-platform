# Dynamic tables for agents

Status: plan agreed by Seth on 2026-12-10. Phase 1 is being built.

## Agreed

| Table type in Agent Builder | Shared | How it is reused |
|---|---|---|
| Field (what the agent gives back) | No | "Copy from another agent" |
| Lookup (belongs to one agent, versioned with it) | No | "Turn into a Dynamic table" |
| Dynamic (new) | Yes, any number of agents | A table of Settings > Tables, which agents read and write |

A master an agent looks up with `find_record` (the PO master and the vendor master of AP Invoice) can also be a table. It is chosen per
workflow, under "Master data" in the agent step, and saved as `table:<id>` in `recordSources`. Master forms keep working.

The AP setup creates the PO master as a table when the tenant has the AP Invoice agent (otherwise, or when an earlier setup left a PO
Master form, it uses the form). A PO Excel file keeps its order lines on a second sheet; the web joins the sheets before the import
(`poMasterTable.ts`). A push from Sandbox to App takes the table along without its rows.

**Form fields.** A field can take its choices or value from a table: `masterFormId` holds `table:<id>` and `masterFormColumn` a column key.
The form endpoints (`GET /api/form/{id}`, `entry/all`, `entry/by-column`) answer for a table as they do for a master form, so web, portal
and mobile share one way to read both. They are read only, and leave out columns that hold a list of rows.
Saving a form records the tables and columns it reads (`workflow.data_table_form_links`). Only someone who may view a table can link it;
people without rights on it read only the columns that forms use. The links also drive "used by", the push from Sandbox, and the refresh
of open requests when rows change.

**Moving off the old AP Agent.** The old AP step has a "Move to AP Invoice agent" button. It copies the PO master form into a table
(`poFormToTable.ts`), points the step at the table, and leaves the form as it is. All rows are copied or none. The agent step and the form
builder offer only tables now; a master form that a step or field already uses stays listed there. AP setup always creates the AP Invoice
step, and QuickBooks and SAP are no longer offered for purchase orders. Old steps keep running until the old agent is removed.

**Missing POs in a sandbox.** In a sandbox, AP Invoice adds a PO it did not find to the step's PO table, from the invoice (`add_record`). The
API saves the row after a run that passed, only in a sandbox and only in a table the step reads as a master. Other workspaces never get it.

**GL coding.** An AP step may also choose a GL master (a chart of accounts in a table). AP Invoice then searches it by words
(`search_records`) and gives every invoice line a GL account that is in the table. It does not change the decision.

**3-way matching.** An AP step may also choose a goods receipt master. AP Invoice then compares what is billed with what was received for the
PO. Billing more than was received, or no receipt, lowers Matched to Partially Matched.

**Matter validation.** An AP step may also choose a matter master (a law firm's client cases). AP Invoice checks the matter number on the
invoice. A matter that is not in the table, or is closed, lowers Matched to Partially Matched.

## What exists today

- Settings > Tables (`workflow.data_tables`, `data_table_rows`, `data_table_access`; `DataTableService`) already has columns, per-user and per-role rights, and sync from file and business sources.
- Rows of a synced table can't be added or edited by hand. Agents follow the same rule.
- Agents can't see these tables. Their own tables are stored per agent.

## How a Dynamic table behaves

- The agent's definition holds only the link (table id) and what the agent may do. Rows are never copied into the agent.
- A change to the rows reaches every linked agent at once, with no publish and no evaluation. The screen says so when the table is added.
- Changing the link or the rights is an agent change: draft, evaluation and publish as usual.
- A renamed column or deleted table makes readiness report a problem. A run fails with a clear reason and never guesses.
- Each run records which rows it read.

## Writing

An agent asks for changes during a run. The platform applies them, through the same service and validation as a person's edit.

Rules (agreed 2026-12-10):

1. **Add and update only.** An agent never deletes rows.
2. **Off by default.** Someone who manages the table allows each agent to write, in Settings > Tables.
3. **Only after a good run.** Changes are applied when a published agent finishes and its checks pass. A run sent to a person for review applies them when it is approved.
4. **Never from Try it or evaluation.** These show what would change.
5. **A key column is required to write.** Update finds the row by its key; add is refused when the key already exists.
6. **Optional approval.** Per agent and table, "a person approves changes" holds them until approved.
7. **History.** Every change keeps the agent, run, old and new values, and can be undone. If a person changed the row in between, the agent's change is not applied and the run says so.
8. **Limits.** A cap on changes per run.
9. **Chat agents write too.** Nothing is written during the conversation. Changes are applied when the person submits the form they have reviewed. If chat is later opened to anonymous website visitors, their changes always need approval.

A chat agent is known by `kind: chat` in its definition, set when it is created (Start from blank > Chat agent, or the Request assistant template).

Synced tables are read-only for agents.

## Phases

Each phase is its own pull request and is useful alone.

1. **Read.** "Dynamic" in New table: choose an existing table or create one in Settings > Tables. Search works as for Lookup. Where-used on the table lists the agents, and deleting a linked table is refused.
2. **Reuse.** "Turn into a Dynamic table" on a Lookup, and "Copy from another agent" for field tables.
3. **Write.** The rules above, starting with workflow runs.

## Decided

- Approval is off by default.
- SLA tables drive workflow deadlines: agents may read them and not write them.
