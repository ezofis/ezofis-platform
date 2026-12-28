import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { useEffect, useRef, useState } from 'react'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputText from '@/components/base/inputs/InputText'
import Tab from '@/components/base/tabs/Tab'
import Tabs from '@/components/base/tabs/Tabs'
import cn from '@/utils/cn'
import type { PanelChrome, PanelIssue, PanelTab } from './types'
import { ASK_AI_ENABLED } from '../../utils/askAi'
import StepAiBox from '../ask-ai/StepAiBox'
import {
  SectionsFlat,
  SectionsOpenByDefault,
} from '../settings/common/SettingsSection'
import NewStepCard from './NewStepCard'
import StepTag from './StepTag'
import useFocusNewField from './useFocusNewField'

interface Props<TabId extends string> {
  activeTab: TabId
  children: ReactNode
  chrome: PanelChrome
  /** True once the step has been changed since the panel opened. */
  edited: boolean
  issues: PanelIssue<TabId>[]
  /** One line under the step name, such as the step type. */
  subtitle: string
  tabs: PanelTab<TabId>[]
  /** A view of its own (the agent's Test view): no tabs and no AI box, as in the design. */
  focused?: boolean
  /** Extra footer buttons, before Cancel (for example, Test). */
  footerActions?: ReactNode
  /** Colours the header icon square by outcome (End steps: completed green, rejected red) instead of the step colour. */
  iconTone?: 'green' | 'red'
  /** Show "This step is ready to run" as a full-width green bar instead of the small badge (the email step's design). */
  readyBanner?: boolean
  /** When set, "Save step" is greyed out and this short reason replaces "Edited" in the footer. */
  saveBlockedReason?: string
  onTabChange: (tab: TabId) => void
}

/**
 * The shared layout for a step's settings: header (name, status), tabs with
 * "to fix" badges, a scrolling body and a footer with Cancel and Save step.
 * The step panel decides the tabs, the issues and what each tab shows.
 */
