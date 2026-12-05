import type { CatalogTool, Safety, ToolMeta } from '../catalog.js';
import { CONFIRM_INPUT } from '../catalog.js';

/**
 * The step-level workflow design tools (design 7.1), thin over the design API (contracts/workflows/design-api.md). Each one
 * is a single route; the executor does the rest: `etag` goes as If-Match, and a change to a published workflow asks the
 * person first (`live` in the workflow's design). Publish, replace and delete are generated from the manifest.
 */

const DESIGN = '/api/workflows/{workflowId}/design';
const FACTS = { as: 'workflow', route: `GET ${DESIGN}`, fields: ['name', 'open_requests'] };
const LIVE = 'The workflow {workflow.name} is published ({workflow.open_requests|unknown} open requests): new requests follow the change at once.';

type Props = Record<string, object>;

const str = (description: string): object => ({ type: 'string', description });
const workflowId = str('The workflow (from workflow_new or workflows_list).');
const etag = str('The etag from workflow_design_get or the last change. A stale one is refused: read the design again.');
const stepId = str('step_id from workflow_design_get.');
const stepName = { type: 'string', minLength: 1, maxLength: 100, description: 'Name of the step, shown to the people who act on it.' };
const afterStepId = str('The step it comes after.');
const wayOut = str('Which way out when that step has several, for example Approve, Reject, SATISFIED or NOT SATISFIED.');

const settings: object = {
  type: 'object',
  description:
    'Only the settings the step type accepts (workflow_step_types). condition: {match: all|any, rules: [{field, op, value}]}. approval: {convert_attachments_to_pdf, document_sign}.',
  additionalProperties: true,
};

const assignees: object = {
  type: 'array',
  description: "Who acts on the step; this replaces the list. Any one of them is enough. At most one form_field.",
  items: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: ['user', 'group', 'form_field'] },
      id: str('User id or e-mail address, or group id or name.'),
      field: str('A field of the workflow form that holds the person.'),
    },
    required: ['kind'],
    additionalProperties: false,
  },
};

const changes: object = {
  type: 'array',
  description:
    'Changes to try in memory only, in order. Each has op (step_add, step_update, step_remove, step_move, connect, disconnect, assignees_set) and the inputs of the matching tool.',
  items: { type: 'object', properties: { op: { type: 'string' } }, required: ['op'], additionalProperties: true },
};

const sample: object = {
  type: 'object',
  description: 'The sample request.',
  properties: {
    fields: { type: 'object', description: 'Form values by field label or id.', additionalProperties: true },
    decisions: { type: 'object', description: 'Which way out to take at a step: {step_id or name: way out}.', additionalProperties: { type: 'string' } },
  },
  additionalProperties: false,
};

/** Names and texts people of the organization wrote. */
const UNTRUSTED: Record<string, string[]> = {
  workflow_design_get: ['name', 'steps[].name', 'steps[].assignees[].name', 'form_fields[].label', 'issues[].text'],
  workflow_validate: ['name', 'issues[].text'],
  workflow_preview: ['path[].name', 'path[].assignees_resolved[]', 'path[].why', 'warnings[]'],
};

interface Spec {
  name: string;
  title: string;
  description: string;
  method: string;
  route: string;
  safety: Safety;
  inputs: Props;
  required?: string[];
  query?: string[];
  /** Question for the person when the change is live. */
  summary?: string;
  example?: Record<string, unknown>;
}

const RENAME: Record<string, string> = { workflowId: 'workflow_id', stepId: 'step_id', connectionId: 'connection_id' };

