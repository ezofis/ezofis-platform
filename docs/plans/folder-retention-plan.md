# Folder Retention: implementation plan

Status: **plan for review, no feature code written.** Branch `feature/folder-retention`, cut from `main` at `7b5d9dc` on 14 Nov 2026.
Inputs: `Folder Retention Guide.html` (plain-language guide) and `Folder Retention Plan.html` (technical plan from a read on 11 Nov 2026). Every claim in the Plan file was checked against `main` at `7b5d9dc`. Section 1 lists where they differ.

Decisions already confirmed: Archive = hide (a timestamp column, unhide possible). No Action = do nothing. Folders are identified by repository id. No subfolders. First matching rule wins. Daily sweep per tenant inside the API (SLA-timer pattern), off and dry-run by default. Permanent delete always needs admin approval. Restored items become exempt.

---

## 1. Where the repo differs from the Plan file

| Plan file says | What `main` actually has | Effect on the plan |
|---|---|---|
| Retention screens are in `FolderSecurity.tsx` | The list is `Folders/FolderRetention.tsx` and the 3-step wizard is `Folders/FolderRetentionPolicyWizard.tsx` (steps: *Policy Details*, *Define Rule*, *Review & Apply*). `FolderSecurity.tsx` only holds the state (`useState(() => seedPolicies(folderName))`, lines 103–145) and shows the tab "Retention Policy". | Change all three files, not only `FolderSecurity.tsx`. |
| `RetentionAction` / `ACTION_OPTIONS` have 3 actions | Correct: `'archive' \| 'soft_delete' \| 'permanent_delete'`, no `no_action`. The Archive description says "Move matched documents out of active storage into the archive", which is the wrong meaning now. | Add `no_action` first, and rewrite the Archive and Soft Delete text (Archive = hide). |
| Conditions use *is / is not / contains* (simulator) | The real UI has 5 operators: `equals`, `not_equals`, `contains`, `greater_than`, `less_than`. The Status options are hard-coded `Draft/Active/Expired/Terminated`. | The API accepts the 5 operators. `greater_than`/`less_than` only for number and date fields. Status values come from the folder's real statuses. |
| — | The wizard's "AI suggest" is a `setTimeout` with fixed values (`generateRuleWithAi`, `SUGGESTED_TRIGGER_BY_ACTION`). There is no AI call. The list subtitle says "AI-assisted lifecycle rules". The table's Status column is always "Active". | Open decision D9. The Status column must show enabled/disabled. |
| Trigger dates are fields on the document: Effective, Expiry/Due, Last activity | **None of these is a column on items.** Item tables have only system columns (`created_at_utc`, `modified_at_utc`, …) plus the folder's own custom fields (`repository."RepositoryFields"`, typed `date` when DATE/DATETIME). "Effective date" and "Expiry date" exist only if a folder defines such a field, under any name. There is no last-activity column. `activity_on` is in the reserved-name map but is not in the items DDL. | A policy stores a **real date source**, not a fixed key: `system:uploaded` (`created_at_utc`), `system:last_activity` (computed, §4.2), or `field:<RepositoryFieldId>` for one of the folder's date fields. The wizard lists the folder's date fields and suggests one by name ("Effective…", "Expiry…", "Due…"). |
| Conditions: Status, Owner, Document type are on items | **Status:** `items.status` holds the indexing status (e.g. `Active`, `Uploaded`). The status users see comes from the workflow (`RepositoryItemWorkflowStatusEnricher`). `RepositoryItemFilterHelper.ApplyDisplayStatusFilter` already matches both, so reuse it. **Owner:** there is no owner field; the nearest is `created_by` (uuid). **Document type:** not a system column; it is a custom field in some folders, and `file_type` holds the MIME type. | Status → `ApplyDisplayStatusFilter`. Owner → `created_by`, chosen with a user picker (D6). Document type → a chosen folder field, or `file_type`. Any other folder field may also be a condition. |
| `RepositoryFieldAliases` maps metadata fields | It is only a name sanitiser (`Canonicalize` → `SanitizeColumnName`). The real field resolution is in `RepositoryItemFilterHelper` (`BuildFilterableColumns`, `TryResolveFilterColumn`, `ApplyEqualityFilters`) and `RepositoryItemTableColumns`. | Build conditions with `RepositoryItemFilterHelper` and `RepositorySqlHelper.ColumnRef`. |
| Tenant schema through `RepositorySchemaService` | Correct. It runs the embedded `scripts/postgres/CreateRepositorySchema.sql` once per tenant per process from `RepositorySchemaEnsuringMiddleware`, on **any** `/api/repositories*` call. **Item tables are not in that script.** Each folder has its own tables `repository.items_<8hex>`, `items_<8hex>_stage` and `items_<8hex>_history`, made by `StaticRepositoryProvisioner` (`BuildItemsTableScript`, `EnsureRepositoryTablesAsync`). | Item columns need their own "ensure" step per items table (pattern: `RepositoryItemVersionResolver.EnsureFileVersionColumnAsync`). Retention tables go in **their own** script, not the base script (see risk R1). |
| SQL precedent in `scripts/postgres/` | `Alter-Repository-Items-FileVersion.sql` loops over `'Items\_%'` and adds `"FileVersion"`. Real tables are lower-case `items_…` with snake_case `file_version`, so that script would do nothing today. | Do not copy it as it is. The new all-tenants script must use `items\_________` (exactly 8 hex) and snake_case. |
| — | **History trigger:** every items table has `AFTER UPDATE OR DELETE` → `fn_items_<x>_history`, which copies the OLD row into `items_<x>_history` with an explicit column list (`ReservedItemColumnsOrdered` + custom columns). | (a) Adding columns does not break the trigger. (b) Every archive or trash UPDATE writes a history row (fine). (c) **A permanent DELETE leaves a full copy of the row, OCR text included, in `_history`.** The purge must also delete the history rows (§5.4). |
| `WorkflowSlaBackgroundService`: PeriodicTimer, tenant loop, SKIP LOCKED | Correct, plus one change from 13 Nov: tenant connections are opened **without pooling** (`ForSlaPass`) so a pass does not fill the server's connections. Tenants come from `CatalogDbContext.Tenants.Where(IsActive)`, with one scope per tenant, `ITenantConnectionProvider.SetConnectionString`, and `JobExecutionContext.Set(tenantId, SystemUserId)`. | Copy all of this, including the unpooled connection. |
| "default false, exactly like `WorkflowSla:Enabled`" | **Wrong.** `WorkflowSla:Enabled` defaults to **true** (`GetValue(..., true)`), and `IntervalSeconds` defaults to 60. | `Retention:Enabled` must default to **false** explicitly. It is not "like" SLA. |
| Registration in `RepositoryInfrastructureServiceCollectionExtensions` | That works: it takes `IConfiguration` and the project already references Catalog and MultiTenancy. It does **not** reference `Microsoft.Extensions.Hosting.Abstractions` yet. | Add that package reference (10.0.14). |
| Soft delete: `DELETE /api/repositories/{id}/items/{itemId}` → `SoftDeleteItemAsync` sets `is_deleted` | Correct (`RepositoriesController.cs:1066`, `RepositoryItemQueryService.cs:457`). It checks `RepositorySecurityPermissions.Delete` through `EnsureItemAccessAsync`. It keeps the row and the blob, records no time, and **there is no restore endpoint** for items (form entries have one in `FormController`). | Add a trash timestamp, plus restore and unhide endpoints. |
| "Nothing removes the row and file" | There is a blob delete: `IRepositoryFileStorage.DeleteAsync` (router → `EzofisBlobRepositoryFileStorage.DeleteIfExistsAsync` or local), used today for stage cleanup (`ArchiveStageItemJob`, `RepositoryUploadIndexService:757`). It works only for provider `EZOFIS`; any other provider throws `NotSupportedException`. Nothing deletes item rows. | Reuse `DeleteAsync`. Skip and log items on other storage providers. |
| Lists and search filter `is_deleted` | Correct, but **there is no single filter**: about 15 SQL sites in the Repository module write `is_deleted = false` themselves (§6). Shares to outside people are stored in the **catalog** DB (`catalog.RepositoryItemShares`) and read by `RepositoryCrossTenantItemReader`. The agents (chat/search/AP) read items only through API endpoints (`ezofis_client.py` → `/repositories/{id}/items`, `/items/query`, `/facets`). There is no separate search index of repository items. The top-bar search in the web app is a mock (`mockSearch.ts`). | Hiding items = one shared predicate helper applied at every site, including share preview. No index to clean. |
| ActivityLog module for the audit | `IActivityLogWriter` logs **HTTP requests** only (method, path, status, duration). `IEventLogWriter` (Event logs: title/type/category/severity) is also filled from middleware. Neither fits per-item retention history. | Add a `RetentionAudit` table. Optionally mirror one Event-log line per run. |
| Owner notices | No notification service in Repository. In-app notices are rows in `dbo.notification` (Workflow module, `FormMasterFileNotificationStore`, with legacy int user ids), read by `NotificationsController`. Email goes through the SLA outbox (`WorkflowSlaOutboxSender`, tenant SMTP). | Phase 1: in-app notice through a small interface in Repository.Application, implemented in the Api layer by the Workflow notification store, one digest per owner per run. Email later (D7). |
| `RepositorySecurityPermissions` (incl. Delete) | Correct. Folder-security writes are `[Authorize(Policy = AuthorizationPolicies.Admin)]`. There is no "folder admin" role, although the Guide says "Folder admins" approve deletions. | Retention config and approvals use `AuthorizationPolicies.Admin` (tenant admin). Folder admins = D5. |
| "The Repository module has no test project" | True, but `tests/Api.Tests` references the Api project (and so Repository) and already tests Repository code (`RepositoryPiiFieldRulesTests`, `RepositoryTicketTimelineColumnsTests`). Postgres tests there are opt-in through the `AB_TEST_PG` env var. CI's `api` job has **no Postgres**, so those tests skip in CI. | Either add `tests/Repository.Infrastructure.Tests` (as the Plan says) or put the tests in `Api.Tests`. Pure tests run in CI; SQL tests are opt-in (D10). |
| Folder Configuration passes `repositoryId` | Correct: `DmsSettings.tsx:2219` renders `<FolderSecurity folderName={securityRepository.name} repositoryId={securityRepository.id} …>`. Folder-security calls live in `src/api/v6/folder/security.ts`. | The retention API goes in `src/api/v6/folder/retention.ts` next to it. |
| "No subfolders" | The schema does have `repository."Folders"` (ParentId) and `items.folder_id`, used by upload path resolution (`RepositoryFolderService.ResolveOrCreateFolderPathAsync`). The browse tree is built from fields. | A policy scoped by `repository_id` covers every `folder_id`. Store a nullable `FolderId` now so subfolder rules can come later without a migration. |
| — | The word "Archive" is already used: stage rows get `stage_status='Archived'` when promoted to items (`ArchiveStageItemJob`), and there are `upload-archive` and `WorkflowAttachmentArchiveService`. | Name the new column `archived_at_utc` and say "Hide" in the UI, so it is not mixed up with the stage "Archived" (D11). |
| — | Versions are separate item rows (`file_version` with the same file name). | Retention judges each version row on its own (D12). |
| — | `TimeProvider.System` is registered as a singleton (`Program.cs:126`). | Inject `TimeProvider` so tests can fix "today". |
| — | Simulator vs mock age test: the simulator matches when age **>** N, the mock `matchesPolicy` when age **≥** N. | Use "older than N" = age > N (D3). |
| — | The two HTML files conflict on Permanent Delete: the build steps say "only approved items past the 30-day trash period", while the simulator and the Guide remove the item at once after approval. The Plan's trash purge also removes trashed items without approval. | D2. |

