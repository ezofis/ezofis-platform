import { Catalog, type CatalogTool } from '../catalog.js';
import { FORM_TOOLS } from './forms.js';
import { PORTAL_TOOLS } from './portals.js';
import { WORKFLOW_TOOLS } from './workflow.js';

/** Hand-built tool lists by toolset. Their routes are in the manifest as `source: guided`. */
export const GUIDED: { toolset: string; tools: CatalogTool[] }[] = [
  { toolset: 'forms', tools: FORM_TOOLS },
  { toolset: 'workflow_design', tools: WORKFLOW_TOOLS },
  { toolset: 'portals', tools: PORTAL_TOOLS },
];

/**
 * The catalogue plus the hand-built tools, so listing, finding, confirming and calling treat them like generated ones.
 * A toolset's guided tools are added only when the catalogue offers that toolset: it has generated tools, or is marked
 * ready (a toolset can be all hand-built). Seeded toolsets offer nothing.
 */
export function withGuidedTools(catalog: Catalog): Catalog {
  const offered = (name: string) => catalog.toolsIn(name).length > 0 || catalog.toolsets.some((t) => t.name === name && t.status === 'ready');
  const extra = GUIDED.filter((g) => offered(g.toolset))
    .flatMap((g) => g.tools)
    .filter((t) => !catalog.byName.has(t.name));
  if (!extra.length) return catalog;
  return new Catalog({ version: catalog.version, toolsets: catalog.toolsets, polls: catalog.polls, tools: [...catalog.tools, ...extra] });
}
