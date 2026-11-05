/**
 * Access control for the viewer host.
 *
 * Two kinds of credential:
 *  - A CALLER KEY (header X-Api-Key) identifies a calling system (nonprod, prod, v5). Only a caller with a key may upload.
 *    Keys come from the environment variable VIEWER_API_KEYS, "name=key,name=key". No keys configured = nobody may upload.
 *  - A FILE TOKEN (query access_token or "Authorization: Bearer") opens one file. It is returned by /upload and is what
 *    Collabora and the user's browser present. Nothing else opens a file.
 * A file remembers which caller uploaded it (owner). A caller key only reaches its own files.
 */
const crypto = require("crypto");

/** Constant-time comparison that does not leak the length. Empty values never match. */
function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a === "" || b === "") return false;
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/** "nonprod=abc,v5=def" -> Map(name -> key). Entries without a name or a key are ignored. */
function parseCallerKeys(text) {
  const keys = new Map();
  for (const part of String(text || "").split(",")) {
    const i = part.indexOf("=");
    if (i < 1) continue;
    const name = part.slice(0, i).trim();
    const key = part.slice(i + 1).trim();
    if (name && key) keys.set(name, key);
  }
  return keys;
}

/** The name of the calling system if the request carries a valid caller key, else null. */
function callerOf(req, keys) {
  const given = req.get("x-api-key");
  if (!given) return null;
  let found = null;
  for (const [name, key] of keys) {
    if (safeEqual(given, key)) found = name; // no early exit: every key is compared
  }
  return found;
}

function tokenOf(req) {
  if (typeof req.query.access_token === "string" && req.query.access_token) return req.query.access_token;
  const h = req.get("authorization") || "";
  return h.toLowerCase().startsWith("bearer ") ? h.slice(7).trim() : "";
}

/** Express middleware: only a known calling system may continue. */
function requireCaller(keys) {
  return (req, res, next) => {
    const caller = callerOf(req, keys);
    if (!caller) return res.status(401).json({ error: "A valid X-Api-Key is required." });
    req.caller = caller;
    next();
  };
}

/**
 * Looks up a file and checks the right to open it. Returns the registry entry, or null after sending the error.
 * allowCaller=false (the WOPI routes, called by Collabora) accepts the file token only.
 */
function openFile({ registry, keys, req, res, allowCaller }) {
  const caller = allowCaller ? callerOf(req, keys) : null;
  const entry = registry.get(req.params.id);
  if (!entry) {
    // Do not reveal which ids exist to someone with no credentials at all.
    if (caller || tokenOf(req)) res.status(404).json({ error: "Unknown file" });
    else res.status(401).json({ error: "Credentials required." });
    return null;
  }
  const tokenOk = safeEqual(tokenOf(req), entry.token);
  const callerOk = !!caller && (!entry.owner || entry.owner === caller); // files from before owners existed: any caller
  if (!tokenOk && !callerOk) {
    res.status(401).json({ error: "Invalid credentials." });
    return null;
  }
  return entry;
}

module.exports = { safeEqual, parseCallerKeys, callerOf, tokenOf, requireCaller, openFile };