export default function NodePanelShell<TabId extends string>({
  activeTab,
  children,
  chrome,
  edited,
  focused = false,
  footerActions,
  iconTone,
  issues,
  readyBanner = false,
  saveBlockedReason,
  subtitle,
  tabs,
  onTabChange,
}: Props<TabId>) {
  const { t } = useLingui()
  // Kept here, not in the tab body, so switching tabs doesn't reset them.
  const [aiOpen, setAiOpen] = useState(true)
  const panelRef = useRef<HTMLDivElement>(null)
  // A field added with an "Add …" button is scrolled to and focused.
  useFocusNewField(panelRef, t`Add`, activeTab)
  /**
   * "Fix it" opens the issue's tab, then scrolls to the card that needs the
   * change and highlights it for a moment. Without a marked card it goes to
   * the tab's first card.
   */
  const fixIssue = (issue: PanelIssue<TabId>) => {
    onTabChange(issue.tab)
    window.setTimeout(() => {
      const panel = panelRef.current
      if (!panel) return
      const target =
        (issue.spot &&
          panel.querySelector<HTMLElement>(`[data-fix-id="${issue.spot}"]`)) ||
        panel.querySelector<HTMLElement>('section:not([data-ai-box])')
      if (!target) return
      target.scrollIntoView({ behavior: 'smooth', block: 'center' })
      target.classList.add('wf-fix-flash')
      window.setTimeout(() => target.classList.remove('wf-fix-flash'), 1800)
    }, 120)
  }
  const [aiDismissed, setAiDismissed] = useState<string[]>([])
  const firstIssue = issues[0]
  const firstMessage = firstIssue?.message ?? ''
  const issueCount = issues.length
  const issueText = !firstIssue
    ? ''
    : issueCount === 1
      ? t`1 thing to finish: ${firstMessage}`
      : t`${issueCount} things to finish. First: ${firstMessage}`

  return (
    <div className='flex h-full min-h-0 flex-col font-inter text-gray-12'>
      <header className='flex shrink-0 flex-col gap-3.5 px-5 pt-4.5 pb-3.5'>
        <div className='flex items-center gap-3'>
          <StepIcon
            icon={chrome.icon}
            iconColor={chrome.iconColor}
            tone={iconTone}
          />
          <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
            <div className='flex min-w-0 items-center gap-1.5'>
              <StepTitle title={chrome.title} onRename={chrome.onRename} />
              {/* Ready is a small badge by the title; only problems get the full-width banner. */}
              {!firstIssue && !readyBanner && (
                <span
                  className='animate-in fade-in flex shrink-0 items-center gap-1 rounded-full border border-green-6 bg-green-2 px-2 py-0.5 text-12 font-medium text-green-11'
                  title={t`This step is ready to run`}
                >
                  <Icon className='size-3.5' name='lucide:circle-check' />
                  {t`Ready`}
                </span>
              )}
            </div>
            <span className='truncate text-12 text-gray-10'>{subtitle}</span>
          </div>
          <div className='flex shrink-0 items-center gap-0.5'>
            <IconButton
              ariaLabel={t`Previous step`}
              color='gray'
              disabled={!chrome.onPrev}
              icon='lucide:chevron-left'
              size='lg'
              tooltip={t`Previous step`}
              variant='ghost'
              onClick={chrome.onPrev}
            />
            <IconButton
              ariaLabel={t`Next step`}
              color='gray'
              disabled={!chrome.onNext}
              icon='lucide:chevron-right'
              size='lg'
              tooltip={t`Next step`}
              variant='ghost'
              onClick={chrome.onNext}
            />
            {chrome.onDelete ? (
              <IconButton
                ariaLabel={t`Delete step`}
                color='red'
                icon='lucide:trash-2'
                size='lg'
                tooltip={t`Delete step`}
                variant='ghost'
                onClick={chrome.onDelete}
              />
            ) : null}
            <IconButton
              ariaLabel={t`Close settings`}
              color='gray'
              icon='lucide:x'
              size='lg'
              tooltip={t`Close settings`}
              variant='ghost'
              onClick={chrome.onClose}
            />
          </div>
        </div>

        {firstIssue ? (
          <button
            className='animate-in fade-in flex items-center gap-2.5 rounded-lg border border-orange-6 bg-orange-2 px-3 py-2.5 text-left text-13 font-medium text-orange-11 transition-colors duration-200 hover:bg-orange-3 active:scale-[0.99]'
            type='button'
            onClick={() => fixIssue(firstIssue)}
          >
            <Icon className='size-4.5 shrink-0' name='lucide:triangle-alert' />
            <span className='flex-1'>{issueText}</span>
            <span className='font-semibold underline'>{t`Fix it`}</span>
          </button>
        ) : readyBanner ? (
          <div className='animate-in fade-in flex items-center gap-2.5 rounded-lg border border-green-6 bg-green-2 px-3 py-2.5 text-13 font-medium text-green-11'>
            <Icon className='size-4.5 shrink-0' name='lucide:circle-check' />
            {t`This step is ready to run`}
          </div>
        ) : null}
      </header>

      <div
        className={cn('shrink-0 border-b border-gray-3', focused && 'hidden')}
      >
        <Tabs
          color='primary'
          listClassName='flex-nowrap gap-1 overflow-x-auto px-3 [scrollbar-width:none]'
          tabClassName='h-11 !px-2.5 whitespace-nowrap !text-wf-ink data-[active]:!text-wf-brand data-[active]:font-semibold'
          value={activeTab}
          onChange={(value) => value && onTabChange(value as TabId)}
        >
          {tabs.map((tab) => {
            const fixCount = issues.filter((i) => i.tab === tab.id).length
            return (
              <Tab
                key={tab.id}
                value={tab.id}
                label={
                  <span
                    className={cn(
                      'flex items-center gap-1.5',
                      fixCount > 0 && 'text-wf-warning',
                    )}
                  >
                    {tab.label}
                    {fixCount > 0 ? (
                      <StepTag color='warning'>{t`Fix ${fixCount}`}</StepTag>
                    ) : tab.count !== undefined ? (
                      <Badge
                        className='h-5 rounded-full px-1.5 text-11 font-semibold'
                        label={tab.count}
                      />
                    ) : null}
                  </span>
                }
              />
            )
          })}
        </Tabs>
      </div>

      <div
        className='animate-in fade-in flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto bg-surface-muted p-5 duration-200'
        key={activeTab}
        ref={panelRef}
        role='tabpanel'
      >
        <NewStepCard />
        {ASK_AI_ENABLED && !focused && (
          <StepAiBox
            dismissed={aiDismissed}
            isOpen={aiOpen}
            issues={issues}
            onDismiss={(message) => setAiDismissed((d) => [...d, message])}
            onFix={fixIssue}
            onToggle={() => setAiOpen((o) => !o)}
          />
        )}
        {/* A tab holds one or two sections, drawn as flat cards: never collapsed. */}
        <SectionsFlat.Provider value={true}>
          <SectionsOpenByDefault.Provider value={true}>
            {children}
          </SectionsOpenByDefault.Provider>
        </SectionsFlat.Provider>
      </div>

      <footer className='flex shrink-0 items-center gap-2.5 border-t border-gray-3 bg-surface px-5 py-3.5'>
        <span className='flex flex-1 items-center gap-1.5 text-12 text-gray-10'>
          <span
            className={cn(
              'size-2 rounded-full',
              edited ? 'bg-orange-9' : 'bg-green-9',
            )}
          />
          {saveBlockedReason ? (
            <span className='text-orange-11' data-testid='save-blocked-reason'>
              {saveBlockedReason}
            </span>
          ) : edited ? (
            t`Edited`
          ) : (
            t`No changes`
          )}
        </span>
        {footerActions}
        <Button color='gray' variant='outline' onClick={chrome.onCancel}>
          {t`Cancel`}
        </Button>
        <Button
          color='primary'
          disabled={Boolean(saveBlockedReason)}
          onClick={chrome.onSave}
        >
          {t`Save step`}
        </Button>
      </footer>
    </div>
  )
}