function tool(s: Spec): CatalogTool {
  const path = [...s.route.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!);
  const pathInputs = path.map((p) => RENAME[p]!);
  const query = s.query ?? [];
  const body = Object.keys(s.inputs).filter((k) => !pathInputs.includes(k) && !query.includes(k) && k !== 'etag');
  const live = s.safety === 'live_if';
  const meta: ToolMeta = {
    toolset: 'workflow_design',
    source: 'guided',
    idempotency: 'none',
    method: s.method,
    route: s.route,
    safety: s.safety,
    confirm: live ? 'if_live' : 'never',
    path_params: path,
    query_params: query,
    rename_params: Object.fromEntries(path.map((p) => [p, RENAME[p]!])),
    ...(body.length ? { body_fields: body } : { no_body: true }),
    ...(live
      ? { live_check: { route: `GET ${DESIGN}`, field: 'live', live_values: [true] }, confirm_facts: [FACTS], confirm_summary: `${s.summary} ${LIVE}` }
      : {}),
    ...(UNTRUSTED[s.name] ? { untrusted_paths: UNTRUSTED[s.name] } : {}),
    tags: ['workflow', 'step', 'design', 'build'],
    ...(s.example ? { example: s.example } : {}),
  };
  return {
    name: s.name,
    title: s.title,
    description: s.description,
    inputSchema: {
      type: 'object',
      properties: { ...s.inputs, ...(live ? { confirm: CONFIRM_INPUT } : {}) },
      ...(s.required?.length ? { required: s.required } : {}),
      additionalProperties: false,
    },
    annotations: { title: s.title, readOnlyHint: s.safety === 'read', destructiveHint: live, idempotentHint: s.safety === 'read', openWorldHint: false },
    _meta: { 'ezofis/mcp': meta },
  };
}

/** The changes that may be approved together; removing a step is left to its own question. */
const BATCHABLE = new Set(['workflow_step_add', 'workflow_step_update', 'workflow_step_move', 'workflow_connect', 'workflow_disconnect', 'workflow_step_assignees_set']);
const BATCH_HINT = ' For two or more changes to one workflow, use ezofis_batch so the person approves them once.';

const change = (s: Omit<Spec, 'safety' | 'inputs' | 'required'> & { inputs: Props; required: string[] }) => {
  const batch = BATCHABLE.has(s.name);
  const made = tool({ ...s, description: batch ? s.description + BATCH_HINT : s.description, safety: 'live_if', inputs: { workflow_id: workflowId, etag, ...s.inputs }, required: ['workflow_id', 'etag', ...s.required] });
  if (batch) made._meta['ezofis/mcp'].batch = true;
  return made;
};

