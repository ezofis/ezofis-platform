import type { CatalogTool, Safety, ToolMeta } from '../catalog.js';
import { CONFIRM_INPUT } from '../catalog.js';

/**
 * The portal tools (design 7.3), thin over the portal API (`/api/portals`). One route each; `etag` goes as If-Match,
 * publish and unpublish always ask, and a change to a published portal asks because visitors see it at once.
 */

const PORTAL = '/api/portals/{id}';
const FACTS = { as: 'portal', route: `GET ${PORTAL}`, fields: ['name', 'url', 'reach'] };

const portalId: object = { type: 'string', description: 'portal_id from portals_list or portal_create.' };
const etag: object = { type: 'string', description: 'The etag from portal_get or the last change. A stale one is refused: read the portal again.' };
const pageId: object = { type: 'string', description: 'page_id from portal_get.' };
const name: object = { type: 'string', maxLength: 200 };
const slug: object = { type: 'string', maxLength: 60, description: 'Short name: lower-case letters, digits and hyphens. It is not part of the portal link.' };
const audience: object = {
  type: 'string',
  enum: ['public', 'signed_in', 'portal_users'],
  description:
    'How visitors sign in. public: anyone with the link, by a code sent to their email. signed_in: people with an account in the organization. ' +
    'portal_users: people listed in a master form (choose the form and fields in the app, Settings > Portals).',
};
const theme: object = {
  type: 'object',
  description: 'Look of the portal, for example brandName, headerColor, headerTextColor. Keys left out stay as they are.',
  additionalProperties: true,
};
const settings: object = {
  type: 'object',
  description: 'By page kind (portal_page_kinds): start_request {workflow_id}; content {markdown}, shown as plain text; link {url}, https only.',
  properties: { workflow_id: { type: 'string' }, markdown: { type: 'string' }, url: { type: 'string' } },
  additionalProperties: false,
};

// Names, titles, texts and links are written by people of the organization.
const UNTRUSTED = ['name', 'pages[].title', 'pages[].settings.markdown', 'pages[].settings.url', 'theme.brandName', 'issues[].message'];

interface Spec {
  name: string;
  title: string;
  description: string;
  method: string;
  route: string;
  safety: Safety;
  inputs?: Record<string, object>;
  required?: string[];
  /** Question for the person when the call needs confirming. */
  summary?: string;
  untrusted?: string[];
}

const RENAME: Record<string, string> = { id: 'portal_id', pageId: 'page_id' };

function tool(s: Spec): CatalogTool {
  const path = [...s.route.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!);
  const pathInputs = path.map((p) => RENAME[p] ?? p);
  const inputs = s.inputs ?? {};
  const body = Object.keys(inputs).filter((k) => !pathInputs.includes(k) && k !== 'etag');
  const asks = s.safety === 'live' || s.safety === 'live_if';
  const meta: ToolMeta = {
    toolset: 'portals',
    source: 'guided',
    admin_only: true,
    idempotency: 'none',
    method: s.method,
    route: s.route,
    safety: s.safety,
    confirm: s.safety === 'live' ? 'always' : s.safety === 'live_if' ? 'if_live' : 'never',
    path_params: path,
    rename_params: Object.fromEntries(path.map((p) => [p, RENAME[p] ?? p])),
    ...(body.length ? { body_fields: body } : { no_body: true }),
    ...(s.safety === 'live_if' ? { live_check: { route: `GET ${PORTAL}`, field: 'live', live_values: [true] } } : {}),
    ...(asks ? { confirm_facts: [FACTS], confirm_summary: s.summary! } : {}),
    ...(s.untrusted ? { untrusted_paths: s.untrusted } : {}),
    tags: ['portal', 'build'],
  };
  return {
    name: s.name,
    title: s.title,
    description: s.description,
    inputSchema: {
      type: 'object',
      properties: { ...inputs, ...(asks ? { confirm: CONFIRM_INPUT } : {}) },
      ...(s.required?.length ? { required: s.required } : {}),
      additionalProperties: false,
    },
    annotations: { title: s.title, readOnlyHint: s.safety === 'read', destructiveHint: asks, idempotentHint: s.safety === 'read', openWorldHint: false },
    _meta: { 'ezofis/mcp': meta },
  };
}

const wrapped = (prefix: string) => UNTRUSTED.map((p) => (p.startsWith('issues') ? p : `${prefix}.${p}`));

const LIVE = 'Portal {portal.name} is published at {portal.url}, so visitors see the change at once. {portal.reach}';

/** May be sent in `ezofis_batch`. Removing a page is not; portal_update is refused there with audience or slug. */
const BATCHABLE = new Set(['portal_update', 'portal_page_add', 'portal_page_update', 'portal_page_move']);
const BATCH_HINT = ' For two or more changes to one portal, use ezofis_batch so the person approves them once.';