function StepIcon({
  icon,
  iconColor,
  tone,
}: {
  icon: string
  iconColor?: string
  tone?: 'green' | 'red'
}) {
  const isLogo = icon.startsWith('logos:')
  if (tone)
    return (
      <div
        className={cn(
          'flex size-11 shrink-0 items-center justify-center rounded-xl',
          tone === 'green'
            ? 'bg-green-2 text-green-11'
            : 'bg-red-2 text-red-11',
        )}
      >
        <Icon className='size-5' name={icon} />
      </div>
    )
  return (
    <div
      className={cn(
        'flex size-11 shrink-0 items-center justify-center rounded-xl',
        isLogo ? 'bg-transparent' : 'bg-primary-2 text-primary-9',
      )}
    >
      <Icon
        className={isLogo ? 'size-6' : 'size-5'}
        name={icon}
        // The step's own color, set per node type on the canvas.
        style={iconColor && !isLogo ? { color: iconColor } : undefined}
      />
    </div>
  )
}

function StepTitle({
  title,
  onRename,
}: {
  title: string
  onRename: (label: string) => void
}) {
  const { t } = useLingui()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(title)

  useEffect(() => {
    if (!editing) setDraft(title)
  }, [title, editing])

  const commit = () => {
    if (draft.trim()) onRename(draft)
    else setDraft(title)
    setEditing(false)
  }

  if (editing) {
    return (
      <InputText
        aria-label={t`Step name`}
        value={draft}
        autoFocus
        onBlur={commit}
        onChange={setDraft}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
          if (e.key === 'Escape') {
            setDraft(title)
            setEditing(false)
          }
        }}
      />
    )
  }

  return (
    <div className='flex min-w-0 items-center gap-1'>
      <h2
        className='truncate font-poppins text-17 leading-snug font-semibold text-gray-13'
        title={title}
      >
        {title}
      </h2>
      <IconButton
        ariaLabel={t`Rename step`}
        color='gray'
        icon='lucide:pencil'
        size='sm'
        tooltip={t`Rename step`}
        variant='ghost'
        onClick={() => setEditing(true)}
      />
    </div>
  )
}