---

## 2. Step 1: Data model and SQL

### 2.1 Tenant tables (schema `repository`, PascalCase quoted like the rest of the schema)

New file `services/api/scripts/postgres/CreateRetentionSchema.sql`, embedded in `Repository.Infrastructure.csproj` (same `<EmbeddedResource … Link=…>` pattern as `CreateRepositorySchema.sql`). It is idempotent (`CREATE TABLE/INDEX IF NOT EXISTS`).

```sql
CREATE TABLE IF NOT EXISTS repository."RetentionPolicies" (
  "Id" uuid PRIMARY KEY,
  "TenantId" uuid NOT NULL,
  "RepositoryId" uuid NOT NULL REFERENCES repository."Repositories"("Id"),
  "FolderId" uuid NULL,                         -- reserved for subfolders, always NULL in v1
  "Name" varchar(200) NOT NULL,
  "Description" text NULL,
  "TriggerSource" varchar(80) NOT NULL,         -- 'system:uploaded' | 'system:last_activity' | 'field:<uuid>'
  "DurationValue" integer NOT NULL CHECK ("DurationValue" > 0),
  "DurationUnit" varchar(8) NOT NULL CHECK ("DurationUnit" IN ('days','months','years')),
  "Action" varchar(24) NOT NULL CHECK ("Action" IN ('no_action','archive','soft_delete','permanent_delete')),
  "MatchType" varchar(4) NOT NULL DEFAULT 'all' CHECK ("MatchType" IN ('all','any')),
  "ConditionsJson" jsonb NOT NULL DEFAULT '[]',  -- [{field, op, value}]
  "RequireApproval" boolean NOT NULL DEFAULT true,  -- always treated as true for permanent_delete
  "NotifyOwner" boolean NOT NULL DEFAULT false,
  "IsEnabled" boolean NOT NULL DEFAULT true,
  "SortOrder" integer NOT NULL,
  "AiGenerated" boolean NOT NULL DEFAULT false,
  "CreatedBy" uuid NULL, "CreatedAtUtc" timestamptz NOT NULL DEFAULT now(),
  "ModifiedBy" uuid NULL, "ModifiedAtUtc" timestamptz NULL,
  "IsDeleted" boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS "IX_RetentionPolicies_Repo" ON repository."RetentionPolicies" ("TenantId","RepositoryId","IsDeleted","SortOrder");

CREATE TABLE IF NOT EXISTS repository."RetentionApprovals" (
  "Id" uuid PRIMARY KEY,
  "TenantId" uuid NOT NULL, "RepositoryId" uuid NOT NULL, "ItemId" uuid NOT NULL,
  "PolicyId" uuid NOT NULL, "Action" varchar(24) NOT NULL,
  "Status" varchar(16) NOT NULL DEFAULT 'pending',  -- pending | approved | rejected | done | cancelled | failed
  "RunId" uuid NULL, "RequestedAtUtc" timestamptz NOT NULL DEFAULT now(),
  "DecidedBy" uuid NULL, "DecidedAtUtc" timestamptz NULL, "DecisionNote" text NULL,
  "Attempts" integer NOT NULL DEFAULT 0, "LastError" text NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "UX_RetentionApprovals_OpenPerItem"
  ON repository."RetentionApprovals" ("RepositoryId","ItemId") WHERE "Status" IN ('pending','approved');
CREATE INDEX IF NOT EXISTS "IX_RetentionApprovals_Queue" ON repository."RetentionApprovals" ("TenantId","Status","RequestedAtUtc");

CREATE TABLE IF NOT EXISTS repository."RetentionAudit" (       -- append-only, never purged with the item
  "Id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "TenantId" uuid NOT NULL, "RepositoryId" uuid NOT NULL, "ItemId" uuid NULL,
  "ItemName" varchar(512) NULL,                 -- snapshot, so the entry still reads after a purge
  "PolicyId" uuid NULL, "PolicyName" varchar(200) NULL, "RunId" uuid NULL,
  "Event" varchar(40) NOT NULL,                 -- hidden | unhidden | trashed | restored | purged | queued | approved | rejected
                                                -- | hold_on | hold_off | skipped_hold | dry_run_match | failed | policy_created | policy_changed | policy_deleted
  "ActorUserId" uuid NULL, "ActorKind" varchar(16) NOT NULL, -- 'user' | 'system'
  "DryRun" boolean NOT NULL DEFAULT false,
  "DetailsJson" jsonb NULL,                     -- trigger date, age, matched conditions, error
  "CreatedAtUtc" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "IX_RetentionAudit_Repo" ON repository."RetentionAudit" ("TenantId","RepositoryId","CreatedAtUtc" DESC);
CREATE INDEX IF NOT EXISTS "IX_RetentionAudit_Item" ON repository."RetentionAudit" ("TenantId","ItemId");

CREATE TABLE IF NOT EXISTS repository."RetentionRuns" (
  "Id" uuid PRIMARY KEY,
  "TenantId" uuid NOT NULL, "RunDate" date NOT NULL, "Kind" varchar(8) NOT NULL, -- 'sweep' | 'purge'
  "DryRun" boolean NOT NULL, "Status" varchar(12) NOT NULL,                     -- running | done | failed
  "ClaimedBy" varchar(200) NOT NULL,             -- machine name + process id
  "StartedAtUtc" timestamptz NOT NULL DEFAULT now(), "FinishedAtUtc" timestamptz NULL,
  "CountsJson" jsonb NULL, "Error" text NULL,
  CONSTRAINT "UX_RetentionRuns_Day" UNIQUE ("TenantId","RunDate","Kind")
);
```

