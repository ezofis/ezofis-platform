import type { ComponentType } from 'react'
import { useLingui } from '@lingui/react/macro'
import { useNavigate, useSearch } from '@tanstack/react-router'
import EmptyState from '@/components/base/EmptyState'
import useLicensePending from '@/hooks/useLicensePending'
import useStaffAccess from '@/hooks/useStaffAccess'
import cn from '@/utils/cn'
import AgentReleasesSection from './agent-releases/AgentReleasesSection'
import AiGatewaySection from './ai-gateway/AiGatewaySection'
import LicenseCenterSection from './license/LicenseCenterSection'
import TemplateEditorPage from './templates/TemplateEditorPage'
import TemplatesSection from './templates/TemplatesSection'
import DeleteTenantPanel from './tenants/DeleteTenantPanel'
import TenantListSection from './tenants/TenantListSection'
import TenantsSection from './tenants/TenantsSection'

/**
 * The staff console: one place for EZOFIS staff to control and watch the platform. Each section is a page in this
 * folder, listed by the API (`GET /api/admin/staff/me`) and mapped to a component here. To add one (activity logs,
 * tenants, service health): build the section, add it to the API's section list, and register it below.
 */
const sectionComponents: Record<string, ComponentType> = {
  'agent-releases': AgentReleasesSection,
  'ai-gateway': AiGatewaySection,
  'delete-tenants': DeleteTenantPanel,
  'license': LicenseCenterSection,
  'templates': TemplatesSection,
  'tenant-list': TenantListSection,
  'tenants': TenantsSection,
}

type SectionInfo = { description: string; id: string; title: string }

/** The top tabs. Every section sits under one; a section the API adds later and this list does not know goes under "More". */
const sectionGroup: Record<string, string> = {
  'agent-releases': 'tenants',
  'ai-gateway': 'ai',
  'delete-tenants': 'tenants',
  'license': 'tenants',
  'templates': 'templates',
  'tenant-list': 'tenants',
  'tenants': 'tenants',
}

/** The order of the sections inside a top tab (its side list). */
const sectionOrder = [
  'ai-gateway',
  'templates',
  'tenant-list',
  'tenants',
  'license',
  'agent-releases',
  'delete-tenants',
]

/** Reached from a tenant's page (its tabs and menu), not listed on the left. */
const detailSections = new Set([
  'agent-releases',
  'delete-tenants',
  'license',
  'tenants',
])

/** Sections that lay out their own header and scroll area. */
const fullHeight = new Set(['ai-gateway', 'templates', 'tenant-list'])

const groupOrder = ['ai', 'tenants', 'templates', 'more']

const rank = (id: string) => {
  const i = sectionOrder.indexOf(id)
  return i === -1 ? sectionOrder.length : i
}

const groupSections = (sections: SectionInfo[]) =>
  groupOrder
    .map((key) => ({
      items: sections
        .filter((s) => (sectionGroup[s.id] ?? 'more') === key)
        .sort((a, b) => rank(a.id) - rank(b.id)),
      key,
    }))
    .filter((g) => g.items.length > 0)

const StaffPage = () => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const search = useSearch({ strict: false }) as {
    edit?: string
    section?: string
  }
  const { isLoading, isStaff, sections } = useStaffAccess()
  const licensePending = useLicensePending()

  if (isLoading) return null

  // The template editor is a page of its own, without the console's chrome.
  if (search.section === 'templates' && search.edit)
    return <TemplateEditorPage />

  const available = sections.filter((s) => sectionComponents[s.id])
  if (!isStaff || available.length === 0) {
    return (
      <div className='p-6'>
        <EmptyState
          description={t`This area is only for EZOFIS platform staff.`}
          icon='lucide:lock'
          title={t`Not available`}
        />
      </div>
    )
  }

  const current = available.find((s) => s.id === search.section) ?? available[0]
  const Section = sectionComponents[current.id]

  // Top tabs, as in the design: AI gateway and Tenants. The sections of a tab are listed on its left.
  const groups = groupSections(available)
  const currentGroup =
    groups.find((g) => g.items.some((i) => i.id === current.id)) ?? groups[0]
  const groupLabels: Record<string, string> = {
    ai: t`AI gateway`,
    more: t`More`,
    templates: t`Templates`,
    tenants: t`Tenants`,
  }
  const headingText: Record<string, string> = {
    'ai-gateway': t`Manage the models, defaults, routing and decisions for every AI request.`,
    'templates': t`The templates every customer sees in the Templates tab of each module.`,
    'tenant-list': t`Every customer tenant. Open one to see its usage, models, agents, license, keys and approvals, or to delete it.`,
  }
  const go = (section: string) =>
    navigate({ search: { section }, to: '/staff' })

  return (
    <div className='flex h-full min-h-0 flex-col'>
      <nav
        aria-label={t`Staff sections`}
        className='flex flex-wrap items-center border-b border-gray-4 bg-surface px-6'
      >
        {groups.map((group) => (
          <button
            key={group.key}
            type='button'
            className={cn(
              'mr-6 -mb-px border-b-2 px-0.5 py-2.5 text-14 transition-colors',
              group.key === currentGroup.key
                ? 'border-primary-9 font-semibold text-gray-13'
                : 'border-transparent font-medium text-gray-10 hover:text-gray-13',
            )}
            onClick={() => go(group.items[0].id)}
          >
            {groupLabels[group.key]}
            {group.key === 'tenants' && licensePending > 0 && (
              <span className='ml-2 rounded-full bg-gold-3 px-1.5 text-11 leading-5 font-semibold text-gold-11'>
                {licensePending}
              </span>
            )}
          </button>
        ))}
        {headingText[current.id] && (
          <p className='ml-2 min-w-0 truncate border-l border-gray-4 py-1 pl-6 text-13 text-gray-10'>
            {headingText[current.id]}
          </p>
        )}
      </nav>
      <div className='flex min-h-0 min-w-0 flex-1'>
        {currentGroup.items.filter((i) => !detailSections.has(i.id)).length >
          1 && (
          <aside className='w-52 shrink-0 overflow-auto p-6 pr-0'>
            <div className='mb-2 px-3 text-11 font-semibold tracking-wide text-gray-10 uppercase'>
              {groupLabels[currentGroup.key]}
            </div>
            <ul className='space-y-1'>
              {currentGroup.items
                .filter((i) => !detailSections.has(i.id))
                .map((section) => (
                  <li key={section.id}>
                    <button
                      title={section.description}
                      type='button'
                      className={cn(
                        'flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-14 transition-colors',
                        section.id === current.id
                          ? 'bg-primary-2 font-semibold text-primary-11'
                          : 'text-gray-11 hover:bg-gray-2 hover:text-gray-13',
                      )}
                      onClick={() => go(section.id)}
                    >
                      {section.title}
                      {section.id === 'license' && licensePending > 0 && (
                        <span className='rounded-full bg-primary-9 px-1.5 text-11 leading-5 font-semibold text-white'>
                          {licensePending}
                        </span>
                      )}
                    </button>
                  </li>
                ))}
            </ul>
          </aside>
        )}
        <div
          className={cn(
            'min-h-0 min-w-0 flex-1',
            !fullHeight.has(current.id) && 'overflow-auto p-6',
          )}
        >
          <Section />
        </div>
      </div>
    </div>
  )
}

StaffPage.displayName = 'StaffPage'
export default StaffPage
