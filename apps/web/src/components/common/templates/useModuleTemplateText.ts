import { useLingui } from '@lingui/react/macro'
import type { TemplateModule } from '@/api/v6/templates'

/** The words each module's tabs and gallery use. */
const useModuleTemplateText = (module: TemplateModule) => {
  const { t } = useLingui()
  const text: Record<
    TemplateModule,
    {
      heading: string
      mineLabel: string
      newLabel: string
      search: string
      subtext: string
      useLabel: string
    }
  > = {
    agents: {
      heading: t`Ready-to-run AI Agent templates`,
      mineLabel: t`My Agents`,
      newLabel: t`New Agent`,
      search: t`Search agent templates...`,
      subtext: t`Each agent comes pre-configured with extraction fields, guardrails, and lookup tables. Use a template to customize your own copy.`,
      useLabel: t`Use agent template`,
    },
    folders: {
      heading: t`Pre-structured Folder Blueprints`,
      mineLabel: t`My Folders`,
      newLabel: t`New Folder`,
      search: t`Search folder blueprints...`,
      subtext: t`Start with smart folder hierarchies, auto-indexing fields, and retention rules ready for your workflows.`,
      useLabel: t`Use folder blueprint`,
    },
    forms: {
      heading: t`Intake & Portal Form Templates`,
      mineLabel: t`My Forms`,
      newLabel: t`New Form`,
      search: t`Search form templates...`,
      subtext: t`Every form is backed by a Field Table and Lookup validation. Publish internally or embed in a Portal.`,
      useLabel: t`Use form template`,
    },
    tables: {
      heading: t`Start with an enterprise Table template`,
      mineLabel: t`My Tables`,
      newLabel: t`New Table`,
      search: t`Search table templates...`,
      subtext: t`Pre-built schemas, lookup masters, and policy matrices. Click Use template to open your copy in the table builder.`,
      useLabel: t`Use table template`,
    },
    workflows: {
      heading: t`Start from an enterprise workflow template`,
      mineLabel: t`My Workflows`,
      newLabel: t`New Workflow`,
      search: t`Search workflow templates...`,
      subtext: t`Pre-wired with EZOFIS agents, tables, and approval steps. Click Use template to create your own editable copy.`,
      useLabel: t`Use template`,
    },
  }
  return text[module]
}

export default useModuleTemplateText