### 2.2 Item columns (per `repository.items_<8hex>` table)

| Column | Type | Set by |
|---|---|---|
| `archived_at_utc` | `timestamptz NULL` | Hide (retention or admin). Lists skip rows where it is not null. |
| `deleted_at_utc` | `timestamptz NULL` | Soft delete (retention and, per D1, manual). Starts the 30-day bin clock. |
| `purge_after_utc` | `timestamptz NULL` | Retention soft delete (`deleted_at_utc + 30 days`) or an approved permanent delete. Only rows with this set are ever purged. Existing manual deletes stay as they are. |
| `legal_hold` | `boolean NOT NULL DEFAULT false` | Admin switch. |
| `retention_exempt` | `boolean NOT NULL DEFAULT false` | Restore, unhide, or approval rejected. |

- All are `ADD COLUMN IF NOT EXISTS` with a constant default or NULL, which is a metadata-only change on Postgres 11+ (no table rewrite). It still takes a short `ACCESS EXCLUSIVE` lock on that table.
- New `Repository.Infrastructure/RepositoryRetentionColumns.cs` → `EnsureAsync(connection, itemsTable)`. It checks `information_schema.columns` first, as `EnsureFileVersionColumnAsync` does. It is called **only** from retention code paths: policy save for that repository, the sweep and purge before they touch a table, and the hold/restore/unhide endpoints. It is **not** called from list, read or upload paths (see R1).
- `StaticRepositoryProvisioner.BuildItemsTableScript`: new folders get the five columns in the CREATE, plus a partial index `CREATE INDEX … ON items_x (repository_id) WHERE archived_at_utc IS NOT NULL OR purge_after_utc IS NOT NULL`.
- Add the names to `RepositorySqlHelper.ReservedItemColumns` and `ReservedColumnDdlNames` (so no custom field can take the name) and to the protected list in `RepositoryItemMetadataUpdateHelper` (so `PATCH …/metadata` cannot write them). Leave them **out of** `ReservedItemColumnsOrdered`, so the history trigger and history table stay as they are (D13).
- New `services/api/scripts/postgres/Alter-Repository-Items-Retention.sql`: an all-tables DO block for manual or ops use (pattern of the FileVersion script, with the name pattern fixed: `table_name ~ '^items_[0-9a-f]{8}$'`). **Not** run automatically.

