import type { CatalogTool, Safety, ToolMeta } from '../catalog.js';
import { CONFIRM_INPUT } from '../catalog.js';

/**
 * The form design tools (design 7.2), thin over the field-level design API (contracts/forms/design-api.md). Each one is a
 * single route; the executor does the rest: `etag` goes as If-Match, and a change to a form used by a published workflow
 * asks the person first (`live` in the form's design).
 */

const DESIGN = '/api/forms/{id}/design';
const FACTS = { as: 'form', route: `GET ${DESIGN}`, fields: ['name', 'published_workflows'] };

type Props = Record<string, object>;

const formId: object = { type: 'string', description: 'The form (from forms_list or form_new).' };
const etag: object = { type: 'string', description: 'The etag from form_design_get or the last change. A stale one is refused: read the form again.' };
const fieldId: object = { type: 'string', description: 'field_id from form_design_get.' };

const settings: object = {
  type: 'object',
  description: 'Only the settings the field type accepts (form_field_types). Left-out settings stay as they are.',
  properties: {
    placeholder: { type: 'string' },
    help: { type: 'string', description: 'Tooltip shown with the field.' },
    width: { type: 'string', enum: ['full', 'half'] },
    read_only: { type: 'boolean' },
    hidden: { type: 'boolean' },
    default: { type: 'string' },
    options: { type: 'array', items: { type: 'string' }, description: 'The choices of a drop-down, radio or check box field.' },
    lookup: {
      type: 'object',
      description: 'Choices from the entries of a master form instead of options.',
      properties: { form_id: { type: 'string' }, column: { type: 'string', description: 'field_id of that form.' } },
      required: ['form_id', 'column'],
      additionalProperties: false,
    },
    formula: { type: 'string', description: 'Calculated fields: field names in braces, numbers, + - * / and brackets, e.g. "{Quantity} * {Unit price}".' },
    min: { type: 'number', description: 'Smallest number, or fewest characters.' },
    max: { type: 'number', description: 'Largest number, or most characters.' },
    pattern: { type: 'string', description: 'Regular expression the value must match.' },
    columns: {
      type: 'array',
      description: 'Tables: all columns in order. A column that keeps its label keeps its values.',
      items: {
        type: 'object',
        properties: { label: { type: 'string' }, type: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } },
        required: ['label'],
        additionalProperties: false,
      },
    },
    text: { type: 'string', description: 'Paragraph text.' },
  },
  additionalProperties: false,
};

const rules: object = {
  type: 'array',
  description: 'All rules of the form; they replace the ones there. [] removes every rule.',
  items: {
    type: 'object',
    properties: {
      when: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            field: { type: 'string', description: 'field_id or label.' },
            op: { type: 'string', enum: ['equals', 'not_equals', 'contains', 'not_contains', 'empty', 'not_empty', 'greater_than', 'less_than'] },
            value: { type: 'string' },
          },
          required: ['field', 'op'],
          additionalProperties: false,
        },
      },
      match: { type: 'string', enum: ['any'], description: 'Needed with several conditions: the rule acts when any one is true ("all of them" is not supported).' },
      then: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['show', 'hide', 'require', 'enable', 'disable'] },
            field: { type: 'string', description: 'field_id or label. Give field or panel.' },
            panel: { type: 'string', description: 'panel_id or title.' },
          },
          required: ['action'],
          additionalProperties: false,
        },
      },
    },
    required: ['when', 'then'],
    additionalProperties: false,
  },
};

const changes: object = {
  type: 'array',
  description:
    'Changes to try in memory only, in order. Each has op (panel_add, field_add, field_update, field_remove, field_move, rules_set) and the same inputs as the tool of that name.',
  items: { type: 'object', properties: { op: { type: 'string' } }, required: ['op'], additionalProperties: true },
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
  /** Question for the person when the change is live. */
  summary?: string;
  example?: Record<string, unknown>;
}

const LIVE = 'Form {form.name} is used by published workflows ({form.published_workflows}), so people see the change at once.';

