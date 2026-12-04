import { Catalog, type CatalogTool } from '../catalog.js';
import { FORM_TOOLS } from './forms.js';
import { WORKFLOW_TOOLS } from './workflow.js';

/** Hand-built tool lists by toolset. Their routes are in the manifest as `source: guided`. */
export const GUIDED: { toolset: string; tools: CatalogTool[] }[] = [
  { toolset: 'forms', tools: FORM_TOOLS },
  { toolset: 'workflow_design', tools: WORKFLOW_TOOLS },
];

/**
 * The catalogue plus the hand-built tools, so listing, finding, confirming and calling treat them like generated ones.
 * A toolset's guided tools are added only when the catalogue has that toolset (seeded toolsets offer nothing).
 */
export function withGuidedTools(catalog: Catalog): Catalog {
  const extra = GUIDED.filter((g) => catalog.toolsIn(g.toolset).length > 0)
    .flatMap((g) => g.tools)
    .filter((t) => !catalog.byName.has(t.name));
  if (!extra.length) return catalog;
  return new Catalog({ version: catalog.version, toolsets: catalog.toolsets, polls: catalog.polls, tools: [...catalog.tools, ...extra] });
}