### 2.3 Where the schema is applied
- New `IRetentionSchemaService` / `RetentionSchemaService` (same shape as `RepositorySchemaService`), called from `RetentionService` and the sweep with a per-process `ConcurrentDictionary<Guid, byte>` cache, through `TenantSchemaEnsureHelper` like the other middlewares. **There is no new middleware**, so ordinary repository traffic never creates retention tables.
- Done when: a fresh tenant and an existing one both get the tables on their first retention call, a second call does nothing, and a folder without the columns still lists normally.

---

## 3. Step 2: Policy API

New `services/api/src/Api/Controllers/RetentionController.cs`: `sealed`, `[ApiController]`, `[Authorize(Policy = AuthorizationPolicies.TenantUser)]`, constructor injection, `RequireTenantId()` like `RepositoriesController`, errors as `{ "error": "…" }`, and `NotFound` for "not found" `InvalidOperationException`s, following the existing controller.

| Method + route | Auth | Purpose |
|---|---|---|
| `GET /api/repositories/{id}/retention/policies` | Admin | List in `SortOrder`, with `lastRun` info |
| `POST /api/repositories/{id}/retention/policies` | Admin | Create (validated, §3.1); audit `policy_created` |
| `PUT /api/repositories/{id}/retention/policies/{policyId}` | Admin | Update; audit `policy_changed` with a diff |
| `PATCH /api/repositories/{id}/retention/policies/{policyId}/enabled` | Admin | `{ isEnabled }` |
| `PUT /api/repositories/{id}/retention/policies/order` | Admin | `{ policyIds: [] }` → rewrites `SortOrder` |
| `DELETE /api/repositories/{id}/retention/policies/{policyId}` | Admin | Soft delete; cancels its pending approvals |
| `GET /api/repositories/{id}/retention/trigger-sources` | Admin | System sources plus the folder's date fields (id, name, suggested role) and condition fields (status values, users, field list) |
| `POST /api/repositories/{id}/retention/preview` | Admin | Body = an unsaved policy, or `{ policyId }`, or `{}` (all enabled policies). Returns the matched items, which policy claimed each, and the outcome (`would_apply`, `needs_approval`, `held`, `shielded_by_no_action`). It uses **the same evaluator as the sweep**. Capped (`limit` ≤ 500, plus a total count). |
| `GET /api/repositories/{id}/retention/audit?itemId=&page=` | Admin | Audit list |
| `GET /api/retention/approvals?status=pending&repositoryId=` | Admin | Cross-folder approval queue |
| `POST /api/retention/approvals/{approvalId}/approve` / `…/reject` | Admin | Body `{ note }`. Reject → item `retention_exempt = true` (simulator behaviour) |
| `POST /api/retention/approvals/bulk` | Admin | `{ ids, decision, note }` |
| `PUT /api/repositories/{id}/items/{itemId}/legal-hold` | Admin | `{ on, reason }`; audit `hold_on`/`hold_off`; cancels an open approval |
| `GET /api/repositories/{id}/retention/hidden-and-trash?kind=hidden\|trash` | Admin | Items hidden or in the bin, with days left |
| `POST /api/repositories/{id}/items/{itemId}/unhide` | Admin | Clear `archived_at_utc`, set exempt |
| `POST /api/repositories/{id}/items/{itemId}/restore` | Admin | `is_deleted=false`, clear `deleted_at_utc`/`purge_after_utc`, set exempt |
| `POST /api/retention/run` | Admin, only if `Retention:AllowManualRun` | Runs the tenant's sweep now in dry-run (or real, if the options allow). For nonprod checks. |

Routes stay under `/api/repositories/...` where they are per folder, so the gateway, nginx and the existing `/api/repositories` route guards apply. The cross-folder queue lives under `/api/retention/...`. Check `ServiceRouteContractTests` and `ServiceRouteGuardTests` in `Api.Tests` for new route rules.

DTOs (Repository.Application/Contracts/RetentionContracts.cs):
```csharp
public static class RetentionActions { public const string NoAction="no_action", Archive="archive", SoftDelete="soft_delete", PermanentDelete="permanent_delete"; }
public sealed record RetentionConditionDto(string Field, string Op, string Value);
public sealed record RetentionPolicyDto(Guid Id, Guid RepositoryId, string Name, string? Description, string TriggerSource,
    int DurationValue, string DurationUnit, string Action, string MatchType, IReadOnlyList<RetentionConditionDto> Conditions,
    bool RequireApproval, bool NotifyOwner, bool IsEnabled, int SortOrder, bool AiGenerated, DateTime CreatedAtUtc, DateTime? ModifiedAtUtc);
public sealed record RetentionPolicyUpsertRequest(string Name, string? Description, string TriggerSource, int DurationValue,
    string DurationUnit, string Action, string MatchType, IReadOnlyList<RetentionConditionDto> Conditions,
    bool RequireApproval, bool NotifyOwner, bool IsEnabled = true, bool AiGenerated = false);
public sealed record RetentionPreviewRow(Guid ItemId, string FileName, Guid PolicyId, string PolicyName, string Action,
    string Outcome, DateTime? TriggerDate, int AgeDays);
public sealed record RetentionPreviewResult(int Total, IReadOnlyList<RetentionPreviewRow> Rows, DateOnly EvaluatedOn);
public sealed record RetentionApprovalDto(...); public sealed record RetentionAuditEntryDto(...); public sealed record RetentionRunDto(...);
```
Interfaces: `IRetentionPolicyService`, `IRetentionPreviewService`, `IRetentionApprovalService`, `IRetentionItemStateService` (hold/unhide/restore), all in `Repository.Application/Contracts/IRetentionServices.cs`, implemented in `Repository.Infrastructure/Services/Retention/*` and registered in `AddRepositoryInfrastructure`.

