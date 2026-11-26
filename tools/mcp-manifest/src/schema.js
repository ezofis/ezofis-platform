// OpenAPI 3.0 schema -> JSON Schema 2020-12 for an MCP tool's inputSchema: $refs inlined,
// `nullable` turned into a "null" type, read-only properties left out (they are never inputs).

const DROP = new Set(['xml', 'discriminator', 'externalDocs', 'example', 'nullable', 'readOnly', 'writeOnly', 'deprecated']);

export function makeResolver(openapi) {
  const schemas = openapi.components?.schemas ?? {};

  function convert(schema, stack = []) {
    if (!schema || typeof schema !== 'object') return {};
    if (schema.$ref) {
      const name = schema.$ref.replace('#/components/schemas/', '');
      if (stack.includes(name)) return { type: 'object', description: `${name} (nested; same shape as its parent)` };
      const target = schemas[name];
      if (!target) throw new Error(`Unknown $ref ${schema.$ref}`);
      return convert(target, [...stack, name]);
    }
    const out = {};
    for (const [k, v] of Object.entries(schema)) {
      if (DROP.has(k)) continue;
      if (k === 'properties') {
        const props = {};
        for (const [pk, pv] of Object.entries(v)) {
          if (pv?.readOnly) continue;
          props[pk] = convert(pv, stack);
        }
        out.properties = props;
      } else if (k === 'items' || k === 'not') out[k] = convert(v, stack);
      else if (k === 'additionalProperties') out[k] = typeof v === 'object' ? convert(v, stack) : v;
      else if (k === 'allOf' || k === 'anyOf' || k === 'oneOf') out[k] = v.map((s) => convert(s, stack));
      else out[k] = v;
    }
    if (schema.example !== undefined) out.examples = [schema.example];
    if (schema.nullable) {
      if (typeof out.type === 'string') out.type = [out.type, 'null'];
      else if (!out.type && !out.allOf && !out.anyOf && !out.oneOf) {
        // a nullable $ref-like object: leave as is
      } else if (out.allOf || out.anyOf || out.oneOf) {
        return { anyOf: [out, { type: 'null' }] };
      }
    }
    if (out.required && out.properties) {
      out.required = out.required.filter((r) => r in out.properties);
      if (!out.required.length) delete out.required;
    }
    return out;
  }

  return { convert };
}
