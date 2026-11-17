/**
 * WOPI host + PDF editing workflow for Collabora Online CODE.
 *
 * Flow for PDFs:
 *   upload .pdf  ->  convert to .odg (LibreOffice)
 *                ->  open the .odg in Collabora over WOPI (fully editable)
 *                ->  on save, write the .odg and regenerate a .pdf in the background
 *                ->  frontend downloads the regenerated .pdf
 *
 * Non-PDF files (docx, xlsx, pptx, odt...) pass straight through, unchanged.
 *
 * Access control (see lib/auth.js):
 *   - POST /upload needs a caller key (header X-Api-Key; keys in VIEWER_API_KEYS, "name=key,name=key"). The calling system
 *     must make this call from its server: a key in a browser is not a secret.
 *   - Every other file route (WOPI and /files/:id/...) needs that file's token (returned by /upload), or the owning
 *     caller's key on /files/:id/... routes.
 *   - File ids and tokens are random, and the registry is saved to disk so files survive a restart.
 *
 * Requires Node 20+.
 */

const express = require("express");
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const multer = require("multer");
const cors = require("cors");
const crypto = require("crypto");
const { convert } = require("./lib/converter");
const registry = require("./lib/registry");
const auth = require("./lib/auth");

// ---------------------------------------------------------------- config

const PORT = process.env.PORT || 5000;
const COLLABORA_URL = process.env.COLLABORA_URL || "http://localhost:9980";
const REGEN_DEBOUNCE_MS = Number(process.env.REGEN_DEBOUNCE_MS || 2000);
const CALLER_KEYS = auth.parseCallerKeys(process.env.VIEWER_API_KEYS);
// Sites whose browser code may call this host (for example to download the regenerated PDF). Empty = no cross-site calls.
const CORS_ORIGINS = (process.env.CORS_ORIGINS || "").split(/[\s,]+/).filter(Boolean);

const STAGING_DIR = path.join(registry.STORAGE_ROOT, "staging");
fs.mkdirSync(STAGING_DIR, { recursive: true });

const app = express();
if (CORS_ORIGINS.length) app.use(cors({ origin: CORS_ORIGINS }));

const upload = multer({
  storage: multer.diskStorage({
    destination: STAGING_DIR,
    filename: (req, file, cb) => {
      // Keep the original extension: Collabora picks its import filter from it.
      const ext = path.extname(file.originalname).toLowerCase();
      cb(null, `${crypto.randomUUID()}${ext}`);
    },
  }),
  limits: { fileSize: 100 * 1024 * 1024 },
});

// ------------------------------------------------------- regeneration

const regenTimers = new Map();

async function regeneratePdf(entry) {
  if (entry.kind !== "pdf-derived" || !entry.dirty) return;

  return registry.withLock(entry, async () => {
    if (!entry.dirty) return; // another run got here first
    entry.converting = true;
    entry.dirty = false; // clear before converting

    try {
      const pdf = await convert(entry.editPath, "pdf");
      const { version, filePath } = registry.nextVersionPath(entry);
      await fsp.writeFile(filePath, pdf);
      registry.recordVersion(entry, version, filePath);
      entry.lastError = null;
      console.log(`[regen] ${entry.id} -> v${version} (${pdf.length} bytes)`);
    } catch (err) {
      entry.lastError = err.message;
      entry.dirty = true; // restore so a retry can happen
      console.error(`[regen] ${entry.id} failed:`, err.message);
    } finally {
      entry.converting = false;
      registry.save();
    }
  });
}

function scheduleRegeneration(entry) {
  clearTimeout(regenTimers.get(entry.id));
  regenTimers.set(
    entry.id,
    setTimeout(() => {
      regenTimers.delete(entry.id);
      regeneratePdf(entry);
    }, REGEN_DEBOUNCE_MS)
  );
}

async function flushPdf(entry) {
  clearTimeout(regenTimers.get(entry.id));
  regenTimers.delete(entry.id);
  await regeneratePdf(entry);
  return registry.latestVersion(entry);
}

// -------------------------------------------------------------- upload

