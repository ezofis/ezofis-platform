import type { CatalogTool, ToolMeta } from '../catalog.js';
import { CONFIRM_INPUT } from '../catalog.js';
import { successResult, type CallContext, type ExecResult, type Executor } from '../executor.js';
import { SHARED_TOOLSET, type EzofisSession } from '../session.js';

/**
 * The file tools (design 7.4 and 8): files never pass through the model. `file_upload_start` declares the file and gets a
 * signed URL, the coding agent's shell sends the bytes with `curl`, `file_upload_finish` files them into a folder, a
 * request, a form, outside storage, Agent Builder test files, or stages them for `request_start` / OCR / classification.
 * `file_download_link` gives a signed 15-minute link the shell downloads with `curl`.
 *
 * They are hand-built ("guided") because their answers carry ready-to-run shell commands. They serve every toolset that
 * moves files and are listed once when any of those is on (design 5.5); the API serves them as built-in routes, so an
 * organization's toolset choice never hides them. Clients without a shell cannot move files (open question 4, accepted
 * for the first release): the descriptions say so plainly.
 */

/** Toolsets whose work needs files: the file tools are listed when any of them is on. */
export const FILE_TOOLSETS = ['documents', 'requests', 'forms', 'connectors', 'sign', 'agents'];

const PURPOSES = [
  'repository',
  'request_attachment',
  'request_attachment_version',
  'request_start',
  'form_master_file',
  'data_table_import',
  'connector_drive',
  'agent_test_file',
  'ocr',
  'staged',
];
const TARGET_KINDS = ['repository', 'request_attachment', 'request_attachment_version', 'form_master_file', 'data_table_import', 'connector_drive', 'agent_test_file', 'staged'];
const DOWNLOAD_KINDS = ['document', 'request_attachment'];

const NO_SHELL =
  'It needs a shell that can run curl (Claude Code, Codex, Copilot in a terminal). Without one, for example in a chat app, files cannot be moved from here: tell the person to use the EZOFIS app for this file.';

function meta(m: Omit<ToolMeta, 'toolset' | 'source' | 'idempotency'> & Partial<Pick<ToolMeta, 'idempotency'>>): { 'ezofis/mcp': ToolMeta } {
  return { 'ezofis/mcp': { toolset: SHARED_TOOLSET, source: 'guided', idempotency: 'none', ...m } };
}

