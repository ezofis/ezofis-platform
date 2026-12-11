import { useLingui } from '@lingui/react/macro'
import { useNavigate } from '@tanstack/react-router'
import { useMemo } from 'react'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import EmptyState from '@/components/base/EmptyState'
import InfoCard from '@/components/base/InfoCard'
import Skeleton from '@/components/base/Skeleton'
import { NEW_AGENT_GUIDES } from '@/constants/pageGuides'
import useIsViewOnly from '@/features/sandbox/useIsViewOnly'
import useSettingsTopbar from '@/pages/settings/hooks/useSettingsTopbar'
import cn from '@/utils/cn'
import { rememberGuideDismissed } from '../guide/guideModel'
import useAgentGuide from '../guide/useAgentGuide'
import useGuideDismissKey from '../guide/useGuideDismissKey'
import useAgentsModule from '../useAgentsModule'
import BlankForm from './BlankForm'
import ImportForm from './ImportForm'
import StartOptions from './StartOptions'
import TemplateGallery from './TemplateGallery'
import { widthOf } from './widthOf'

export type { NewAgentMode } from './widthOf'
import type { NewAgentMode } from './widthOf'

interface Props {
  mode?: NewAgentMode
}

/**
 * New agent (`/agents/new` and `/agents/new/$mode`): pick how to start, then a
 * template, a blank draft or an imported definition. Every path makes a draft.
 * Laid out like the other builders (New Workflow, New Form): a slim header, a
 * page guide on top, then the step.
 */
const NewAgentPage = ({ mode }: Props) => {
  const { i18n, t } = useLingui()
  const navigate = useNavigate()
  const { can, isLoading, visible } = useAgentsModule()
  // Trial ended (view only): everything shows, nothing can be created.
  const viewOnly = useIsViewOnly()
  const guide = useAgentGuide()
  const guideKey = useGuideDismissKey()
  const startGuide = () => {
    rememberGuideDismissed(guideKey, false) // asking for it again undoes "Don't show again"
    guide.start()
  }

  const modeTitles: Record<NewAgentMode, string> = {
    blank: t`From blank`,
    import: t`Import a definition`,
    template: t`From a template`,
  }
  // "Agents > New agent (> how)" in the top bar.
  const breadcrumbs = useMemo(
    () => ({
      items: [
        { key: 'agents', label: t`Agents` },
        ...(mode
          ? [{ key: 'new', label: t`New agent` }, { label: modeTitles[mode] }]
          : [{ label: t`New agent` }]),
      ],
      onNavigate: (key?: string) =>
        void navigate({ to: key === 'new' ? '/agents/new' : '/agents' }),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mode, navigate, t],
  )
  useSettingsTopbar(breadcrumbs)

  const goBack = () => void navigate({ to: mode ? '/agents/new' : '/agents' })
  const canCreate = !isLoading && visible && can('create')
  const pageGuide = NEW_AGENT_GUIDES[mode ?? 'start']

  const header = (
    <div className='flex shrink-0 items-center justify-between gap-3 border-b border-gray-4 bg-surface-primary px-6 py-3.5 shadow-xs'>
      <div className='flex min-w-0 items-center gap-3'>
        <IconButton
          ariaLabel={mode ? t`Back` : t`Back to agents`}
          color='gray'
          icon='lucide:arrow-left'
          size='sm'
          title={mode ? t`Back` : t`Back to agents`}
          variant='ghost'
          onClick={goBack}
        />
        <h2 className='truncate text-sm font-semibold text-gray-12'>
          {mode ? modeTitles[mode] : t`New Agent`}
        </h2>
      </div>
      {!mode && canCreate && !guide.open && (
        <Button
          color='gray'
          data-view-only={viewOnly || undefined}
          disabled={viewOnly}
          icon='lucide:map'
          label={t`Guided first agent`}
          size='sm'
          variant='subtle'
          onClick={startGuide}
        />
      )}
    </div>
  )

  const content = () => {
    if (isLoading)
      return (
        <div aria-busy='true' className='w-full max-w-5xl space-y-4'>
          <Skeleton className='mx-auto h-8 w-72' />
          <div className='grid gap-4 md:grid-cols-3'>
            <Skeleton className='h-60 rounded-xl' />
            <Skeleton className='h-60 rounded-xl' />
            <Skeleton className='h-60 rounded-xl' />
          </div>
        </div>
      )
    if (!visible)
      return (
        <EmptyState
          className='py-10'
          description={t`Ask your account administrator or EZOFIS support to turn it on.`}
          icon='lucide:bot'
          title={t`Agents are not enabled for your account`}
        />
      )
    if (!can('create'))
      return (
        <EmptyState
          className='py-10'
          description={t`You can see agents but not create them. Ask an administrator for access.`}
          icon='lucide:lock'
          primaryActionLabel={t`Back to agents`}
          title={t`You cannot create agents`}
          onPrimaryAction={() => navigate({ to: '/agents' })}
        />
      )
    if (mode === 'template') return <TemplateGallery viewOnly={viewOnly} />
    if (mode === 'blank') return <BlankForm viewOnly={viewOnly} />
    if (mode === 'import') return <ImportForm viewOnly={viewOnly} />
    return <StartOptions viewOnly={viewOnly} />
  }

  return (
    <div className='flex h-full min-h-0 w-full flex-col overflow-hidden bg-surface-primary text-gray-12'>
      {header}
      <div className='flex flex-1 flex-col items-center gap-6 overflow-y-auto p-6 pt-6 sm:pt-8 md:pt-10'>
        {canCreate && mode && (
          <div className={cn('w-full', widthOf(mode))}>
            <InfoCard
              description={i18n._(pageGuide.description)}
              key={mode ?? 'start'}
              title={i18n._(pageGuide.title)}
            />
          </div>
        )}
        {content()}
      </div>
    </div>
  )
}

NewAgentPage.displayName = 'NewAgentPage'
export default NewAgentPage
