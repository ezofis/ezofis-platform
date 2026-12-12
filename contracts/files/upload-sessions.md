# Upload sessions and download links

Provider: `services/api` (`FilesController`, `Api/Services/Files/**`). Consumers: `services/mcp` (`src/guided/files.ts`), and S7/S8 routes that take staged uploads. Design: [`docs/architecture/mcp-server-design.md`](../../docs/architecture/mcp-server-design.md) 7.4, 8, 9.4.

Files never pass through a coding assistant's model: a tool declares the file, the person's shell sends the bytes with `curl` to a signed URL, a second tool files them. All errors are `{error, message}` (design 10.1).

## Routes

| Route | Auth | Body | Answer |
|---|---|---|---|
| `POST /api/files/uploads` | signed in / MCP key (draft) | `{file_name, size_bytes, purpose, sha256?, content_type?}` | `201 {upload_id, purpose, file_name, put_url, method: "PUT", headers, expires_at, max_bytes, chunked: null \| {chunk_bytes, chunks, url_template}}` |
| `PUT /api/files/u/{token}` (`?chunk=n` when chunked) | **anonymous**, the token is the authorization | raw bytes | `200 {upload_id, state, received_bytes, sha256_ok}` (chunk: `{state: "receiving", chunk, chunks_total}` until the last one) |
| `GET /api/files/uploads/{id}` | owner only (read; `job_wait` kind `upload`) | - | `{upload_id, state, purpose, file_name, size_bytes, received_bytes, sha256_ok, expires_at, chunks?: {received, total, missing}, problem?, result?, used?}` |
| `POST /api/files/uploads/{id}/finish` | owner only (live_if) | `{target: {kind, …}, confirm_live?}` | `200 {target, upload_id, file: {name, size, content_type}, …per target}`; again → the first answer with `already_finished: true` |
| `DELETE /api/files/uploads/{id}` | owner only (draft) | - | `{upload_id, cancelled: true, state}` |
| `POST /api/files/download-links` | signed in / MCP key (read) | `{target: {kind, …}}` | `{url, method: "GET", expires_at, file_name, size, content_type, target}` |
| `GET /api/files/d/{token}` | **anonymous**, the token is the authorization | - | the file (Range supported) |

The five key routes are built into the API's MCP route list as toolset `core` (`McpRouteCatalog.CoreRoutes`): they serve every toolset that moves files, so an organization's toolset choice never switches them off. Read-only keys may use status and download links only. The manifest lists all seven in `contracts/mcp/excluded.yaml` with that reason.