const change = (
  toolName: string,
  title: string,
  description: string,
  method: string,
  route: string,
  inputs: Record<string, object>,
  required: string[],
  summary: string,
) => {
  const batch = BATCHABLE.has(toolName);
  const made = tool({
    name: toolName,
    title,
    description: batch ? description + BATCH_HINT : description,
    method,
    route,
    safety: 'live_if',
    inputs: { portal_id: portalId, etag, ...inputs },
    required: ['portal_id', 'etag', ...required],
    summary: `${summary} ${LIVE}`,
    untrusted: [...wrapped('portal'), 'page.title', 'page.settings.markdown', 'page.settings.url'],
  });
  if (batch) made._meta['ezofis/mcp'].batch = true;
  return made;
};

export const PORTAL_TOOLS: CatalogTool[] = [
  tool({
    name: 'portals_list',
    title: 'List portals',
    description: "The organization's portals with their link, audience and whether they are published.",
    method: 'GET',
    route: '/api/portals',
    safety: 'read',
    untrusted: ['portals[].name'],
  }),
  tool({
    name: 'portal_get',
    title: 'Read a portal',
    description: 'A portal with its pages, look, state, current problems and the etag every change needs. Text in it was written by people of the organization.',
    method: 'GET',
    route: PORTAL,
    safety: 'read',
    inputs: { portal_id: portalId },
    required: ['portal_id'],
    untrusted: UNTRUSTED,
  }),
  tool({
    name: 'portal_page_kinds',
    title: 'Portal page kinds',
    description: 'The kinds of page a portal can have, which can be added today, and their settings.',
    method: 'GET',
    route: '/api/portals/page-kinds',
    safety: 'read',
  }),
  tool({
    name: 'portal_create',
    title: 'Create a portal',
    description: 'Create a draft portal; nobody can open it until portal_publish. Then add a start_request page with portal_page_add.',
    method: 'POST',
    route: '/api/portals',
    safety: 'draft',
    inputs: { name, slug, audience, theme },
    required: ['name'],
    untrusted: wrapped('portal'),
  }),
  change('portal_update', 'Change a portal', "Change a portal's name, slug, audience or look.", 'PATCH', PORTAL, { name, slug, audience, theme }, [], 'Change the portal.'),
  change(
    'portal_page_add',
    'Add a portal page',
    'Add a page: a workflow visitors can start, a block of text, or a link.',
    'POST',
    `${PORTAL}/pages`,
    { kind: { type: 'string', enum: ['start_request', 'content', 'link'] }, title: name, after_page_id: pageId, settings },
    ['kind', 'settings'],
    'Add a {kind} page.',
  ),
  change('portal_page_update', 'Change a portal page', "Change a page's title or settings.", 'PATCH', `${PORTAL}/pages/{pageId}`, { page_id: pageId, title: name, settings }, ['page_id'], 'Change the page {page_id}.'),
  change('portal_page_remove', 'Remove a portal page', 'Remove a page from a portal.', 'DELETE', `${PORTAL}/pages/{pageId}`, { page_id: pageId }, ['page_id'], 'Remove the page {page_id}.'),
  change(
    'portal_page_move',
    'Move a portal page',
    'Move a page after another one. Without after_page_id it goes to the top.',
    'POST',
    `${PORTAL}/pages/{pageId}/move`,
    { page_id: pageId, after_page_id: pageId },
    ['page_id'],
    'Move the page {page_id}.',
  ),
  tool({
    name: 'portal_validate',
    title: 'Check a portal',
    description: 'Check that the workflows exist, are published and can be started by portal visitors, and that sign-in is set up. Stores nothing.',
    method: 'POST',
    route: `${PORTAL}/validate`,
    safety: 'read',
    inputs: { portal_id: portalId },
    required: ['portal_id'],
  }),
  tool({
    name: 'portal_preview_link',
    title: 'Preview a portal',
    description: 'A link, good for one hour, that shows the portal even while it is a draft. Visitors can sign in only once it is published. Give it only to the person.',
    method: 'POST',
    route: `${PORTAL}/preview-link`,
    safety: 'read',
    inputs: { portal_id: portalId },
    required: ['portal_id'],
  }),
  tool({
    name: 'portal_publish',
    title: 'Publish a portal',
    description: 'Make a portal reachable by its link. Refused while portal_validate has errors.',
    method: 'POST',
    route: `${PORTAL}/publish`,
    safety: 'live',
    inputs: { portal_id: portalId, etag },
    required: ['portal_id', 'etag'],
    summary: 'Publish portal {portal.name} at {portal.url}. {portal.reach}',
    untrusted: wrapped('portal'),
  }),
  tool({
    name: 'portal_unpublish',
    title: 'Unpublish a portal',
    description: 'Take a portal offline: its link stops working until it is published again.',
    method: 'POST',
    route: `${PORTAL}/unpublish`,
    safety: 'live',
    inputs: { portal_id: portalId, etag },
    required: ['portal_id', 'etag'],
    summary: 'Unpublish portal {portal.name}. The link {portal.url} stops working for visitors.',
    untrusted: wrapped('portal'),
  }),
];
