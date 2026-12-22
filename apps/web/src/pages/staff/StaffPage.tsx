import type { ComponentType } from 'react'
import { useLingui } from '@lingui/react/macro'
import { useNavigate, useSearch } from '@tanstack/react-router'
import EmptyState from '@/components/base/EmptyState'
import Title from '@/components/base/Title'
import useLicensePending from '@/hooks/useLicensePending'
import useStaffAccess from '@/hooks/useStaffAccess'
import cn from '@/utils/cn'
import AgentReleasesSection from './agent-releases/AgentReleasesSection'
import AiGatewaySection from './ai-gateway/AiGatewaySection'
import LicenseCenterSection from './license/LicenseCenterSection'
import TemplateEditorPage from './templates/TemplateEditorPage'
import TemplatesSection from './templates/TemplatesSection'
import DeleteTenantPanel from './tenants/DeleteTenantPanel'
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
  'tenants': TenantsSection,
}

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

  // The template editor is a page of its own, without the console's chrome.
  if (search.section === 'templates' && search.edit)
    return <TemplateEditorPage />

  const current = available.find((s) => s.id === search.section) ?? available[0]
  const Section = sectionComponents[current.id]

  return (
    <div className='flex h-full min-h-0 flex-col gap-4 p-6'>
      <Title
        description={t`Control and monitor the platform. Only EZOFIS staff see this.`}
        level={2}
        title={t`Staff console`}
      />
      <div className='flex min-h-0 flex-1 gap-6'>
        <nav aria-label={t`Staff sections`} className='w-56 shrink-0 space-y-1'>
          {available.map((section) => (
            <button
              key={section.id}
              title={section.description}
              type='button'
              className={cn(
                'w-full rounded-lg px-3 py-2 text-left text-13 font-medium transition-colors',
                section.id === current.id
                  ? 'bg-primary-3 text-primary-11'
                  : 'text-gray-11 hover:bg-gray-3',
              )}
              onClick={() =>
                navigate({ search: { section: section.id }, to: '/staff' })
              }
            >
              {section.title}
              {section.id === 'license' && licensePending > 0 && (
                <span className='ml-2 rounded-full bg-primary-9 px-1.5 text-11 leading-5 font-semibold text-white'>
                  {licensePending}
                </span>
              )}
            </button>
          ))}
        </nav>
        <div
          className={cn(
            'min-w-0 flex-1',
            // Templates keeps its header and tabs fixed and scrolls only the table.
            current.id === 'templates'
              ? 'flex flex-col overflow-hidden'
              : 'overflow-auto',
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