## Rules
- **Purposes** and size limits: `repository` 10 GiB; `agent_test_file` 50 MiB; `request_attachment`, `request_attachment_version`, `request_start`, `form_master_file`, `data_table_import`, `connector_drive`, `ocr`, `staged` 100 MiB. Over the limit: `413 upload_too_large`. At most 20 open uploads per person (`429 too_many_uploads`).
- **Upload URL**: one file, one use, 60 minutes, exactly `size_bytes` bytes (more: `413`, fewer: `422 size_mismatch`), checked against `sha256` when given (`422 sha256_mismatch`). A refused upload is closed (`rejected`); a broken transfer (`400 upload_interrupted`) can be sent again. Files over `Files:SinglePutMaxBytes` (20 MiB, under nginx's 25 MB body limit) are chunked: 8 MiB chunks, any order, each resendable, received when the last one lands.
- **Tokens**: `base64url(json).base64url(HMAC-SHA256)` with `Files:LinkSigningKey` (else `EzofisAuth:SigningKey`), separated by purpose. An upload token names tenant, upload and person; a download token names tenant, person, file and a version tag (hash of the stored path and size: no paths in tokens). A link whose file changed answers `410 file_changed`.
- **States**: `waiting` → `receiving` → `received` → (`finishing`) → `finished`; or `cancelled`, `expired`, `rejected`. Every change is one conditional UPDATE, so racing calls cannot both win. Status, finish and cancel answer `404` for someone else's upload, and tenants never see each other's rows (each has its own database).
- **Finish targets** call the service of the web app's own upload route, with that route's checks:

| `target.kind` | Fields | Service | Live (needs `confirm_live`) |
|---|---|---|---|
| `repository` | `repository_id`, `metadata?` (object of field values; folders come from the folder fields) | `IRepositoryArchiveFileUploadService` after folder security "upload" | no |
| `request_attachment` | `workflow_id`, `request_id`, `repository_id`, `metadata?` | `IWorkflowAttachmentArchiveService` after workflow access | yes |
| `request_attachment_version` | `workflow_id`, `request_id`, `attachment_id`, `expected_item_id?` | `IWorkflowAttachmentEditService.ReplaceContentAsync` (its edit rules) | yes |
| `form_master_file` | `form_id`, `workflow_id?`, `request_id?` | `IFormMasterFileUploadService` after "add entries" | yes |
| `data_table_import` | `table_id`, `mode?` (`APPEND` default, or `REPLACE`: removes every row first), `sheet_name?`, `mapping?` (`[{column_key, source_field}]`; left out: headings of the file are matched to the table's columns by label or key) | `IDataTableService.ImportFileAsync` (the table's add, and for `REPLACE` delete, permissions); answers `imported`, `skipped`, `running`: follow a running import with `data_table_job` | yes (the sentence names `REPLACE`) |
| `connector_drive` | `connector_id`, `path` | `IConnectorOAuthService.UploadFileAsync` | yes (leaves EZOFIS) |
| `agent_test_file` | - | blob `agent-test/yyyy/MM/dd/{guid}_{name}` after the Agent Builder gate for `test-files`; answers `test_file: {name, path, size}` (`path` goes into `agent_test_run` sample files) | no |
| `staged` | - | nothing: the bytes wait 24 h for one use; answers `staged_id` | no |

  `request_start` and `ocr` uploads finish as `staged`. A live target without `confirm_live: true` answers `409 target_is_live` with a plain sentence; the MCP server shows it to the person and repeats the call with `confirm_live` only after they agree. Not supported yet: `repository` with `folder_path`, `version_of_item_id` or `ocr` (`422`).
- **Download targets**: `{kind: "document", repository_id, item_id}` (folder security "download"; each version is its own item) and `{kind: "request_attachment", workflow_id, request_id, attachment_id}` (the request decides, as on the request page). Later slices: `sign_request`, `connector_file`, `mail_attachment`, `email_eml`, `quickbooks_pdf`, `staged_file`, `report_export` answer `422 target_not_supported`. Every use writes `files.download_link_uses` and a "Document downloaded" timeline event.
- **Clean-up**: bytes go when an upload is finished into a target (the target keeps its own copy), cancelled, refused or expired. Hourly Hangfire job `files-upload-cleanup`, plus a little on every new upload; rows go 30 days later.

## Staged uploads for other routes (N-05)
Routes that take `upload_ids` (S8: `request_start`, `doc_classify`, `doc_ocr_extract`) use `IStagedUploads` (scoped, DI):

```csharp
var (upload, error) = await staged.OpenStagedUploadAsync(tenantId, connectionString, userId, uploadId, ct);
if (error is not null) return StatusCode(error.Status, error.Body);       // 404 not_found, 409 upload_not_finished / upload_used / upload_expired, 422
await using var stream = await upload!.OpenAsync(ct);                     // upload.FileName, ContentType, SizeBytes, Sha256
// … store the file with the route's own service …
await staged.MarkStagedUploadUsedAsync(tenantId, connectionString, uploadId, "request_start", ct); // false: someone used it first
```

Only the person who uploaded it, in their organization, after `finish {kind: "staged"}`, once, within 24 hours.

## Tables (tenant DB, `scripts/postgres/CreateUploadSessions.sql`, applied on first use)
`files.upload_sessions` (one row per upload) and `files.download_link_uses` (one row per download).
