# Agent tables: field list, Tables module, and agents writing data

Status: **proposal, direction agreed 2026-12-09**. Part A (the Fields table) is built; the rest is not.

Agreed: the Fields table replaces the Output fields tab; tables are shared between agents (many to many); agent writes are off by default and need approval. An edit to a shared table goes live for every agent at once, after a "Used by" warning, and can be rolled back.

## What we want

1. People manage an agent's fields as rows in a table, not on a separate "Output fields" screen.
2. One place to see and manage the tables of all agents.
3. Agents that add and update table data, not only look it up.

## What exists today

| Area | Today |
|---|---|
| Fields an agent returns | Typed fields in the agent definition, edited on the Output fields tab. Headlines, checks and workflow mapping rely on them. |
| Tables | Each table belongs to **one agent**. Every save is a new revision, with history, compare, roll back, and a draft/publish step when the evaluation gate is on. |
| Agent access to tables | **Read only.** No tool lets an agent add or change a row. |

## Part A: the Fields table

**Idea:** the Tables tab lists a table called **Fields** among the agent's tables, and opens it like any other. Each table has a type: Fields, Lookup, Option rules, and later an active table that agents write to. Fields replaces the Output fields tab.

| Column | Meaning | Editable |
|---|---|---|
| Field | Name, for example `invoice.due_date` | Yes; a rename takes the headline, routing, checks and instruction text with it |
| Type | Text, number, whole number, yes/no | Yes, unless locked |
| What to put here | Instruction to the agent for this field | Yes |
| Used by | Why a row is locked, for example "headline" or a check id | No |

- **One source.** The table is a view of the definition's output fields, not a second copy. There is nothing to keep in step.
- **More than one.** "Fields" holds the top-level fields; each other field table is a group of the output (`invoice.number`). New table > Field adds a group; a group with no field left is removed. A group is one record, not a list of rows.
- **A table like any other.** A field table is listed only when it has rows, and can be removed unless a row is in use by the headline, routing or a check.
- **Sheet controls.** All editable tables have gridlines, a + on the line to add a row or column, an x on the row under the pointer, and tick boxes to delete several rows.
- **Row order** is kept on the group (`x-order`), because the database does not keep JSON key order.
- **Edited in place.** The table opens inside the Tables card and under Instructions, and saves to the draft as you go.
- **The description is the instruction.** The agent gets each field's description with its output contract, so built-in instructions do not repeat the field list.
- **Not updated by a rename:** workflow form mapping and saved test cases still use the old name; the screen says so.
- **Same safety as now.** Locked rows cannot be removed or change type. A change goes to a draft and is published, with tests if the gate is on.
- **Agents cannot write it.** It is part of the definition, so table writing (Part C) never reaches it.
- **Form mapping stays in the workflow step**, because each workflow can have a different form.
- Lists and fixed choices stay as they are (not edited here).
- The template's "Extra details" paragraph and "Other details" output become unnecessary: add a row instead. Remove them only after old and new Document Preparation have been compared.

Size: small. It reuses the logic behind the Output fields tab; the work is mainly the screen.

## Part B: shared tables and the Tables module

**Many to many:** one table can be used by several agents, and one agent can use several tables. The second already works; the first does not, because a table is stored under one agent (`agent_id`) and **is deleted with it**.

**How it would work**

- A table belongs to the **tenant**. It has a unique name and its own history.
- Each agent has a list of the tables it uses, each with **Read** or **Read and change** access.
- The Fields table stays private to its agent. It is setup, not business data.
- A **Tables** menu lists every table: name, rows, which agents use it, last change and who made it. Create, edit, compare and roll back happen there. The agent's Tables tab adds an existing table or creates a new one.

**What sharing changes**

| Risk | Rule |
|---|---|
| One edit affects several agents | Show "Used by 3 agents" before saving, and who they are |
| An agent is deleted | The table stays; only its link is removed |
| A table still in use is deleted | Refused until no agent uses it |
| An edit breaks an agent's checks or column use | Renaming or removing a column in use is refused |
| Evaluation gate | A data edit goes live for every agent. Agents with the gate on show their tests as out of date until re-run |
| Who may edit | A separate permission for tables, not only "can edit this agent" |

**Moving existing tables:** each becomes a tenant table linked to its current agent. Where two agents hold tables with the same name, keep both (add the agent name) and let a person merge them. Nothing is merged automatically.

Rule sets and uploaded documents are stored the same way. They are not part of this change.

## Part C: agents writing to tables

Documents an agent reads come from outside the company, so a document could try to get wrong data written. The defaults are therefore strict.

**One tool: change table rows** (add, or update by key). No delete in the first version.

| Control | Proposal |
|---|---|
| Per table | **Off** (default), **Needs approval**, or **Automatic** |
| Which columns | Only the columns ticked as writable; never the key of an existing row |
| How much | A row limit for each run |
| Checks | Column types are enforced; a bad row is refused with a message the agent can act on |
| Record | Each change keeps the run, request, agent and approver |
| Undo | Roll back, as for any revision |
| Testing | Try it and evaluations show the proposed rows and **write nothing** |
| Approval | A person sees old and new values and accepts or rejects each row |

**To settle in the build design:**

- Today a save creates a new revision of the whole table (up to 20,000 rows). Frequent agent writes need a lighter row-level history.
- With the evaluation gate on, edits wait as a draft. Business data written during a run probably should not wait for an evaluation.
- Two runs writing at the same time must not lose each other's rows.

## Order of work

1. **Part A**, on its own.
2. **Part B**: shared storage and migration first, then the Tables menu. Sharing comes before writing, so writing is built once.
3. **Part C** with "Needs approval" only. Add "Automatic" after it has been used for a while.

## Decisions needed

1. Which table would an agent write to first? A real example will shape Part C.