### 3.1 Validation (server side, also shown in the wizard)
- Name 1–200 chars, unique per folder (among not-deleted policies).
- `DurationValue` 1–3650 days (or the same in months/years).
- `TriggerSource` resolves to a system source or a `date`/`datetime` field of **this** repository.
- Each condition field resolves through `RepositoryItemFilterHelper.TryResolveFilterColumn`. `op` is one of the 5. `greater_than`/`less_than` only on number or date columns. The value is non-empty.
- `permanent_delete` → `RequireApproval` forced to true. `no_action` → `RequireApproval`/`NotifyOwner` forced to false.
- Done when: Swagger shows the endpoints, a policy survives an API restart, and a non-admin gets 403.

---

## 4. Step 3: Evaluator (one piece of code for the preview and the sweep)

`Repository.Infrastructure/Services/Retention/RetentionEvaluator.cs`, plus a pure `RetentionSqlBuilder.cs` (no I/O, unit-testable).

### 4.1 Rules
1. Scope: `repository_id = @RepositoryId` (and later `folder_id`).
2. Base filter (always): `is_deleted = false AND archived_at_utc IS NULL AND retention_exempt = false`, and no open approval (`NOT EXISTS (… RetentionApprovals WHERE ItemId = i.id AND Status IN ('pending','approved'))`).
3. Legal hold: held items **are** still matched and claimed (so a held item is not caught by a later rule). The outcome is `held`. The sweep skips them, counts them in the run summary, and writes `skipped_hold` to the audit **once per item per policy**, not every day (D8).
4. Trigger: `trigger_date < @Today - thresholdDays` (strictly older). thresholdDays = value × {1, 30, 365}. `@Today` = UTC date from `TimeProvider`. A NULL trigger date never matches.
5. Conditions: `all` → AND, `any` → OR. Empty list → the trigger alone decides. Text comparisons are trimmed and case-insensitive. `contains` uses `ILIKE` with escaped `%`/`_`. Status uses `ApplyDisplayStatusFilter`, which also matches the workflow display status through `workflow_instance_id`. Owner = `created_by = @UserId` (or the user's email resolved to an id).
6. First match wins, in one SQL statement per repository:
   ```sql
   SELECT i.id, i.file_name, i.created_by, i.legal_hold, <trigger exprs>,
          CASE WHEN (<p1 trigger> AND <p1 conds>) THEN 0
               WHEN (<p2 trigger> AND <p2 conds>) THEN 1 … END AS policy_idx
   FROM repository.items_x i
   WHERE <base> AND ((<p1>) OR (<p2>) …)
   ORDER BY i.id
   LIMIT @BatchSize
   ```
   Policies in `SortOrder`, enabled only. A `no_action` policy takes part (it shields documents) unless D4 decides otherwise, in which case it is left out of the CASE.
7. Every value is a parameter, and every column goes through `ColumnRef` after resolution against `RepositoryItemTableColumns`. No user text is ever put into the SQL.

### 4.2 Last activity date
`GREATEST(i.created_at_utc, COALESCE(i.modified_at_utc, i.created_at_utc), (SELECT MAX("CreatedAtUtc") FROM repository."ItemTimelineEvents" t WHERE t."ItemId" = i.id AND t."RepositoryId" = i.repository_id AND t."IsDeleted" = false))`. The index `IX_ItemTimelineEvents_Item` covers it. Note that `modified_at_utc` also changes on system writes (such as OCR updates and soft delete), so "last activity" is "last change of any kind". D14.

---

## 5. Step 4: Actions

All in `Repository.Infrastructure/Services/Retention/RetentionActionExecutor.cs`. Each action is one guarded UPDATE that repeats the base filter, plus `legal_hold = false`. This means two instances or a late hold cannot double-apply. Each action writes an audit row in the same transaction.

| Action | SQL (per batch, `id = ANY(@Ids)`) | Reversible |
|---|---|---|
| No Action | none; counted only (`matched_no_action`); no audit (confirmed) | — |
| Hide (archive) | `SET archived_at_utc = now(), modified_by = @System` | Yes: unhide |
| Soft delete | `SET is_deleted = true, deleted_at_utc = now(), purge_after_utc = now() + interval '@TrashDays days', modified_at_utc = now(), modified_by = @System` (`SoftDeleteItemAsync` is extended to set `deleted_at_utc`) | Yes: restore within 30 days |
| Permanent delete | approval → (D2) either purge directly or soft delete with `purge_after_utc = now()` | No |
| Needs approval | INSERT into `RetentionApprovals` (`ON CONFLICT DO NOTHING` on the open-per-item index); audit `queued` | Reject → exempt |

Dry run: no UPDATE/INSERT on items or approvals. It writes `dry_run_match` audit rows (with `DryRun = true`) and the run summary, so the team can compare candidates.

### 5.4 Purge (the only code that deletes rows)
`RetentionPurgeService`, daily, runs on rows `is_deleted = true AND purge_after_utc <= now() AND legal_hold = false`, in batches. Per item:
1. Checks: storage provider is `EZOFIS` (else `failed: unsupported storage`). Not attached to an open workflow (`workflow_instance_id` with an open instance) and no sign request (`repository."SignRequests"`). Each failed check → skip and audit (D15).
2. Audit `purge_started` with a snapshot (file name, size, policy, approver).
3. Blob: `IRepositoryFileStorage.DeleteAsync(tenantId, file_path, provider)`, but only if no other live row in the items or stage table has the same `file_path`. `DeleteIfExists` is idempotent, so a retry is safe.
4. One transaction: delete the dependants, then the item: `items_x_history` rows `WHERE id = @Id`, run **after** the item DELETE in the same transaction (the DELETE trigger inserts a 'D' copy of the row first, so deleting history last also removes that copy), `ItemMetadataHistory`, `ItemTimelineEvents`, `ItemComments`, `ItemRelatedDocuments` (both directions), `ShareRecipients`, stage rows `promoted_item_id = @Id` (soft or hard per D15), and in the **catalog DB** `catalog.RepositoryItemShares` for this item (a separate connection, done after the tenant transaction commits; idempotent).
5. Audit `purged`. On any error: audit `failed`, set `Attempts`/`LastError` on the approval, and leave it for the next run.
- Before building, confirm which other blobs belong to an item (redacted copies, PDF renditions, thumbnails, OCR output). Search `RepositoryUploadIndexService`, `RepositoryPiiRedaction` and `documentPreview` for paths derived from the item. **Not checked yet.**

### 5.5 Owner notices
`IRetentionOwnerNotifier` (Repository.Application), implemented in `services/api/src/Api/Services/RetentionOwnerNotifier.cs` with the `dbo.notification` insert used by `FormMasterFileNotificationStore` (category `retention`). One digest per owner per run ("3 documents in Contracts were hidden by 'Expired contracts'"). Sent only when the policy has `NotifyOwner` and the run is not dry-run. Owners with no user id or no legacy int id are skipped and counted. "Notify beforehand" (the mock's wording) is D7.

---

## 6. Hiding archived and binned items everywhere

Add `RepositorySqlHelper.VisibleItemPredicate(HashSet<string> tableColumns, string alias = "i")`, which returns `i.is_deleted = false` plus ` AND i.archived_at_utc IS NULL` **only when the column exists**. Old folders need no schema change before this ships. Replace the inline `is_deleted = false` at:

| File:line (main @ 7b5d9dc) | What |
|---|---|
| `Services/RepositoryItemQueryService.cs:81` | item list (`GET …/items`, `POST …/items/query`) |
| `Services/RepositoryItemQueryService.cs:223` | facets |
| `Services/RepositoryItemQueryService.cs:293` | get item, which drives file open/download (decide: 404 for hidden, admins get `?includeHidden=true`) |
| `Services/RepositoryItemQueryService.cs:532` | workflow-id candidates for status filter |
| `Services/RepositoryBrowseService.cs:168` | browse groups (By Supplier, …) |
| `Services/RepositoryRelatedDocumentsService.cs:582` | related documents |
| `Services/RepositoryCrossTenantItemReader.cs:127,159` | **external share preview/OTP**: hidden items must not open by share link |
| `Services/RepositoryAiSummaryService.cs:73,206` | AI summary |
| `Services/RepositorySignRequestService.cs:838` | new sign request on a hidden item → refuse |
| `RepositoryItemWorkflowStatusEnricher.cs:197` | status enrichment |
| `Services/StaticRepositoryProvisioner.cs:1182` | item counts on folder cards |
| Workflow module readers of `ItemsTableName`: `EmailIngestNormalWorkflowStarter`, `FtlAgentPipelineService`, `WorkflowApAgentMoveNextService`, `WorkflowStartBootstrapService` | check each: they mostly read the item they just created, so they likely need no change |
| **Not changed:** `RepositoryItemVersionResolver.cs:57` | the next version number must also count hidden versions |

Agents and the AI search need no change because they call these endpoints. The web top-bar search is a mock. Add a test that greps the Repository module for a raw `is_deleted = false` on items tables outside the helper, so new queries cannot forget it.

---

## 7. Step 5: Background service and options

Files in `Repository.Infrastructure`:
- `Options/RetentionOptions.cs` (section `Retention`)
- `Services/Retention/RetentionBackgroundService.cs` (copy of the SLA service: PeriodicTimer, catalog tenant loop, one scope per tenant, unpooled connection, `JobExecutionContext.Set(tenantId, SystemUserId)`, per-tenant try/catch, `finally Clear()`)
- `Services/Retention/RetentionSweepService.cs` (per tenant: claim run → each repository with enabled policies → evaluate → act → notify → finish run)
- `Services/Retention/RetentionPurgeService.cs`

```csharp
public sealed class RetentionOptions {
    public const string SectionName = "Retention";
    public bool Enabled { get; set; } = false;          // registers the hosted service at all
    public bool DryRun { get; set; } = true;            // true = report only
    public int IntervalSeconds { get; set; } = 3600;    // timer tick (min 60)
    public int RunHourUtc { get; set; } = 2;            // sweep may start once the UTC hour is >= this, once per day
    public int BatchSize { get; set; } = 500;           // items per repository per pass
    public int MaxItemsPerTenantPerRun { get; set; } = 5000;
    public int TrashDays { get; set; } = 30;
    public bool PurgeEnabled { get; set; } = false;     // separate switch for anything that deletes rows/blobs
    public string[] TenantAllowList { get; set; } = []; // empty = all active tenants (only allowed when !Development)
    public bool AllowManualRun { get; set; } = false;
}
```
Registration in `AddRepositoryInfrastructure`:
```csharp
services.Configure<RetentionOptions>(configuration.GetSection(RetentionOptions.SectionName));
if (configuration.GetValue($"{RetentionOptions.SectionName}:Enabled", false))
    services.AddHostedService<RetentionBackgroundService>();
```
Safety rules in code:
- **Run claim:** `INSERT INTO repository."RetentionRuns" (…) VALUES (…) ON CONFLICT ("TenantId","RunDate","Kind") DO NOTHING RETURNING "Id"`. If no row comes back, another instance already did today, so skip. A run stuck in `running` for over 6 hours may be taken over (UPDATE … WHERE Status='running' AND StartedAtUtc < now()-6h).
- Item batches: the guarded UPDATEs (§5) make overlap harmless. Approvals are claimed with `FOR UPDATE SKIP LOCKED`, as `WorkflowSlaTimerService` does.
- **Local safety:** when `IHostEnvironment.IsDevelopment()` and `TenantAllowList` is empty, the service logs a warning and does nothing. When `DryRun=false` or `PurgeEnabled=true` in Development, it needs a non-empty allow-list. Add the same check to `scripts/dev-start.ps1` (refuse `Retention__DryRun=false` locally).
- Unpooled connections (like `ForSlaPass`), and one tenant at a time.
- After each tenant pass: one Event-log line, plus a Serilog summary `Retention {Tenant}: {hidden} hidden, {trashed} trashed, {queued} queued, {held} held, {purged} purged, dryRun={DryRun}`.
- Done when: a local run with `Retention:Enabled=true`, `DryRun=true` and an allow-list of one test tenant on a **scratch DB** writes a `RetentionRuns` row and `dry_run_match` audit rows, and changes nothing.

---

## 8. Step 6: Web app (`apps/web`)

| File | Change |
|---|---|
| `src/api/v6/folder/retention.ts` (new) | `axiosV6` calls for §3, with types matching the DTOs. Tenant header the same way as `security.ts`. Errors through `getV6ApiErrorMessage`. |
| `src/pages/settings/components/Folders/retention/queries.ts` (new) | TanStack Query hooks: `useRetentionPolicies(repositoryId)`, `useRetentionTriggerSources`, `useRetentionPreview` (mutation), `useSavePolicy`/`useDeletePolicy`/`useTogglePolicy`/`useReorderPolicies` (they invalidate `['retention', repositoryId]`), `useRetentionApprovals`, `useRetentionAudit`, `useHiddenAndTrash`. Pattern: `src/features/sub-workflow/api/queries.ts`. |
| `FolderSecurity.tsx` | Remove `retentionPolicies` `useState` + `seedPolicies` + index-based handlers. Pass `repositoryId` to `FolderRetention` and let it own the data. Edit and delete by policy **id**, not row index. |
| `FolderRetention.tsx` | Read from the hook. Status column = enabled switch (`PATCH …/enabled`). Drag or up/down to reorder with a note "Rules run top to bottom; the first match wins". Delete confirm modal. New tabs or sections: **Approvals**, **Hidden & Bin** (unhide/restore, days left), **History** (audit), **Next run preview**. Change the subtitle so it no longer says "AI-assisted" (D9). |
| `FolderRetentionPolicyWizard.tsx` | Trigger list from `trigger-sources` (the folder's date fields plus system sources), not `DATE_FIELD_KEYS`. Condition fields and status values from the API. Replace `buildMockDocuments`/`matchesPolicy` in *Review & Apply* with `POST …/preview`. Disable the approval box for `permanent_delete` (always on) and hide approval/notify for `no_action`. |
| `retentionMockData.ts` → rename `retentionModel.ts` | Keep types, labels and `buildSummarySentence`. Add `no_action` first to `RetentionAction` and `ACTION_OPTIONS`. Fix the Archive/Soft Delete text. Delete `MOCK_FILE_TEMPLATES`, `buildMockDocuments`, `seedPolicies` and the client `matchesPolicy`. Move module-level `t\`` labels to `msg\`` + `i18n._()` so they follow the locale (as `RETENTION_POLICY_GUIDES` already does). |
| Document views (`src/pages/folders/components/DocumentDetailsView.tsx`, `DocumentsListView.tsx`) | Legal-hold switch and badge for admins. "Hidden"/"In bin" badges where admins can see them. |
| `src/constants/pageGuides.ts` | Update the `RETENTION_POLICY_GUIDES` text (trigger = folder date field, first-match order, approvals). |
| Locales | `npm run build` runs lingui extract/compile. Commit `src/locales/*/messages.*` as the repo does. |
| Feature flag | Hide the Retention tab unless `GET …/retention/policies` works, or behind a tenant setting, until rollout step 3. |

Rules: `components/base` only (DataTable, Button, Menu, Modal, Switch, InputSelect, Stepper), Lingui for every string, project tokens (no raw hex), `<AiBrandIcon />` only if the AI suggest stays. Run `npm run lint`, `npm run type-check`, `npm test`. Note: `apps/web/CLAUDE.md` says pnpm, while CI and the lockfile use npm (known mismatch). Use npm to match CI.

---

## 9. Tests

**API (xUnit).** Either a new `tests/Repository.Infrastructure.Tests` (add to `SaaSApp.sln`; `pr-checks.yml` already runs `dotnet test SaaSApp.sln`) or `tests/Api.Tests/Retention/*` (D10).
- Pure (these run in CI): `RetentionSqlBuilderTests` (each trigger source, each unit, strict `>`, `all`/`any`, each operator, ILIKE escaping, NULL trigger, no-condition policy, CASE order = first-match, `no_action` in or out per D4, parameterisation: no user text in the SQL). `RetentionPolicyValidatorTests` (§3.1 rules, permanent_delete forced approval). `RetentionOptionsTests` (defaults off/dry-run, Development + empty allow-list = no-op). `VisibleItemPredicateTests` (column present or absent). Registration test: no hosted service when `Retention:Enabled` is missing (pattern: `HangfireStorageSchemaTests`). A grep test that no new raw `is_deleted = false` on items tables appears outside the helper.
- Postgres, opt-in via `AB_TEST_PG` (pattern: `RoleActionsPostgresTests`, a throwaway database per run): schema ensure is idempotent; evaluator on seeded items equals the preview; hide/trash/restore/unhide; held items skipped; approval approve/reject; run claim (two parallel sweeps → one run row); purge deletes the item, history, timeline, comments and shares, and keeps the audit; a blob-delete failure leaves the row.
- Consider adding a Postgres service to the CI `api` job (it already exists for the `agents` job) so these run in CI too.

**Web (Vitest).** `retentionModel.test.ts` (summary sentence, action metadata incl. `no_action`), and `retention.test.ts` for the API module, mocking axios (pattern: `src/api/v6/roleActions.test.ts`).

**Manual.** Create, edit, disable, reorder and delete a policy in the browser and see it after a refresh. Check that the preview matches a dry-run sweep for the same day.

---

## 10. Step 7: Rollout

1. PR into `main` with `Retention:Enabled` unset (= off). The UI tab is behind a flag. Merging deploys to nonprod, and nothing runs.
2. Nonprod: set `Retention__Enabled=true`, `Retention__DryRun=true`, `Retention__TenantAllowList__0=<test tenant>`. Run for ≥ 7 days. Compare the `dry_run_match` audit with what a person expects, per policy.
3. Nonprod real run for the test tenant with only Hide and Soft Delete policies (`DryRun=false`, `PurgeEnabled=false`). Check that lists, search, share links and AI chat no longer show the items, and that restore and unhide work.
4. Turn on `PurgeEnabled` in nonprod after the 30-day bin passes for one test item, and check that the blob is gone from storage.
5. Production through the normal manual release (build → staging slot → swap) with `Enabled=true` and `DryRun=true`, then per-tenant opt-in. **Set `Retention__Enabled` as a slot setting so the staging slot never runs the sweep** (R2).
6. Docs: add the `Retention__*` settings to `docs/development/SETUP_AND_COMMANDS.md` and the App Settings list, and add an ADR `docs/decisions/0006-folder-retention.md` with the decisions below.

---

## 11. Risks

| # | Risk | Mitigation |
|---|---|---|
| R1 | **Shared database.** A local API on this branch talks to the team's tenant DBs on the shared Azure server. If retention tables were in `CreateRepositorySchema.sql`, the first `/api/repositories` call from any laptop would create them in every tenant it touches. Any eager `ADD COLUMN` would ALTER live item tables. | Separate script and service called only by retention endpoints. Columns added only by retention paths. Develop and test against the scratch DB (`docker compose -f services/api/docker-compose.postgres.yml up -d`, port 5433). Never run the all-tables script against the shared server without agreement. |
| R2 | **Several API instances.** Scale-out, and the **prod staging slot** running the same image and config during a release, both run the hosted service. | Daily run claim (unique per tenant/day/kind), guarded UPDATEs, SKIP LOCKED for approvals, `Retention__Enabled` as a slot-sticky setting. |
| R3 | **Local runs deleting team data.** Same as R1 but for actions. | Development + empty allow-list = no-op. Non-dry-run needs an allow-list. `dev-start.ps1` check. `PurgeEnabled` is a separate switch. |
| R4 | **Blob deletion** is permanent unless Azure blob soft delete is on. Another row may share the file path. Other storage providers are not supported. | Check that `file_path` has no other references. EZOFIS-only. Audit before and after. Turn on container soft delete in Azure as a backstop (ops: check the current setting). |
| R5 | **Purge leaves data behind**: the history trigger copy, metadata history, timeline, comments, shares (catalog DB), stage rows, and possible derived blobs. | §5.4 list. Derived-blob search before building. A Postgres test that counts rows per table before and after. |
| R6 | **Hidden items leak** through a query site that keeps the raw `is_deleted = false` (share links, AI summary, sign request). | One predicate helper, the §6 site list, and the grep test. |
| R7 | **Wrong matches** from a badly mapped trigger (for example "Expiry" mapped to an upload date) or the workflow-status mapping. | Preview equals sweep, dry-run period, trigger sources listed by real field name, and audit details hold the trigger value and age. |
| R8 | **Long locks or slow scans** on large folders. | Batches of 500, `LIMIT`, partial index, unpooled single connection, one tenant at a time, `MaxItemsPerTenantPerRun`. |
| R9 | **Legal or contract**: deleting signed documents or items in open workflows. | Skip by default (D15). |

---

## 12. Open decisions

| # | Question | Suggested default |
|---|---|---|
| D1 | Do **manual** deletes also enter the 30-day bin and get purged? | No. Only retention soft-deletes set `purge_after_utc`. Manual deletes keep today's behaviour (kept forever, hidden). |
| D2 | Approved Permanent Delete: remove at once, or bin first? | Bin with `purge_after_utc = now()`, so the next daily purge removes it. That gives one more day to reverse, and it stays a single code path that deletes. |
| D3 | "Older than N": `>` or `≥`? A month = 30 days and a year = 365, or calendar months? | `>`; 30/365 as in the Plan. |
| D4 | **Does a No Action rule shield documents from the rules below it?** (The Plan file and the Guide both say yes, which is the only reason to use it. Not yet confirmed by you.) | Yes, it shields. The UI says so next to the rule. |
| D5 | Who approves: tenant admins only, or also "folder admins" (the Guide's wording)? | Tenant admins (`AuthorizationPolicies.Admin`). Folder admins later, if a folder-level admin permission is added. |
| D6 | "Owner" = uploader (`created_by`) or a folder field? | `created_by` with a user picker. A folder field can be used as an ordinary condition. |
| D7 | Owner notice: after the action (digest), or N days before? In-app only, or email too? | After, in-app digest. Advance notice and email later. |
| D8 | Audit a held item every day it is skipped? | Once per item per policy, plus daily counts in the run summary. |
| D9 | Keep the fake "AI suggest" in the wizard? | Remove it for v1, or turn it into a plain "Suggest from field names" helper with no AI wording. A real agent call is a later feature. |
| D10 | Tests in a new `Repository.Infrastructure.Tests` project or in `Api.Tests`? Add Postgres to the CI api job? | New project (matches the module layout). Yes, add Postgres. |
| D11 | Column and UI name: `archived_at_utc` and "Archive", or "Hide"? | Column `archived_at_utc`. UI label "Archive (hide)". |
| D12 | Versions: judge each version row alone, or keep all versions together? | Each row alone for v1. Revisit if folders use versions heavily. |
| D13 | Add the new columns to the history table and trigger? | No for v1 (the audit covers it). |
| D14 | What counts as "last activity"? | Latest of upload, last modification, and last timeline event. |
| D15 | Skip items in open workflows or with sign requests? Hard-delete stage rows? | Skip both. Soft-delete stage rows. |
| D16 | Hidden items: can admins still open them by direct link or search? | Admins through the Hidden & Bin screen and `?includeHidden=true`. Everyone else gets 404. |

---

## 13. File checklist

API: `scripts/postgres/CreateRetentionSchema.sql` (new), `scripts/postgres/Alter-Repository-Items-Retention.sql` (new, manual), `Repository.Infrastructure.csproj` (embed script, Hosting.Abstractions), `Repository.Application/Contracts/RetentionContracts.cs` + `IRetentionServices.cs` (new), `Repository.Infrastructure/Options/RetentionOptions.cs` (new), `Repository.Infrastructure/RepositoryRetentionColumns.cs` (new), `Repository.Infrastructure/Services/Retention/{RetentionSchemaService, RetentionPolicyService, RetentionSqlBuilder, RetentionEvaluator, RetentionPreviewService, RetentionActionExecutor, RetentionApprovalService, RetentionItemStateService, RetentionSweepService, RetentionPurgeService, RetentionBackgroundService}.cs` (new), `RepositoryInfrastructureServiceCollectionExtensions.cs`, `RepositorySqlHelper.cs` (reserved names, `VisibleItemPredicate`), `RepositoryItemMetadataUpdateHelper.cs`, `Services/StaticRepositoryProvisioner.cs` (CREATE columns and index), `Services/RepositoryItemQueryService.cs` (`SoftDeleteItemAsync` + predicate), the §6 files, `Api/Controllers/RetentionController.cs` (new), `Api/Services/RetentionOwnerNotifier.cs` (new), `Api/appsettings.example.json` (a `Retention` block, off).
Tests: `tests/Repository.Infrastructure.Tests/*` (new) + `SaaSApp.sln`, maybe `.github/workflows/pr-checks.yml` (Postgres service for api).
Web: `src/api/v6/folder/retention.ts` (new), `src/pages/settings/components/Folders/retention/queries.ts` (new), `FolderSecurity.tsx`, `FolderRetention.tsx`, `FolderRetentionPolicyWizard.tsx`, `retentionMockData.ts` → `retentionModel.ts`, `src/pages/folders/components/DocumentDetailsView.tsx` / `DocumentsListView.tsx`, `src/constants/pageGuides.ts`, locales, tests.
Docs/ops: `docs/development/SETUP_AND_COMMANDS.md`, `docs/decisions/0006-folder-retention.md`, `scripts/dev-start.ps1`.