app.post("/upload", auth.requireCaller(CALLER_KEYS), upload.single("document"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "No file uploaded." });

  const ext = path.extname(req.file.originalname).toLowerCase();
  const isPdf = ext === ".pdf";

  const entry = registry.create({
    originalName: req.file.originalname,
    kind: isPdf ? "pdf-derived" : "native",
    owner: req.caller,
  });

  try {
    await fsp.rename(req.file.path, entry.originalPath);
  } catch (err) {
    // rename fails across drives - fall back to copy
    await fsp.copyFile(req.file.path, entry.originalPath);
    await fsp.unlink(req.file.path).catch(() => {});
  }

  if (!isPdf) {
    console.log(`[upload] ${entry.id} native ${ext} by ${req.caller}`);
    return res.json({ fileId: entry.id, token: entry.token, name: entry.displayName, mode: "native" });
  }

  // The ingested PDF is version 1 and is never overwritten.
  registry.recordVersion(entry, 1, entry.originalPath);

  try {
    const odg = await registry.withLock(entry, () => convert(entry.originalPath, "odg:draw8"));
    await fsp.writeFile(entry.editPath, odg);
    console.log(`[upload] ${entry.id} converted to ODG (${odg.length} bytes) by ${req.caller}`);
    res.json({ fileId: entry.id, token: entry.token, name: entry.displayName, mode: "editable", version: 1 });
  } catch (err) {
    console.error(`[upload] ${entry.id} conversion failed:`, err.message);
    entry.lastError = err.message;
    entry.kind = "pdf-readonly";
    registry.save();
    res.status(200).json({
      fileId: entry.id,
      token: entry.token,
      name: entry.displayName,
      mode: "view-only",
      version: 1,
      notice: "This PDF could not be prepared for editing. It can be viewed and annotated.",
    });
  }
});

// ------------------------------------------------------------ convert
// One-shot conversion to PDF (e.g. a workflow step that turns Word attachments into PDFs).
// Caller key only, like /upload. Nothing is stored: the file goes to Collabora's convert-to
// service and the PDF comes straight back.
app.post("/convert/pdf", auth.requireCaller(CALLER_KEYS), upload.single("document"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "No file uploaded." });
  const staged = req.file.path;
  try {
    const bytes = await fsp.readFile(staged);
    const form = new FormData();
    form.append("data", new Blob([bytes]), req.file.originalname);
    const answer = await fetch(`${COLLABORA_URL}/cool/convert-to/pdf`, { method: "POST", body: form });
    if (!answer.ok) {
      const detail = (await answer.text().catch(() => "")).slice(0, 300);
      console.error(`[convert] ${req.file.originalname}: Collabora answered ${answer.status} ${detail}`);
      return res.status(502).json({ error: "The file could not be converted to PDF." });
    }
    const pdf = Buffer.from(await answer.arrayBuffer());
    if (pdf.length === 0) return res.status(502).json({ error: "The converted PDF is empty." });
    console.log(`[convert] ${req.file.originalname} -> pdf (${pdf.length} bytes) by ${req.caller}`);
    res.type("application/pdf").send(pdf);
  } catch (err) {
    console.error(`[convert] ${req.file.originalname} failed:`, err.message);
    res.status(502).json({ error: "The file could not be converted to PDF." });
  } finally {
    fsp.unlink(staged).catch(() => {});
  }
});

// ---------------------------------------------------------------- WOPI
// Called by Collabora with the file token in the address. The token is always required, and the file must exist on disk.

app.use("/wopi/files/:id/contents", express.raw({ type: "*/*", limit: "100mb" }));

function wopiFile(req, res) {
  const entry = auth.openFile({ registry, keys: CALLER_KEYS, req, res, allowCaller: false });
  if (!entry) return null;
  if (!entry.editPath || !fs.existsSync(entry.editPath)) {
    res.status(404).send("File missing on disk");
    return null;
  }
  return entry;
}

// 1. CheckFileInfo
// Reads wait for a PutFile still being written (registry.withLock), so callers never see a
// half-written file. Collabora reports "saved" to the page before its PutFile has finished,
// so the host page polls Version here and downloads only after it changes.
app.get("/wopi/files/:id", async (req, res) => {
  const entry = wopiFile(req, res);
  if (!entry) return;

  let stat;
  try {
    stat = await registry.withLock(entry, () => fsp.stat(entry.editPath));
  } catch (err) {
    console.error(`[wopi] ${entry.id} CheckFileInfo failed:`, err.message);
    return res.sendStatus(500);
  }
  const readOnly = entry.kind === "pdf-readonly";

  res.json({
    // The extension here decides which editor Collabora loads: "sample.odg" -> Draw with editable text.
    BaseFileName: entry.editName,
    Size: stat.size,
    Version: String(stat.mtimeMs),
    LastModifiedTime: stat.mtime.toISOString(),

    OwnerId: "ezofis",
    UserId: "ezofis-user",
    UserFriendlyName: "EZOFIS user",

    UserCanWrite: !readOnly,
    UserCanNotWriteRelative: true,
    SupportsUpdate: !readOnly,
    SupportsLocks: false,

    HideUserList: true,
    DisablePrint: true,
    DisableExport: false,
    HideSaveOption: false,
    DisableInactiveMessages: true,
    PostMessageOrigin: "*",
  });
});

