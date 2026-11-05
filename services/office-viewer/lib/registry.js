const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const STORAGE_ROOT = process.env.STORAGE_DIR || path.join(__dirname, "..", "storage");
const DIRS = {
  originals: path.join(STORAGE_ROOT, "originals"),
  working: path.join(STORAGE_ROOT, "working"),
  output: path.join(STORAGE_ROOT, "output"),
};

for (const dir of Object.values(DIRS)) fs.mkdirSync(dir, { recursive: true });

const entries = new Map();

/**
 * kind: "native"      - Collabora edits the uploaded file directly (docx, xlsx...)
 *       "pdf-derived" - uploaded a PDF, Collabora edits a generated ODG
 */

const STATE_FILE = path.join(STORAGE_ROOT, "registry.json");

/** Writes the registry to disk (a short delay collapses bursts; temp file + rename so a crash never leaves half a file). */
let saveTimer = null;
function writeNow() {
  const data = [...entries.values()].map((e) => {
    const { _lock, ...rest } = e;
    return rest;
  });
  const tmp = `${STATE_FILE}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ data }), { mode: 0o600 });
    fs.renameSync(tmp, STATE_FILE);
  } catch (err) {
    console.error("[registry] save failed:", err.message);
  }
}
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    writeNow();
  }, 200);
  saveTimer.unref?.();
}
function flush() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  writeNow();
}

function restore() {
  if (!fs.existsSync(STATE_FILE)) return;
  try {
    const { data } = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    for (const e of data) {
      // A conversion that was running when the process stopped is not running any more.
      entries.set(e.id, { ...e, converting: false, _lock: Promise.resolve() });
    }
    console.log(`[registry] restored ${data.length} entries`);
  } catch (err) {
    console.error("[registry] restore failed:", err.message);
  }
}

restore();
function create({ originalName, kind, owner }) {
  // Random ids: a counter lets anyone guess the next file.
  const id = crypto.randomUUID();
  const ext = path.extname(originalName).toLowerCase();
  const stem = path.basename(originalName, ext);

  const entry = {
    id,
    owner: owner || null, // the calling system (caller key name) that uploaded it
    token: crypto.randomBytes(32).toString("hex"),
    kind,
    displayName: originalName,

    originalPath: path.join(DIRS.originals, `${id}${ext}`),
    originalName,

    editPath: null,
    editName: null,

    versions: [],
    dirty: false,
    converting: false,
    lastError: null,
    createdAt: new Date().toISOString(),
    updatedAt: null,

    _lock: Promise.resolve(),
  };

  if (kind === "native") {
    entry.editPath = entry.originalPath;
    entry.editName = originalName;
  } else {
    entry.editPath = path.join(DIRS.working, `${id}.odg`);
    entry.editName = `${stem}.odg`;
  }

  entries.set(id, entry);
  save();
  return entry;
}

function get(id) {
  return entries.get(String(id));
}

function authorize(id, token) {
  const entry = get(id);
  if (!entry || entry.token !== token) return null;
  return entry;
}

function nextVersionPath(entry) {
  const version = entry.versions.length + 1;
  return {
    version,
    filePath: path.join(DIRS.output, `${entry.id}.v${version}.pdf`),
  };
}

function recordVersion(entry, version, filePath) {
  entry.versions.push({ version, filePath, createdAt: new Date().toISOString() });
  entry.updatedAt = new Date().toISOString();
  save();
}

function latestVersion(entry) {
  return entry.versions[entry.versions.length - 1] || null;
}

/**
 * Per-file serial queue. Every conversion for one file waits for the
 * previous one to finish, so two saves in quick succession can never
 * read a half-written ODG or write the same version number twice.
 * Different files still convert in parallel.
 */
function withLock(entry, fn) {
  const result = entry._lock.then(fn, fn);
  entry._lock = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

module.exports = { DIRS, STORAGE_ROOT, create, get, authorize, nextVersionPath, recordVersion, latestVersion, withLock, save, flush };
