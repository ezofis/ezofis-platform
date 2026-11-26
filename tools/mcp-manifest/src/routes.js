// One spelling for a route template, used to match the manifest, OpenAPI, the controllers and the
// API middleware (which must apply the same rule to the endpoint's route pattern):
//   leading "/", no trailing "/", lower case, constraints, defaults, "?" and catch-all "*" removed.
//   "api/Workflows/{id:guid}" -> "/api/workflows/{id}", "{**rest}" -> "{rest}", "{wid?}" -> "{wid}"
export function normalizeRoute(route) {
  let r = String(route).trim();
  r = r.replace(/\{\*{1,2}/g, '{');
  r = r.replace(/\{([^}:=?]+)[^}]*\}/g, '{$1}');
  if (!r.startsWith('/')) r = '/' + r;
  if (r.length > 1) r = r.replace(/\/+$/, '');
  return r.toLowerCase();
}

export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

/** "POST /api/x/{id}" -> { method, route, key } */
export function parseRouteKey(text) {
  const m = String(text).trim().match(/^(GET|POST|PUT|PATCH|DELETE)\s+(\S+)$/);
  if (!m) return null;
  return { method: m[1], route: m[2], key: `${m[1]} ${normalizeRoute(m[2])}` };
}
