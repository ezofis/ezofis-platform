// Reads the API controllers' attributes (no compiler needed) to find every route with its
// authorization: anonymous, EZOFIS staff, Tenant Admin or signed in. The OpenAPI document does not
// carry this, and it leaves out [ApiExplorerSettings(IgnoreApi = true)] routes, so the completeness
// check uses both.
import fs from 'node:fs';
import path from 'node:path';
import { normalizeRoute } from './routes.js';

function listFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else if (entry.name.endsWith('.cs')) out.push(full);
  }
  return out.sort();
}

function stripComments(text) {
  return (
    text
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
      // a trailing "// note" after code (not "//" inside a string such as a URL)
      .replace(/(\S)\s+\/\/[^"\n]*$/gm, '$1')
  );
}

/** Walks "[...]" blocks at the start of `text`; returns { blocks, rest } or null when a block is unfinished. */
function leadingBlocks(text) {
  const blocks = [];
  let rest = text.trim();
  while (rest.startsWith('[')) {
    let depth = 0;
    let quote = false;
    let end = -1;
    for (let i = 0; i < rest.length; i++) {
      const ch = rest[i];
      if (ch === '"') quote = !quote;
      if (quote) continue;
      if (ch === '[') depth++;
      if (ch === ']' && --depth === 0) {
        end = i;
        break;
      }
    }
    if (end < 0) return null;
    blocks.push(rest.slice(1, end));
    rest = rest.slice(end + 1).trim();
  }
  return { blocks, rest };
}

/** "A, B(x, y)" -> ["A", "B(x, y)"], short names: "Microsoft.X.AllowAnonymous" -> "AllowAnonymous". */
function splitAttributes(inner) {
  const parts = [];
  let depth = 0;
  let quote = false;
  let cur = '';
  for (const ch of inner) {
    if (ch === '"') quote = !quote;
    if (!quote && ch === '(') depth++;
    if (!quote && ch === ')') depth--;
    if (!quote && depth === 0 && ch === ',') {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  parts.push(cur);
  return parts.map((a) => a.trim().replace(/^(?:[A-Za-z_]\w*\.)+(?=[A-Za-z_]\w*)/, '')).filter(Boolean);
}

const CLASS_DECL = /\bclass\s+(\w+)/;
const METHOD_DECL = /^(?:public|internal|protected|private)\b[^=;]*?\b(\w+)\s*(?:<[^>]*>)?\s*\(/;

/** Declarations with the attributes written above them: [{ kind: 'class' | 'method', name, attrs }] */
function declarations(text) {
  const decls = [];
  let pending = [];
  let buffer = '';
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (buffer) line = `${buffer} ${line}`;
    buffer = '';
    if (!line) continue;
    if (line.startsWith('[')) {
      const parsed = leadingBlocks(line);
      if (!parsed) {
        buffer = line; // attribute continues on the next line
        continue;
      }
      for (const b of parsed.blocks) pending.push(...splitAttributes(b));
      line = parsed.rest;
      if (!line) continue;
    }
    const c = line.match(CLASS_DECL);
    if (c && /^(?:public|internal|sealed|abstract|static|partial|\s)*class\b/.test(line.replace(/^(public|internal)\s+/, ''))) {
      decls.push({ kind: 'class', name: c[1], attrs: pending });
    } else {
      const m = line.match(METHOD_DECL);
      if (m && !c) decls.push({ kind: 'method', name: m[1], attrs: pending });
    }
    pending = [];
  }
  return decls;
}

function routeOf(attr) {
  const r = attr.match(/^Route\s*\(\s*"([^"]*)"/);
  return r ? r[1] : null;
}

const HTTP = /^Http(Get|Post|Put|Patch|Delete)\b\s*(?:\(\s*(?:"([^"]*)")?[^)]*\))?\s*$/;

function authOf(attrs) {
  let auth = null;
  for (const a of attrs) {
    if (a === 'AllowAnonymous') return 'anonymous';
    const p = a.match(/^Authorize\s*\(\s*(?:Policy\s*=\s*)?(?:AuthorizationPolicies\.)?"?(\w+)"?/);
    if (p) auth = p[1];
    else if (/^Authorize\b/.test(a) && !auth) auth = 'Authenticated';
  }
  return auth;
}

/**
 * Every route declared in the controllers folder:
 * [{ method, route, key, controller, auth, hidden, alias }]
 *   auth: 'anonymous' | 'PlatformStaff' | 'Admin' | 'TenantUser' | 'AnyAuthenticated' | 'Authenticated' | null
 *   hidden: [ApiExplorerSettings(IgnoreApi = true)], so not in the OpenAPI document
 *   alias: the route comes from a second [Route] on the controller
 */
export function scanControllers(dir) {
  const files = listFiles(dir);
  const classes = new Map();
  const parsed = [];
  for (const file of files) {
    const decls = declarations(stripComments(fs.readFileSync(file, 'utf8')));
    parsed.push({ file, decls });
    for (const d of decls) {
      if (d.kind !== 'class' || !d.name.endsWith('Controller')) continue;
      const c = classes.get(d.name) || { routes: [], attrs: [] };
      c.attrs.push(...d.attrs);
      for (const a of d.attrs) if (routeOf(a) !== null) c.routes.push(routeOf(a));
      classes.set(d.name, c);
    }
  }

  const routes = [];
  for (const { file, decls } of parsed) {
    let current = null;
    for (const d of decls) {
      if (d.kind === 'class') {
        current = d.name.endsWith('Controller') ? d.name : null;
        continue;
      }
      if (!current) continue;
      const cls = classes.get(current);
      const verbs = [];
      const methodRoutes = [];
      for (const a of d.attrs) {
        const h = a.match(HTTP);
        if (h) verbs.push({ method: h[1].toUpperCase(), template: h[2] ?? null });
        if (routeOf(a) !== null) methodRoutes.push(routeOf(a));
      }
      if (!verbs.length) continue;
      const methodAuth = authOf(d.attrs);
      const auth = methodAuth === 'anonymous' ? 'anonymous' : methodAuth || authOf(cls.attrs);
      const hidden = [...cls.attrs, ...d.attrs].some((a) => /^ApiExplorerSettings\s*\(\s*IgnoreApi\s*=\s*true/.test(a));
      const token = current.replace(/Controller$/, '');
      const bases = cls.routes.length ? cls.routes : [''];
      for (const v of verbs) {
        const tails = v.template !== null ? [v.template] : methodRoutes.length ? methodRoutes : [''];
        for (const tail of tails) {
          bases.forEach((base, i) => {
            let full;
            if (tail.startsWith('/') || tail.startsWith('~/')) full = tail.replace(/^~?\//, '');
            else full = [base, tail].filter(Boolean).join('/');
            full = '/' + full.replace(/\[controller\]/gi, token).replace(/\[action\]/gi, d.name);
            routes.push({
              method: v.method,
              route: full,
              key: `${v.method} ${normalizeRoute(full)}`,
              controller: path.relative(dir, file).replace(/\\/g, '/').replace(/\.cs$/, ''),
              auth,
              hidden,
              alias: i > 0,
            });
          });
        }
      }
    }
  }
  return routes;
}
