// Access-control tests for the viewer host. No Collabora needed: only non-PDF files are uploaded.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "viewer-test-"));
process.env.VIEWER_API_KEYS = "nonprod=key-nonprod-aaa,v5=key-v5-bbb";

const { app } = require("../server");
const registry = require("../lib/registry");
const auth = require("../lib/auth");

let server;
let base;
test.before(async () => {
  await new Promise((r) => (server = app.listen(0, "127.0.0.1", r)));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

async function uploadAs(key, name = "note.txt") {
  const form = new FormData();
  form.append("document", new Blob(["hello"]), name);
  return fetch(`${base}/upload`, { method: "POST", body: form, headers: key ? { "X-Api-Key": key } : {} });
}

test("parseCallerKeys ignores empty names and keys", () => {
  const m = auth.parseCallerKeys("a=1, b=2 ,=3,c=,junk");
  assert.deepEqual([...m.keys()], ["a", "b"]);
});

test("safeEqual never matches empty or different values", () => {
  assert.equal(auth.safeEqual("", ""), false);
  assert.equal(auth.safeEqual("abc", "abd"), false);
  assert.equal(auth.safeEqual("abc", "abc"), true);
});

test("upload needs a valid caller key", async () => {
  assert.equal((await uploadAs(null)).status, 401);
  assert.equal((await uploadAs("wrong")).status, 401);
  assert.equal((await uploadAs("")).status, 401);
});

test("file ids and tokens are random, not counters", async () => {
  const a = await (await uploadAs("key-nonprod-aaa")).json();
  const b = await (await uploadAs("key-nonprod-aaa")).json();
  assert.match(a.fileId, /^[0-9a-f-]{36}$/);
  assert.notEqual(a.fileId, b.fileId);
  assert.ok(a.token.length >= 64);
  assert.notEqual(a.token, b.token);
});

test("WOPI routes need the file token", async () => {
  const f = await (await uploadAs("key-nonprod-aaa")).json();
  const url = `${base}/wopi/files/${f.fileId}`;
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(`${url}?access_token=nope`)).status, 401);
  assert.equal((await fetch(url, { headers: { "X-Api-Key": "key-nonprod-aaa" } })).status, 401); // a caller key does not open WOPI
  const ok = await fetch(`${url}?access_token=${f.token}`);
  assert.equal(ok.status, 200);
  assert.equal((await fetch(`${url}/contents?access_token=${f.token}`)).status, 200);
  assert.equal((await fetch(`${url}/contents`)).status, 401);
});

test("one file's token does not open another file", async () => {
  const a = await (await uploadAs("key-nonprod-aaa")).json();
  const b = await (await uploadAs("key-nonprod-aaa")).json();
  assert.equal((await fetch(`${base}/wopi/files/${a.fileId}?access_token=${b.token}`)).status, 401);
});

test("/files routes: token or the owner's key, nobody else", async () => {
  const f = await (await uploadAs("key-nonprod-aaa")).json();
  const url = `${base}/files/${f.fileId}/status`;
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(`${url}?access_token=${f.token}`)).status, 200);
  assert.equal((await fetch(url, { headers: { Authorization: `Bearer ${f.token}` } })).status, 200);
  assert.equal((await fetch(url, { headers: { "X-Api-Key": "key-nonprod-aaa" } })).status, 200);
  assert.equal((await fetch(url, { headers: { "X-Api-Key": "key-v5-bbb" } })).status, 401); // another caller's file
});

test("unknown id gives no hint to someone with no credentials", async () => {
  assert.equal((await fetch(`${base}/files/does-not-exist/status`)).status, 401);
  assert.equal((await fetch(`${base}/wopi/files/1`)).status, 401);
  assert.equal((await fetch(`${base}/files/does-not-exist/status`, { headers: { "X-Api-Key": "key-v5-bbb" } })).status, 404);
});

test("the registry is saved to disk and keeps the owner", async () => {
  const f = await (await uploadAs("key-v5-bbb")).json();
  registry.flush();
  const saved = JSON.parse(fs.readFileSync(path.join(process.env.STORAGE_DIR, "registry.json"), "utf8"));
  const entry = saved.data.find((e) => e.id === f.fileId);
  assert.ok(entry);
  assert.equal(entry.owner, "v5");
  assert.equal(entry.token, f.token);
});

test("health stays open", async () => {
  assert.equal((await fetch(`${base}/health`)).status, 200);
});
