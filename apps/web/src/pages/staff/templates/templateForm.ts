import type { StaffTemplate, TemplateModule } from '@/api/v6/templates'
import { splitSteps } from '@/components/common/templates/TemplateSteps'

export type TemplateForm = {
  badge: string
  category: string
  description: string
  icon: string
  isActive: boolean
  isNew: boolean
  key: string
  sortOrder: number
  steps: string[]
  tags: string[]
  title: string
}

/** What each module's card shows, so the editor asks only for those parts. `separator` joins the steps into the card's one line. */
export const MODULE_FIELDS: Record<
  TemplateModule,
  { badge?: boolean; separator?: string; steps?: boolean; tags?: boolean }
> = {
  agents: { badge: true, tags: true },
  folders: { separator: ' / ', steps: true },
  forms: { badge: true },
  tables: { separator: ' · ', steps: true },
  workflows: { separator: ' → ', steps: true, tags: true },
}

export const emptyForm = (sortOrder: number): TemplateForm => ({
  badge: '',
  category: '',
  description: '',
  icon: 'description',
  isActive: true,
  isNew: true,
  // New templates get a generated id; staff never type one.
  key: crypto.randomUUID(),
  sortOrder,
  steps: [],
  tags: [],
  title: '',
})

export const toForm = (tpl: StaffTemplate): TemplateForm => ({
  badge: tpl.badge ?? '',
  category: tpl.category,
  description: tpl.description,
  icon: tpl.icon,
  isActive: tpl.isActive,
  isNew: false,
  key: tpl.key,
  sortOrder: tpl.sortOrder,
  steps: splitSteps(tpl.strip),
  tags: tpl.tags,
  title: tpl.title,
})

export const slug = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)

/** The card's one-line `strip` from the steps. */
export const joinSteps = (module: TemplateModule, steps: string[]) =>
  steps
    .map((x) => x.trim())
    .filter(Boolean)
    .join(MODULE_FIELDS[module].separator ?? ' → ')

export const iconLabel = (key: string) =>
  key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