// 2. GetFile
app.get("/wopi/files/:id/contents", async (req, res) => {
  const entry = wopiFile(req, res);
  if (!entry) return;
  // Hold the file's lock until the whole file is sent, so a save can't truncate it mid-download.
  await registry.withLock(
    entry,
    () =>
      new Promise((resolve) => {
        res.sendFile(entry.editPath, (err) => {
          if (err && !res.headersSent) res.sendStatus(500);
          resolve();
        });
      })
  );
});

// 3. PutFile
app.post("/wopi/files/:id/contents", async (req, res) => {
  const entry = wopiFile(req, res);
  if (!entry) return;

  if (entry.kind === "pdf-readonly") return res.sendStatus(404);

  if (!req.body || req.body.length === 0) {
    console.warn(`[wopi] ${entry.id} empty PutFile body - refusing`);
    return res.sendStatus(400);
  }

  try {
    await registry.withLock(entry, () => fsp.writeFile(entry.editPath, req.body));
    console.log(`[wopi] ${entry.id} saved ${entry.editName} (${req.body.length} bytes)`);

    if (entry.kind === "pdf-derived") {
      entry.dirty = true;
      registry.save();
      scheduleRegeneration(entry);
    }

    res.sendStatus(200);
  } catch (err) {
    console.error(`[wopi] ${entry.id} PutFile failed:`, err.message);
    res.sendStatus(500);
  }
});

// ------------------------------------------------- app-facing endpoints
// The file token (from /upload) or the owning caller's key opens these.

function fileForApp(req, res) {
  return auth.openFile({ registry, keys: CALLER_KEYS, req, res, allowCaller: true });
}

// Download the current PDF. Forces a conversion first if edits are pending.
app.get("/files/:id/pdf", async (req, res) => {
  const entry = fileForApp(req, res);
  if (!entry) return;

  const latest = await flushPdf(entry);
  if (!latest) return res.status(500).json({ error: entry.lastError || "No PDF available" });

  res.download(latest.filePath, entry.displayName);
});

app.get("/files/:id/pdf-base64", async (req, res) => {
  const entry = fileForApp(req, res);
  if (!entry) return;

  const latest = await flushPdf(entry);
  if (!latest) return res.status(500).json({ error: entry.lastError || "No PDF available" });

  const buffer = await fsp.readFile(latest.filePath);
  res.json({
    fileId: entry.id,
    name: entry.displayName,
    version: latest.version,
    createdAt: latest.createdAt,
    mimeType: "application/pdf",
    size: buffer.length,
    base64: buffer.toString("base64"),
  });
});

app.get("/files/:id/versions", (req, res) => {
  const entry = fileForApp(req, res);
  if (!entry) return;

  res.json({
    name: entry.displayName,
    dirty: entry.dirty,
    converting: entry.converting,
    error: entry.lastError,
    versions: entry.versions.map((v) => ({ version: v.version, createdAt: v.createdAt })),
  });
});

// Poll this after a save to know when the PDF is ready.
app.get("/files/:id/status", (req, res) => {
  const entry = fileForApp(req, res);
  if (!entry) return;

  res.json({
    kind: entry.kind,
    dirty: !!entry.dirty,
    converting: !!entry.converting,
    updatedAt: entry.updatedAt || null,
    error: entry.lastError || null,
  });
});

// The untouched upload, for version history / rollback.
app.get("/files/:id/original", (req, res) => {
  const entry = fileForApp(req, res);
  if (!entry) return;
  res.download(entry.originalPath, entry.originalName);
});

app.get("/health", (_req, res) => res.send("ok"));

// ---------------------------------------------------------------- boot

async function checkCollabora() {
  try {
    const res = await fetch(`${COLLABORA_URL}/hosting/capabilities`);
    const caps = await res.json();
    const ok = caps?.convert_to?.available ?? caps?.["convert-to"]?.available;
    console.log(
      ok
        ? "[startup] Collabora conversion API is available."
        : "[startup] WARNING: conversion API unavailable - check net.post_allow in coolwsd.xml."
    );
  } catch (err) {
    console.error(`[startup] Cannot reach Collabora at ${COLLABORA_URL}:`, err.message);
  }
}

if (require.main === module) {
  if (CALLER_KEYS.size === 0) {
    console.warn("[startup] VIEWER_API_KEYS is empty: nobody can upload. Set it as name=key,name=key.");
  }
  app.listen(PORT, "0.0.0.0", async () => {
    console.log(`WOPI host running on port ${PORT} (${CALLER_KEYS.size} caller key(s))`);
    await checkCollabora();
  });
  process.on("SIGTERM", () => {
    registry.flush();
    process.exit(0);
  });
}

module.exports = { app };