export const FILE_TOOLS: CatalogTool[] = [
  {
    name: 'file_upload_start',
    title: 'Start a file upload',
    description:
      'Step 1 of uploading a local file to EZOFIS. Declare the file (name, exact size in bytes, SHA-256 and what it is for) and get a signed upload URL that takes exactly that file once within 60 minutes. ' +
      "Get the size and checksum in the shell first (`wc -c < 'file'`, `shasum -a 256 'file'` or `sha256sum 'file'`). The answer has the curl command to run (chunks for big files); then call file_upload_finish. " +
      'Never put file contents in tool arguments. ' +
      NO_SHELL,
    inputSchema: {
      type: 'object',
      properties: {
        file_name: { type: 'string', description: 'The file name with its extension, e.g. "INV-1001.pdf".', maxLength: 255 },
        size_bytes: { type: 'integer', minimum: 1, description: 'The exact size of the file in bytes.' },
        sha256: { type: 'string', pattern: '^[0-9a-fA-F]{64}$', description: 'SHA-256 of the file (64 hex characters). Strongly recommended: the upload is refused if the bytes differ.' },
        content_type: { type: 'string', description: 'MIME type, e.g. "application/pdf". Guessed from the name when left out.' },
        purpose: {
          type: 'string',
          enum: PURPOSES,
          description:
            'Where the file will go: repository (a folder), request_attachment / request_attachment_version (a request), request_start or ocr or staged (used by request_start, doc_classify, doc_ocr_extract), form_master_file (import rows into a form), data_table_import (import rows into a data table), connector_drive (outside storage), agent_test_file (Agent Builder test runs).',
        },
        local_path: { type: 'string', description: 'Path of the file in your shell. Only used to write the curl command; never sent to EZOFIS.' },
      },
      required: ['file_name', 'size_bytes', 'purpose'],
      additionalProperties: false,
    },
    annotations: { title: 'Start a file upload', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    _meta: meta({
      method: 'POST',
      route: '/api/files/uploads',
      safety: 'draft',
      confirm: 'never',
      body_fields: ['file_name', 'size_bytes', 'sha256', 'content_type', 'purpose'],
      tags: ['upload', 'file', 'document', 'attach', 'attachment', 'pdf', 'import', 'curl'],
      example: { file_name: 'INV-1001.pdf', size_bytes: 48213, sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', purpose: 'repository', local_path: './invoices/INV-1001.pdf' },
    }),
  },
  {
    name: 'file_upload_status',
    title: 'Check a file upload',
    description:
      'The state of an upload you started: waiting (nothing sent yet), receiving (chunks arriving; lists the missing ones), received (ready for file_upload_finish), finished, cancelled, expired or rejected (with the reason). Changes nothing.',
    inputSchema: {
      type: 'object',
      properties: { upload_id: { type: 'string', format: 'uuid', description: 'From file_upload_start.' } },
      required: ['upload_id'],
      additionalProperties: false,
    },
    annotations: { title: 'Check a file upload', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: meta({
      method: 'GET',
      route: '/api/files/uploads/{id}',
      path_params: ['id'],
      rename_params: { id: 'upload_id' },
      no_body: true,
      safety: 'read',
      confirm: 'never',
      poll: 'upload',
      tags: ['upload', 'file', 'status'],
    }),
  },
  {
    name: 'file_upload_finish',
    title: 'File an uploaded file',
    description:
      'Step 3 of uploading: file the received bytes into their target with the same checks as the app. Targets: ' +
      '{kind: "repository", repository_id, metadata?: {field: value}, ocr?} (the folders come from the folder fields in metadata; ' +
      'ocr: true reads the file first and fills the repository fields you did not send, answers them in ocr.fields_filled, and uses credits); ' +
      '{kind: "request_attachment", workflow_id, request_id, repository_id, metadata?}; ' +
      '{kind: "request_attachment_version", workflow_id, request_id, attachment_id, expected_item_id?}; ' +
      '{kind: "form_master_file", form_id}; {kind: "data_table_import", table_id, mode?: "APPEND"|"REPLACE", sheet_name?, mapping?: [{column_key, source_field}]} (adds the rows of an Excel or CSV file to a data table; REPLACE removes every row first; without mapping the headings of the file are matched to the columns of the table by name; follow a running import with data_table_job); {kind: "connector_drive", connector_id, path}; {kind: "agent_test_file"} (answers test_file.path for agent test runs); ' +
      '{kind: "staged"} (answers staged_id for request_start, doc_classify or doc_ocr_extract). ' +
      'Adding to a request, importing into a form or sending to outside storage is seen by others at once and asks for confirmation. Finishing again answers the first result.',
    inputSchema: {
      type: 'object',
      properties: {
        upload_id: { type: 'string', format: 'uuid', description: 'From file_upload_start, after the curl command ran.' },
        target: {
          type: 'object',
          description: 'Where the file goes. kind must fit the purpose given to file_upload_start (request_start and ocr finish as staged).',
          properties: {
            kind: { type: 'string', enum: TARGET_KINDS },
            repository_id: { type: 'string', format: 'uuid' },
            ocr: { type: 'boolean', description: 'repository only: fill the fields not sent in metadata with OCR (PDF, image, Word, Excel; uses credits).' },
            metadata: { type: 'object', description: 'Field values of the document, e.g. {"Invoice Number": "INV-1001"}.', additionalProperties: true },
            workflow_id: { type: 'string', format: 'uuid' },
            request_id: { type: 'string', format: 'uuid' },
            attachment_id: { type: 'string', format: 'uuid' },
            expected_item_id: { type: 'string', format: 'uuid' },
            form_id: { type: 'string' },
            connector_id: { type: 'string', format: 'uuid' },
            path: { type: 'string', description: 'Folder in the outside storage (connector_drive).' },
          },
          required: ['kind'],
          additionalProperties: true,
        },
        confirm: CONFIRM_INPUT,
      },
      required: ['upload_id', 'target'],
      additionalProperties: false,
    },
    annotations: { title: 'File an uploaded file', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: meta({
      method: 'POST',
      route: '/api/files/uploads/{id}/finish',
      path_params: ['id'],
      rename_params: { id: 'upload_id' },
      body_fields: ['target'],
      safety: 'live_if',
      // The API decides: it refuses a live target with 409 target_is_live until the person confirmed (design 5.4).
      confirm: 'if_live',
      confirm_rule: 'when_target_is_live',
      confirm_body_flag: 'confirm_live',
      confirm_summary: 'File the uploaded file ({upload_id}) into {target.kind}: {target}.',
      idempotency: 'supported',
      tags: ['upload', 'file', 'attach', 'attachment', 'folder', 'repository', 'import', 'finish'],
      example: { upload_id: '0f8fad5b-d9cb-469f-a165-70867728950e', target: { kind: 'repository', repository_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', metadata: { 'Invoice Number': 'INV-1001' } } },
    }),
  },
  {
    name: 'file_upload_cancel',
    title: 'Cancel a file upload',
    description: 'Drop an upload that was not finished; the bytes sent so far are removed. An upload that was already filed cannot be cancelled.',
    inputSchema: {
      type: 'object',
      properties: { upload_id: { type: 'string', format: 'uuid' } },
      required: ['upload_id'],
      additionalProperties: false,
    },
    annotations: { title: 'Cancel a file upload', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: meta({
      method: 'DELETE',
      route: '/api/files/uploads/{id}',
      path_params: ['id'],
      rename_params: { id: 'upload_id' },
      no_body: true,
      safety: 'draft',
      confirm: 'never',
      tags: ['upload', 'cancel'],
    }),
  },
  {
    name: 'file_download_link',
    title: 'Get a download link',
    description:
      'A signed link (15 minutes, for you only) to download a file you may open in the app, with the curl command to save it: ' +
      '{kind: "document", repository_id, item_id} or {kind: "request_attachment", workflow_id, request_id, attachment_id}. ' +
      'Each use is recorded on the document. Do not write the link into files or share it. ' +
      NO_SHELL,
    inputSchema: {
      type: 'object',
      properties: {
        target: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: DOWNLOAD_KINDS },
            repository_id: { type: 'string', format: 'uuid' },
            item_id: { type: 'string', format: 'uuid' },
            workflow_id: { type: 'string', format: 'uuid' },
            request_id: { type: 'string', format: 'uuid' },
            attachment_id: { type: 'string', format: 'uuid' },
          },
          required: ['kind'],
          additionalProperties: true,
        },
        save_as: { type: 'string', description: 'Local path to save to. Only used to write the curl command; defaults to the file name.' },
      },
      required: ['target'],
      additionalProperties: false,
    },
    annotations: { title: 'Get a download link', readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    _meta: meta({
      method: 'POST',
      route: '/api/files/download-links',
      body_fields: ['target'],
      safety: 'read',
      confirm: 'never',
      tags: ['download', 'file', 'document', 'attachment', 'save', 'curl'],
    }),
  },
];

export const FILE_BY_NAME = new Map(FILE_TOOLS.map((t) => [t.name, t]));

/** Whether the file tools are listed: any toolset that needs them is on. */
export function fileToolsOn(active: string[]): boolean {
  return active.some((t) => FILE_TOOLSETS.includes(t));
}

/** The file tools to list for this person: none when no file toolset is on; only the read ones for a read-only key. */
export function listedFileTools(active: string[], s: EzofisSession): CatalogTool[] {
  if (!fileToolsOn(active)) return [];
  return FILE_TOOLS.filter((t) => s.key.scope === 'mcp' || t._meta['ezofis/mcp'].safety === 'read');
}

/** A string as one single-quoted shell word. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function textOf(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined;
}

/** The shell commands for an upload answer (design 7.4): one PUT, or a loop over the chunks. */
export function uploadCommands(body: Record<string, unknown>, localPath: string | undefined): { curl: string; steps: string[] } | null {
  const url = textOf(body['put_url']);
  if (!url) return null;
  const file = localPath ? shellQuote(localPath) : "'<path to the file>'";
  const headers = (body['headers'] ?? {}) as Record<string, string>;
  const chunked = body['chunked'] as { chunk_bytes?: number; chunks?: number; url_template?: string } | null | undefined;
  if (chunked && chunked.chunk_bytes && chunked.chunks) {
    const last = chunked.chunks - 1;
    const curl =
      `f=${file}; for n in $(seq 0 ${last}); do ` +
      `dd if="$f" bs=${chunked.chunk_bytes} skip=$n count=1 2>/dev/null | ` +
      `curl -sS --fail-with-body -X PUT --data-binary @- -H 'Content-Type: application/octet-stream' ${shellQuote(url)}"?chunk=$n" || { echo "chunk $n failed"; break; }; done`;
    return {
      curl,
      steps: [
        `Run this in the shell: it sends the file in ${chunked.chunks} chunks of ${chunked.chunk_bytes} bytes (a failed chunk can be sent again with the same URL and ?chunk=n).`,
        'Then call file_upload_finish with the upload_id and the target (file_upload_status lists chunks that are missing).',
      ],
    };
  }
  const type = headers['Content-Type'] ?? 'application/octet-stream';
  return {
    curl: `curl -sS --fail-with-body -X PUT -T ${file} -H ${shellQuote(`Content-Type: ${type}`)} ${shellQuote(url)}`,
    steps: ['Run this in the shell. The URL takes this file once; it answers {"state": "received"}.', 'Then call file_upload_finish with the upload_id and the target.'],
  };
}

/** The shell command for a download answer. */
export function downloadCommand(body: Record<string, unknown>, saveAs: string | undefined): string | null {
  const url = textOf(body['url']);
  if (!url) return null;
  const name = saveAs ?? textOf(body['file_name'])?.replace(/[/\\]/g, '_') ?? 'download';
  return `curl -sS --fail-with-body -o ${shellQuote(name)} ${shellQuote(url)}`;
}

/**
 * Runs a file tool through the generated-tool executor (checks, confirmation, idempotency key, error mapping) and adds the
 * shell commands to its answer. `local_path` and `save_as` only shape those commands and never reach the API.
 */
export async function callFileTool(executor: Executor, tool: CatalogTool, rawArgs: Record<string, unknown>, ctx: CallContext): Promise<ExecResult> {
  const { local_path: localPath, save_as: saveAs, ...args } = rawArgs;
  const r = await executor.execute(tool, args, ctx);
  if (r.outcome !== 'ok' || r.result.isError) return r;
  const body = (r.result.structuredContent ?? {}) as Record<string, unknown>;

  if (tool.name === 'file_upload_start') {
    const cmd = uploadCommands(body, textOf(localPath));
    if (!cmd) return r;
    const next = { ...body, curl: cmd.curl, next_steps: cmd.steps };
    return { ...r, result: successResult(next, [...cmd.steps, 'The URL is a secret while it is valid: do not write it into files.']) };
  }
  if (tool.name === 'file_download_link') {
    const curl = downloadCommand(body, textOf(saveAs));
    if (!curl) return r;
    return { ...r, result: successResult({ ...body, curl }, ['Run the curl command in the shell within 15 minutes. The link is a secret while it is valid: do not write it into files.']) };
  }
  if (tool.name === 'file_upload_finish' && body['staged_id']) {
    return { ...r, result: successResult(body, [`Staged: pass staged_id ${String(body['staged_id'])} as an upload id to request_start, doc_classify or doc_ocr_extract. It can be used once, for 24 hours.`]) };
  }
  return r;
}