export const WORKFLOW_TOOLS: CatalogTool[] = [
  tool({
    name: 'workflow_step_types',
    title: 'Workflow step types',
    description: 'The step types you can use, their ways out and the settings each accepts. Call this before building a workflow.',
    method: 'GET',
    route: '/api/workflows/design/step-types',
    safety: 'read',
    inputs: {},
  }),
  tool({
    name: 'workflow_new',
    title: 'Create a workflow',
    description:
      'Create a draft workflow with a start and an end step. Then add steps with workflow_step_add, check with workflow_validate and publish with workflow_publish. Names must be unique.',
    method: 'POST',
    route: '/api/workflows/design',
    safety: 'draft',
    inputs: {
      name: { type: 'string', minLength: 1, maxLength: 120, description: 'Name of the workflow.' },
      description: str('What the workflow is for.'),
      start: {
        type: 'object',
        description: 'How requests begin. form needs form_id (see the forms tools), document needs repository_id.',
        properties: {
          kind: { type: 'string', enum: ['form', 'document', 'email', 'manual'] },
          form_id: str('The start form.'),
          repository_id: str('The folder whose documents start requests.'),
        },
        required: ['kind'],
        additionalProperties: false,
      },
    },
    required: ['name', 'start'],
    example: { name: 'Purchase approval', start: { kind: 'form', form_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7' } },
  }),
  tool({
    name: 'workflow_design_get',
    title: 'Read a workflow as steps',
    description: 'The workflow as steps, assignees and ways out, whether it is published, its open problems and the etag you need to change it.',
    method: 'GET',
    route: DESIGN,
    safety: 'read',
    inputs: { workflow_id: workflowId },
    required: ['workflow_id'],
  }),
  change({
    name: 'workflow_step_add',
    title: 'Add a workflow step',
    description:
      'Add an approval, condition or end step on a way out of another step; what that way led to now follows the new step. For an AI agent step use agent_use_attach.',
    method: 'POST',
    route: `${DESIGN}/steps`,
    inputs: { type: { type: 'string', enum: ['approval', 'condition', 'end'] }, name: stepName, after_step_id: afterStepId, way_out: wayOut, settings, assignees },
    required: ['type', 'name', 'after_step_id'],
    summary: 'Add the {type} step {name} after {after_step_id}.',
  }),
  change({
    name: 'workflow_step_update',
    title: 'Change a workflow step',
    description: "Change a step's name or settings. Left-out settings stay as they are.",
    method: 'PATCH',
    route: `${DESIGN}/steps/{stepId}`,
    inputs: { step_id: stepId, name: stepName, settings },
    required: ['step_id'],
    summary: 'Change the step {step_id}.',
  }),
  change({
    name: 'workflow_step_remove',
    title: 'Remove a workflow step',
    description: 'Remove a step. With reconnect (the default) what led to it goes on to where its main way out went.',
    method: 'DELETE',
    route: `${DESIGN}/steps/{stepId}`,
    query: ['reconnect'],
    inputs: { step_id: stepId, reconnect: { type: 'boolean' } },
    required: ['step_id'],
    summary: 'Remove the step {step_id}.',
  }),
  change({
    name: 'workflow_step_move',
    title: 'Move a workflow step',
    description: 'Take a step out of its place and put it after another step.',
    method: 'POST',
    route: `${DESIGN}/steps/{stepId}/move`,
    inputs: { step_id: stepId, after_step_id: afterStepId, way_out: wayOut },
    required: ['step_id', 'after_step_id'],
    summary: 'Move the step {step_id} after {after_step_id}.',
  }),
  change({
    name: 'workflow_connect',
    title: 'Connect two workflow steps',
    description: 'Connect a way out of a step to another step, for example Reject back to an earlier step. A way out already connected is moved.',
    method: 'POST',
    route: `${DESIGN}/connections`,
    inputs: { from_step_id: str('The step the way leaves.'), way_out: wayOut, to_step_id: str('The step it leads to.') },
    required: ['from_step_id', 'way_out', 'to_step_id'],
    summary: 'Send {way_out} of step {from_step_id} to {to_step_id}.',
  }),
  change({
    name: 'workflow_disconnect',
    title: 'Remove a connection',
    description: 'Remove one connection between steps.',
    method: 'DELETE',
    route: `${DESIGN}/connections/{connectionId}`,
    inputs: { connection_id: str('connection_id from the ways_out of workflow_design_get.') },
    required: ['connection_id'],
    summary: 'Remove the connection {connection_id}.',
  }),
  change({
    name: 'workflow_step_assignees_set',
    title: 'Set who acts on a step',
    description: 'Set the users, groups or form field a person step (or the start) goes to. Roles, the initiator, managers and "all must approve" are not supported.',
    method: 'PUT',
    route: `${DESIGN}/steps/{stepId}/assignees`,
    inputs: { step_id: stepId, assignees, policy: { type: 'string', enum: ['any_one'] } },
    required: ['step_id', 'assignees'],
    summary: 'Change who acts on the step {step_id}.',
  }),
  tool({
    name: 'workflow_validate',
    title: 'Check a workflow',
    description: 'Check a workflow, optionally with changes applied in memory. Errors block publishing. Stores nothing.',
    method: 'POST',
    route: `${DESIGN}/validate`,
    safety: 'read',
    inputs: { workflow_id: workflowId, changes },
    required: ['workflow_id'],
  }),
  tool({
    name: 'workflow_preview',
    title: 'Try a sample request',
    description: 'The path a sample request would take and who would act at each step. Creates no request and runs no agent.',
    method: 'POST',
    route: `${DESIGN}/preview`,
    safety: 'read',
    inputs: { workflow_id: workflowId, sample },
    required: ['workflow_id'],
  }),
];