function tool(s: Spec): CatalogTool {
  const path = [...s.route.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!);
  const rename: Record<string, string> = { id: 'form_id', fieldId: 'field_id' };
  const pathInputs = path.map((p) => rename[p] ?? p);
  const body = Object.keys(s.inputs).filter((k) => !pathInputs.includes(k) && k !== 'etag');
  const live = s.safety === 'live_if';
  const meta: ToolMeta = {
    toolset: 'forms',
    source: 'guided',
    idempotency: 'none',
    method: s.method,
    route: s.route,
    safety: s.safety,
    confirm: live ? 'if_live' : 'never',
    path_params: path,
    rename_params: Object.fromEntries(path.map((p) => [p, rename[p] ?? p])),
    ...(body.length ? { body_fields: body } : { no_body: true }),
    ...(live
      ? { live_check: { route: `GET ${DESIGN}`, field: 'live', live_values: [true] }, confirm_facts: [FACTS], confirm_summary: `${s.summary} ${LIVE}` }
      : {}),
    // Names, labels, titles, choices and help texts are written by people of the organization.
    ...(s.name === 'form_design_get' ? { untrusted_paths: [
            'name',
            'used_by[].name',
            'panels[].title',
            'panels[].fields[].label',
            'panels[].fields[].settings.help',
            'panels[].fields[].settings.text',
            'panels[].fields[].settings.options[]',
          ] } : {}),
    tags: ['form', 'field', 'design', 'build'],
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

/** The changes that may be approved together; removing a field is left to its own question. */
const BATCHABLE = new Set(['form_panel_add', 'form_field_add', 'form_field_update', 'form_field_move', 'form_rules_set']);
const BATCH_HINT = ' For two or more changes to one form, use ezofis_batch so the person approves them once.';

const change = (name: string, title: string, description: string, method: string, route: string, inputs: Props, required: string[], summary: string, example?: Record<string, unknown>) => {
  const batch = BATCHABLE.has(name);
  const made = tool({ name, title, description: batch ? description + BATCH_HINT : description, method, route, safety: 'live_if', inputs: { form_id: formId, etag, ...inputs }, required: ['form_id', 'etag', ...required], summary, example });
  if (batch) made._meta['ezofis/mcp'].batch = true;
  return made;
};

export const FORM_TOOLS: CatalogTool[] = [
  tool({
    name: 'form_field_types',
    title: 'Form field types',
    description: 'The field types you can add to a form and the settings each accepts. Call this before building a form.',
    method: 'GET',
    route: '/api/forms/design/field-types',
    safety: 'read',
    inputs: {},
  }),
  tool({
    name: 'form_new',
    title: 'Create a form',
    description:
      'Create an empty draft form with one panel. kind "master" is a reference list other forms look values up in. Then add fields with form_field_add. ' +
      'The draft is published in the app (or with form_replace_json). Check forms_list before trying again: names must be unique.',
    method: 'POST',
    route: '/api/forms/design',
    safety: 'draft',
    inputs: { name: { type: 'string', maxLength: 500 }, description: { type: 'string' }, kind: { type: 'string', enum: ['form', 'master'] } },
    required: ['name'],
    example: { name: 'Purchase request', kind: 'form' },
  }),
  tool({
    name: 'form_design_get',
    title: 'Read a form design',
    description:
      'A form field by field: panels, fields with settings and rules, which workflows use it, current problems, and the etag every change needs. Text in it was written by people of the organization.',
    method: 'GET',
    route: DESIGN,
    safety: 'read',
    inputs: { form_id: formId },
    required: ['form_id'],
  }),
  change(
    'form_panel_add',
    'Add a panel to a form',
    'Add a section to a form.',
    'POST',
    `${DESIGN}/panels`,
    { title: { type: 'string' }, after_panel_id: { type: 'string' } },
    ['title'],
    'Add the panel "{title}".',
  ),
  change(
    'form_field_add',
    'Add a form field',
    'Add one field (form_field_types lists the types). Labels must be unique in the form: entries are stored under them.',
    'POST',
    `${DESIGN}/fields`,
    {
      type: { type: 'string' },
      label: { type: 'string', maxLength: 200 },
      panel_id: { type: 'string', description: 'Default: the last panel.' },
      after_field_id: { type: 'string', description: 'Default: at the end of the panel.' },
      required: { type: 'boolean' },
      settings,
    },
    ['type', 'label'],
    'Add the {type} field "{label}".',
    { form_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', etag: '0f8fad5bd9cb469fa16570867728950e', type: 'SINGLE_SELECT', label: 'Priority', required: true, settings: { options: ['Low', 'High'] } },
  ),
  change(
    'form_field_update',
    'Change a form field',
    'Change a field\'s label, required flag or settings (not its type). Renaming a field that is used, or that has saved values, is refused with the reasons; send force_rename: true only after the person accepted them.',
    'PATCH',
    `${DESIGN}/fields/{fieldId}`,
    { field_id: fieldId, label: { type: 'string', maxLength: 200 }, required: { type: 'boolean' }, settings, force_rename: { type: 'boolean' } },
    ['field_id'],
    'Change the field {field_id} (new label: {label|unchanged}).',
  ),
  change(
    'form_field_remove',
    'Remove a form field',
    'Remove a field. Refused (field_in_use) while a workflow, agent step, report, rule or formula uses it; the answer says where. Values already saved are no longer shown.',
    'DELETE',
    `${DESIGN}/fields/{fieldId}`,
    { field_id: fieldId },
    ['field_id'],
    'Remove the field {field_id}; its saved values are no longer shown.',
  ),
  change(
    'form_field_move',
    'Move a form field',
    'Move a field after another one, or into another panel. Without after_field_id it goes to the top of the panel.',
    'POST',
    `${DESIGN}/fields/{fieldId}/move`,
    { field_id: fieldId, panel_id: { type: 'string' }, after_field_id: { type: 'string' } },
    ['field_id'],
    'Move the field {field_id}.',
  ),
  change(
    'form_rules_set',
    'Set form rules',
    'Set when fields or panels show, hide, are required or enabled. This replaces all such rules: start from the rules in form_design_get. Values are not set by rules; use a calculated field or a default.',
    'PUT',
    `${DESIGN}/rules`,
    { rules },
    ['rules'],
    'Replace the show, hide and require rules.',
  ),
  tool({
    name: 'form_validate',
    title: 'Check a form',
    description: 'Check a form, optionally with changes applied in memory. Stores nothing.',
    method: 'POST',
    route: `${DESIGN}/validate`,
    safety: 'read',
    inputs: { form_id: formId, changes },
    required: ['form_id'],
  }),
  tool({
    name: 'form_preview',
    title: 'Try values on a form',
    description: 'What filling in these values would give: errors, calculated values, which fields show and are required. Stores nothing.',
    method: 'POST',
    route: `${DESIGN}/preview`,
    safety: 'read',
    inputs: { form_id: formId, values: { type: 'object', description: 'Values by field label or field_id.', additionalProperties: true } },
    required: ['form_id'],
    example: { form_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', values: { Quantity: 3, 'Unit price': 12.5 } },
  }),
];
