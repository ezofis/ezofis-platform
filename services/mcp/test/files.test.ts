import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { downloadCommand, shellQuote, uploadCommands } from '../src/guided/files.js';
import { connect, sessionBody, startHarness, structured, type Harness } from './helpers.js';

let h: Harness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(async () => {
  await h.stop();
});

const FILE_TOOLS = ['file_download_link', 'file_upload_cancel', 'file_upload_finish', 'file_upload_start', 'file_upload_status'];
const UPLOAD_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const PUT_URL = 'https://app.example.com/api/files/u/eyJ0IjoiYSJ9.c2ln';

const fileNames = async (client: Awaited<ReturnType<typeof connect>>['client']) =>
  (await client.listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('file_')).sort();

function startReply(chunked: unknown = null) {
  return {
    status: 201,
    body: {
      upload_id: UPLOAD_ID,
      purpose: 'repository',
      file_name: 'INV 1.pdf',
      put_url: PUT_URL,
      method: 'PUT',
      headers: { 'Content-Type': 'application/pdf' },
      expires_at: '2026-11-27T11:00:00Z',
      max_bytes: 1234,
      chunked,
    },
  };
}

describe('listing', () => {
  it('lists the file tools once when a toolset that moves files is on', async () => {
    const { client } = await connect(h);
    expect(await fileNames(client)).toEqual(FILE_TOOLS); // defaults: account + agents
    const listed = (await client.listTools()).tools.find((t) => t.name === 'file_upload_finish')!;
    expect(listed._meta).toEqual({ 'ezofis/mcp': { toolset: 'files', safety: 'live_if', confirm: 'if_live', uses_model_tokens: false } });
  });

  it('does not list them when only account is on', async () => {
    const { client } = await connect(h, { query: '?toolsets=account' });
    expect(await fileNames(client)).toEqual([]);
  });

  it('lists only the read ones for a read-only key and refuses the others without calling the API', async () => {
    h.api.session = sessionBody({ key: { scope: 'mcp-read', hint: 'a1b2' } });
    const { client } = await connect(h);
    expect(await fileNames(client)).toEqual(['file_download_link', 'file_upload_status']);
    const r = await client.callTool({ name: 'file_upload_start', arguments: { file_name: 'a.pdf', size_bytes: 3, purpose: 'staged' } });
    expect(r.isError).toBe(true);
    expect(structured(r)['error']).toBe('read_only_key');
    expect(h.api.calls('POST /api/files/uploads')).toHaveLength(0);
  });

  it('keeps them when the organization switched the documents toolset off', async () => {
    h.api.session = sessionBody({ toolsets: { allowed: ['account', 'agents'], chosen: null } });
    h.api.on('POST /api/files/uploads', () => startReply());
    const { client } = await connect(h);
    expect(await fileNames(client)).toEqual(FILE_TOOLS);
    const r = await client.callTool({ name: 'file_upload_start', arguments: { file_name: 'a.pdf', size_bytes: 3, purpose: 'agent_test_file' } });
    expect(r.isError).toBeFalsy();
  });

  it('is found by the tool finder and described', async () => {
    const { client } = await connect(h, { query: '?toolsets=account' });
    const found = structured(await client.callTool({ name: 'ezofis_find_tools', arguments: { query: 'upload a file to a folder' } }));
    const results = found['results'] as { name: string; enabled: boolean; toolset: string }[];
    expect(results.map((x) => x.name)).toContain('file_upload_start');
    expect(results.find((x) => x.name === 'file_upload_start')).toMatchObject({ toolset: 'files', enabled: false });

    const described = structured(await client.callTool({ name: 'ezofis_describe_tool', arguments: { name: 'file_upload_finish' } }));
    expect(described).toMatchObject({ name: 'file_upload_finish', safety: 'live_if', toolset: 'files' });
    expect(described['related']).toEqual(expect.arrayContaining(['file_upload_start', 'file_upload_status']));
  });
});

