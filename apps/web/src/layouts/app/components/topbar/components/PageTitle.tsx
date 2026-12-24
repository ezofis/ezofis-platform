import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useMatches, useNavigate, useParams } from '@tanstack/react-router'
import formApi from '@/api/form/form'
import Badge from '@/components/base/Badge'
import Icon from '@/components/base/icon/Icon'
import Title from '@/components/base/Title'
import useIsGuestShare from '@/hooks/useIsGuestShare'
import useFoldersTopbarStore from '@/pages/folders/stores/useFoldersTopbarStore'
import { useReportBuilderByIdQuery } from '@/pages/report-builder/hooks/useReportBuilderApi'
import requestStore from '@/pages/requests/stores/useRequestStore'
import SettingsBreadcrumbs from '@/pages/settings/components/SettingsBreadcrumbs'
import useSettingsTopbarStore from '@/pages/settings/stores/useSettingsTopbarStore'
import useWorkflowStore from '@/pages/workflows/stores/useWorkflowStore'
import { getRequestBreadcrumbName } from './requestBreadcrumbName'

const PageTitle = () => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const isGuestShare = useIsGuestShare()
  const matches = useMatches()
  const {
    closeNewRequest,
    closeRequest,
    isRequestOpen,
    listWorkflowName,
    newRequest: isNewRequest,
    rawWorkflowData,
    selectedWorkflow,
  } = requestStore((state) => state)
  const { closeBuilder, isBuilderOpen } = useWorkflowStore((state) => state)
  const settingsBreadcrumbs = useSettingsTopbarStore(
    (state) => state.breadcrumbs,
  )
  const settingsNavigate = useSettingsTopbarStore((state) => state.onNavigate)
  const foldersBreadcrumbs = useFoldersTopbarStore((state) => state.breadcrumbs)
  const foldersNavigate = useFoldersTopbarStore((state) => state.onNavigate)

  const routeMatches = matches ?? []
  const current = routeMatches.at(-1)
  const routeId = String(current?.routeId ?? '')
  const isFormEntriesRoute = routeId === '/_app/forms_/$formId/entries'
  const isSettingsRoute =
    routeId === '/_app/settings' || routeId === '/embed/settings'
  const isFoldersRoute =
    routeId === '/_app/folders' ||
    routeId === '/_app/folders_/compare' ||
    routeId === '/embed/folders'
  const isRequestsRoute =
    routeId === '/_app/requests' || routeId === '/embed/requests'
  const isWorkflowsRoute =
    routeId === '/_app/workflows' || routeId === '/embed/workflows'

  const isReportDetailRoute = routeId === '/_app/reports_/$reportId'

  const { formId, reportId } = useParams({ strict: false }) as any
  // Same cached query the report page loads, so this costs no extra request.
  const { data: reportDetail } = useReportBuilderByIdQuery(
    isReportDetailRoute ? reportId : null,
  )
  const { data: formData } = useQuery({
    enabled: !!formId && isFormEntriesRoute,
    queryKey: ['forms', 'detail', formId],
    queryFn: async () => {
      const { data, error } = await formApi.getFormDataById(formId)
      if (error) throw new Error(error)
      return data
    },
  })

  const formName = formData?._json?.settings?.general?.name || formData?.name
  const rawPageTitle = String(current?.staticData?.pageTitle ?? '')

  const localizedPageTitle = (() => {
    if (isFormEntriesRoute && formName) return formName

    switch (rawPageTitle) {
      case 'Dashboard':
        return t`Dashboard`
      case 'Requests':
        return t`Requests`
      case 'Folders':
        return t`Folders`
      case 'Workflows':
        return t`Workflows`
      case 'Forms':
        return t`Forms`
      case 'Form Entries':
        return t`Form Entries`
      case 'Settings':
        return t`Settings`
      case 'Reports':
        return t`Reports`
      case 'Tasks':
        return t`Tasks`
      case 'Trash':
        return t`Trash`
      case 'Help Center':
        return t`Help Center`
      case 'Form Builder':
        return t`Form Builder`
      case 'Workflow Builder':
        return t`Workflow Builder`
      case 'My Account':
        return t`My Account`
      case 'Sign In':
        return t`Sign In`
      case 'Sign Up':
        return t`Sign Up`
      case 'Forgot Password':
        return t`Forgot Password`
      case 'Reset Password':
        return t`Reset Password`
      case 'On Boarding':
        return t`On Boarding`
      case 'Portals':
        return t`Portals`
      case 'Playground':
        return t`Playground`
      case 'Mobile Preview':
        return t`Mobile Preview`
      default:
        return rawPageTitle || t`Untitled`
    }
  })()

  const renderContent = () => {
    if (isWorkflowsRoute && isBuilderOpen) {
      return (
        <div className='flex items-center gap-3'>
          <button
            className='flex items-center text-gray-10 hover:text-gray-13'
            onClick={closeBuilder}
          >
            <Icon className='mr-2' name='lucide:arrow-left' />
            <Title level={3} title={t`Workflow Builder`} />
          </button>
        </div>
      )
    }

    // Inbox, new request and request overview of one workflow all show
    // "Workflows > <workflow name>"; the list-tab badge (Inbox / Sent /
    // Approved) lives in the request header.
    const requestWorkflowName = getRequestBreadcrumbName({
      isNewRequest,
      isRequestOpen,
      listWorkflowName,
      rawWorkflowData,
      selectedWorkflow,
    })
    if (isRequestsRoute && requestWorkflowName) {
      const backToList = () => {
        if (isRequestOpen) closeRequest()
        else if (isNewRequest) closeNewRequest()
      }
      return (
        <SettingsBreadcrumbs
          items={[
            {
              key: isRequestOpen || isNewRequest ? 'workflows' : undefined,
              label: 'Workflows',
            },
            { label: requestWorkflowName },
          ]}
          onNavigate={backToList}
        />
      )
    }

    if (isSettingsRoute && settingsBreadcrumbs?.length) {
      return (
        <SettingsBreadcrumbs
          items={settingsBreadcrumbs}
          onNavigate={settingsNavigate}
        />
      )
    }

    const isFormsListRoute = routeId === '/_app/forms'
    if (
      (isFormsListRoute || isWorkflowsRoute) &&
      settingsBreadcrumbs.length > 1
    ) {
      return (
        <SettingsBreadcrumbs
          items={settingsBreadcrumbs}
          onNavigate={settingsNavigate}
        />
      )
    }

    // Creating or editing a table from the Tables menu: "Tables > <table name>".
    if (routeId === '/_app/tables') {
      const tableBreadcrumbs = settingsBreadcrumbs.filter(
        (item) => item.key !== 'settings',
      )
      if (tableBreadcrumbs.length > 1) {
        return (
          <SettingsBreadcrumbs
            items={tableBreadcrumbs}
            onNavigate={settingsNavigate}
          />
        )
      }
    }

    // Agent detail: "Agents > <agent name>" (the page sets it through the settings topbar store).
    const isAgentDetailRoute =
      routeId === '/_app/agents/$slug/$tab' ||
      routeId === '/_app/agents/$slug/' ||
      routeId === '/_app/agents/new/' ||
      routeId === '/_app/agents/new/$mode'
    if (isAgentDetailRoute && settingsBreadcrumbs.length > 1) {
      return (
        <SettingsBreadcrumbs
          items={settingsBreadcrumbs}
          onNavigate={settingsNavigate}
        />
      )
    }

    // Staff console › Templates › Create / Edit template (the page sets the trail through the settings topbar store).
    if (routeId === '/_app/staff' && settingsBreadcrumbs.length > 1) {
      return (
        <SettingsBreadcrumbs
          items={settingsBreadcrumbs}
          onNavigate={settingsNavigate}
        />
      )
    }

    if (isReportDetailRoute && reportDetail?.name) {
      return (
        <SettingsBreadcrumbs
          items={[
            { key: 'reports', label: t`Report Details` },
            { label: reportDetail.name },
          ]}
          onNavigate={() => void navigate({ to: '/reports' })}
        />
      )
    }

    if (isFoldersRoute && foldersBreadcrumbs?.length) {
      return (
        <SettingsBreadcrumbs
          items={foldersBreadcrumbs}
          // Shared-link sessions: plain text, no navigation.
          onNavigate={isGuestShare ? undefined : foldersNavigate}
        />
      )
    }

    return (
      <div className='flex items-center gap-4'>
        <Title
          level={3}
          title={localizedPageTitle}
          titleClassName='max-md:truncate'
        />
        {routeId === '/_app/staff' && (
          <Badge color='purple' label={t`EZOFIS staff only`} />
        )}
      </div>
    )
  }

  return renderContent()
}

PageTitle.displayName = 'PageTitle'
export default PageTitle