describe('upload', () => {
  it('starts an upload, keeps the local path to itself and answers a ready curl command', async () => {
    h.api.on('POST /api/files/uploads', () => startReply());
    const { client } = await connect(h, { name: 'Claude Code' });
    const r = await client.callTool({
      name: 'file_upload_start',
      arguments: { file_name: 'INV 1.pdf', size_bytes: 1234, sha256: 'a'.repeat(64), purpose: 'repository', local_path: "./it's here/INV 1.pdf" },
    });
    expect(r.isError).toBeFalsy();
    const call = h.api.calls('POST /api/files/uploads')[0]!;
    expect(call.attested).toBe(true);
    expect(call.headers['x-ezofis-tool']).toBe('file_upload_start');
    expect(call.body).toEqual({ file_name: 'INV 1.pdf', size_bytes: 1234, sha256: 'a'.repeat(64), purpose: 'repository' });

    const body = structured(r);
    expect(body['curl']).toBe(`curl -sS --fail-with-body -X PUT -T './it'\\''s here/INV 1.pdf' -H 'Content-Type: application/pdf' '${PUT_URL}'`);
    expect(body['upload_id']).toBe(UPLOAD_ID);
    expect(JSON.stringify(r.content)).toContain('file_upload_finish');
  });

  it('answers a chunk loop for big files', async () => {
    h.api.on('POST /api/files/uploads', () => startReply({ chunk_bytes: 8388608, chunks: 3, url_template: PUT_URL + '?chunk={n}' }));
    const { client } = await connect(h);
    const r = await client.callTool({ name: 'file_upload_start', arguments: { file_name: 'big.zip', size_bytes: 20_000_000, purpose: 'repository', local_path: 'big.zip' } });
    const curl = structured(r)['curl'] as string;
    expect(curl).toContain('$(seq 0 2)');
    expect(curl).toContain('bs=8388608 skip=$n count=1');
    expect(curl).toContain(`'${PUT_URL}'"?chunk=$n"`);
  });

  it('asks the person before filing into a live target, then sends confirm_live', async () => {
    let calls = 0;
    h.api.on(`POST /api/files/uploads/${UPLOAD_ID}/finish`, (req) => {
      calls++;
      const body = req.body as { confirm_live?: boolean };
      if (!body.confirm_live)
        return { status: 409, body: { error: 'target_is_live', message: 'The file is added to the request at once; everyone working on the request sees it.' } };
      return { body: { target: 'request_attachment', attachment_id: 'att-1', upload_id: UPLOAD_ID } };
    });
    const { client } = await connect(h);
    const target = { kind: 'request_attachment', workflow_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', request_id: '9b2a5a38-1c55-4a3e-a0f5-6a4a7f1d7e11', repository_id: '1b4e28ba-2fa1-11d2-883f-0016d3cca427' };

    const first = structured(await client.callTool({ name: 'file_upload_finish', arguments: { upload_id: UPLOAD_ID, target } }));
    expect(first['needs_confirmation']).toBe(true);
    expect(first['summary']).toContain('everyone working on the request sees it');
    expect(first['summary']).toContain('request_attachment');
    expect(calls).toBe(1);

    const second = await client.callTool({ name: 'file_upload_finish', arguments: { upload_id: UPLOAD_ID, target, confirm: first['confirm_token'] } });
    expect(second.isError).toBeFalsy();
    expect(structured(second)['attachment_id']).toBe('att-1');
    const sent = h.api.calls(`POST /api/files/uploads/${UPLOAD_ID}/finish`);
    expect(sent).toHaveLength(2);
    expect(sent[0]!.body).toEqual({ target });
    expect(sent[1]!.body).toEqual({ target, confirm_live: true });

    // A confirmation is for this exact call: another target needs a new summary.
    const other = await client.callTool({ name: 'file_upload_finish', arguments: { upload_id: UPLOAD_ID, target: { ...target, request_id: 'x' }, confirm: first['confirm_token'] } });
    expect(structured(other)['error']).toBe('confirmation_mismatch');
  });

  it('uses elicitation when the client offers it', async () => {
    h.api.on(`POST /api/files/uploads/${UPLOAD_ID}/finish`, (req) =>
      (req.body as { confirm_live?: boolean }).confirm_live
        ? { body: { target: 'form_master_file', import_id: 7 } }
        : { status: 409, body: { error: 'target_is_live', message: 'The rows of this file are imported into the form at once.' } },
    );
    const asked: string[] = [];
    const { client } = await connect(h, { elicit: (m) => (asked.push(m), { action: 'accept', content: { confirm: true } }) });
    const r = await client.callTool({ name: 'file_upload_finish', arguments: { upload_id: UPLOAD_ID, target: { kind: 'form_master_file', form_id: 'f1' } } });
    expect(structured(r)['import_id']).toBe(7);
    expect(asked[0]).toContain('imported into the form');
  });

  it('files into a folder without asking and explains staged ids', async () => {
    h.api.on(`POST /api/files/uploads/${UPLOAD_ID}/finish`, (req) => {
      const kind = (req.body as { target: { kind: string } }).target.kind;
      return { body: kind === 'staged' ? { target: 'staged', staged_id: UPLOAD_ID } : { target: 'repository', item_id: 'item-1' } };
    });
    const { client } = await connect(h);
    const filed = await client.callTool({ name: 'file_upload_finish', arguments: { upload_id: UPLOAD_ID, target: { kind: 'repository', repository_id: 'r1', metadata: { 'Invoice Number': 'INV-1' } } } });
    expect(structured(filed)['item_id']).toBe('item-1');
    expect(h.api.calls(`POST /api/files/uploads/${UPLOAD_ID}/finish`)[0]!.headers['idempotency-key']).toMatch(/^[0-9a-f]{64}$/);

    const staged = await client.callTool({ name: 'file_upload_finish', arguments: { upload_id: UPLOAD_ID, target: { kind: 'staged' } } });
    expect(JSON.stringify(staged.content)).toContain('request_start');
  });

  it('checks status, waits with job_wait and cancels', async () => {
    let polls = 0;
    h.api.on(`GET /api/files/uploads/${UPLOAD_ID}`, () => ({ body: { upload_id: UPLOAD_ID, state: ++polls < 2 ? 'waiting' : 'received' } }));
    h.api.on(`DELETE /api/files/uploads/${UPLOAD_ID}`, () => ({ body: { upload_id: UPLOAD_ID, cancelled: true } }));
    const { client } = await connect(h);

    expect(structured(await client.callTool({ name: 'file_upload_status', arguments: { upload_id: UPLOAD_ID } }))['state']).toBe('waiting');
    const waited = structured(await client.callTool({ name: 'job_wait', arguments: { kind: 'upload', id: UPLOAD_ID, max_seconds: 5 } }));
    expect(waited).toMatchObject({ done: true, state: 'received' });

    const cancelled = await client.callTool({ name: 'file_upload_cancel', arguments: { upload_id: UPLOAD_ID } });
    expect(structured(cancelled)['cancelled']).toBe(true);
    expect(h.api.calls(`DELETE /api/files/uploads/${UPLOAD_ID}`)[0]!.body).toBeUndefined();
  });

  it('passes API refusals through as tool errors', async () => {
    h.api.on('POST /api/files/uploads', () => ({ status: 413, body: { error: 'upload_too_large', message: 'Files for agent_test_file can be at most 52428800 bytes.' } }));
    const { client } = await connect(h);
    const r = await client.callTool({ name: 'file_upload_start', arguments: { file_name: 'a.pdf', size_bytes: 99_000_000, purpose: 'agent_test_file' } });
    expect(r.isError).toBe(true);
    expect(structured(r)).toMatchObject({ status: 413, error: 'upload_too_large' });
  });
});

describe('download', () => {
  it('answers a link with a curl command and keeps save_as to itself', async () => {
    h.api.on('POST /api/files/download-links', () => ({
      body: { url: 'https://app.example.com/api/files/d/tok.sig', expires_at: '2026-11-27T10:15:00Z', file_name: 'Q3/report.pdf', size: 10, content_type: 'application/pdf' },
    }));
    const { client } = await connect(h);
    const target = { kind: 'document', repository_id: 'r', item_id: 'i' };
    const r = await client.callTool({ name: 'file_download_link', arguments: { target } });
    expect(structured(r)['curl']).toBe("curl -sS --fail-with-body -o 'Q3_report.pdf' 'https://app.example.com/api/files/d/tok.sig'");
    expect(h.api.calls('POST /api/files/download-links')[0]!.body).toEqual({ target });

    const saved = await client.callTool({ name: 'file_download_link', arguments: { target, save_as: 'out/r.pdf' } });
    expect(structured(saved)['curl']).toContain("-o 'out/r.pdf'");
    expect(h.api.calls('POST /api/files/download-links')[1]!.body).toEqual({ target });
  });
});

describe('shell commands', () => {
  it('quotes every value as one shell word', () => {
    expect(shellQuote("a'b; rm -rf ~")).toBe(`'a'\\''b; rm -rf ~'`);
    expect(uploadCommands({}, 'x')).toBeNull();
    expect(downloadCommand({ url: "https://x/d/a'b" }, undefined)).toBe(`curl -sS --fail-with-body -o 'download' 'https://x/d/a'\\''b'`);
    expect(uploadCommands({ put_url: 'https://x/u/t', headers: {} }, undefined)!.curl).toContain("-T '<path to the file>'");
  });
});
