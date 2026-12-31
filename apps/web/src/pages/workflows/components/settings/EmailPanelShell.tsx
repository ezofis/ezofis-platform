import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useEdges, useNodes } from '@xyflow/react'
import { useRef, useState } from 'react'
import { listEmailIntakeMailboxes } from '@/api/v6/emailIntake'
import Badge from '@/components/base/Badge'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'
import type { PanelChrome, PanelIssue, PanelTab } from '../panel-shell/types'
import {
  startAccessNeedsPeople,
  usersConnectMailboxes,
} from '../../utils/stepIssues'
import NodePanelShell from '../panel-shell/NodePanelShell'
import PanelCard from '../panel-shell/PanelCard'
import PlainWords from '../panel-shell/PlainWords'
import ConnectionsRouting from './common/ConnectionsRouting'
import EmailConditionsCard from './email/EmailConditionsCard'
import EmailMailboxesCard, {
  type IntegrationMailbox,
} from './email/EmailMailboxesCard'
import EmailStartAccessCard from './email/EmailStartAccessCard'
import { type EmailMode, SendEmailPreview } from './email/EmailStepPreviews'

type EmailTab = 'data' | 'setup'

interface Props {
  chrome: PanelChrome
  node: Node
  workflowId: null | string
  /** A mailbox was removed (its connector ids and address); `nothingLeft` when the workflow watches none now. */
  onMailboxDisconnected: (
    connectorIds: string[],
    email: string,
    nothingLeft: boolean,
  ) => void
  /** A mailbox from Integrations is now watched. */
  onMailboxWatched: (mailbox: IntegrationMailbox) => void
}

/** The Gmail / Outlook step, as in the design: one Setup tab. */
export default function EmailPanelShell({
  chrome,
  node,
  workflowId,
  onMailboxDisconnected,
  onMailboxWatched,
}: Props) {
  const { t } = useLingui()
  const liveEdges = useEdges()
  const liveNodes = useNodes()
  const [activeTab, setActiveTab] = useState<EmailTab>('setup')
  // Only "Email intake" is saved; "Send an email" is a preview.
  const [mode, setMode] = useState<EmailMode>('read')
  const data = (node.data || {}) as Record<string, unknown> & {
    endSync?: { enabled?: boolean }
  }
  const openedDataRef = useRef(JSON.stringify(data))
  const edited = JSON.stringify(data) !== openedDataRef.current

  const savedId =
    workflowId && String(workflowId) !== 'new' ? String(workflowId) : null
  const { data: mailboxes, isSuccess: mailboxesLoaded } = useQuery({
    enabled: Boolean(savedId),
    queryKey: ['email-intake', 'mailboxes', String(savedId)],
    staleTime: 30 * 1000,
    queryFn: () => listEmailIntakeMailboxes(String(savedId)),
  })

  const nextSteps = liveEdges
    .filter((e) => e.source === node.id)
    .map((e) => liveNodes.find((n) => n.id === e.target))
    .filter((n): n is Node => Boolean(n))
    .map((n) => String((n.data as Record<string, unknown>)?.label || t`Step`))

  const nextNames = nextSteps.join(', ')
  const issues: PanelIssue<EmailTab>[] = []
  // An unsaved workflow has no mailbox yet, so it is not ready either.
  if (
    mode === 'read' &&
    !usersConnectMailboxes(data) &&
    (!savedId || (mailboxesLoaded && (mailboxes?.length ?? 0) === 0))
  )
    issues.push({
      message: t`Add a mailbox, or no email can start a request`,
      tab: 'setup',
    })
  if (mode === 'read' && startAccessNeedsPeople(data))
    issues.push({
      message: t`Add at least one person under "Who can use these?"`,
      tab: 'setup',
    })
  if (nextSteps.length === 0)
    issues.push({
      message: t`connect it to the next step, or new emails go nowhere`,
      tab: 'setup',
    })

  // Update data stays reachable for a step that already uses it.
  const tabs: PanelTab<EmailTab>[] = [
    { id: 'setup', label: t`Setup` },
    ...(data.endSync?.enabled
      ? [{ id: 'data' as const, label: t`Update data`, state: 'done' as const }]
      : []),
  ]

  return (
    <NodePanelShell
      activeTab={activeTab}
      chrome={chrome}
      edited={edited}
      issues={issues}
      subtitle={mode === 'send' ? t`Sends an email` : t`Starts this workflow`}
      tabs={tabs}
      onTabChange={setActiveTab}
    >
      {activeTab === 'setup' && (
        <>
          <PanelCard
            description={t`Pick one. You can change it later.`}
            title={t`What should this step do?`}
          >
            <EmailModeRows mode={mode} onChange={setMode} />
            {mode === 'read' && <EmailStartAccessCard node={node} />}
            {mode === 'send' && (
              <PlainWords>
                {t`Sending is a preview. Nothing below is saved, and this step still reads incoming emails.`}
              </PlainWords>
            )}
          </PanelCard>
          {mode === 'read' ? (
            <>
              <EmailMailboxesCard
                workflowId={savedId}
                onDisconnected={onMailboxDisconnected}
                onWatched={onMailboxWatched}
              />
              <EmailConditionsCard node={node} />
            </>
          ) : (
            <SendEmailPreview />
          )}
          <section className='animate-in fade-in flex shrink-0 items-center gap-3 rounded-xl border border-dashed border-gray-6 bg-surface px-4 py-3.5 duration-200'>
            <span className='flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary-1 text-primary-10'>
              <Icon className='size-4' name='lucide:arrow-right' />
            </span>
            <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
              <span className='text-13 font-semibold text-gray-13'>
                {nextSteps.length
                  ? t`Next step: ${nextNames}`
                  : t`No next step yet`}
              </span>
              <span className='text-12 text-gray-10'>
                {nextSteps.length === 0
                  ? t`Draw a line on the canvas from this step to the next one.`
                  : mode === 'send'
                    ? t`Set by the line on the canvas. The request moves on as soon as the email is sent.`
                    : t`Set by the line on the canvas. It receives the email, its body and attachments.`}
              </span>
            </div>
          </section>
        </>
      )}

      {activeTab === 'data' && (
        <ConnectionsRouting node={node} parts={{ routing: false }} />
      )}
    </NodePanelShell>
  )
}

/** "What should this step do?": radio rows, as in the design. */
function EmailModeRows({
  mode,
  onChange,
}: {
  mode: EmailMode
  onChange: (mode: EmailMode) => void
}) {
  const { t } = useLingui()
  const rows: {
    desc: string
    id: EmailMode
    preview: boolean
    title: string
  }[] = [
    {
      desc: t`Each new email that matches starts a request in this workflow.`,
      id: 'read',
      preview: false,
      title: t`Email intake`,
    },
    {
      desc: t`Send an email when the workflow reaches this step.`,
      id: 'send',
      preview: true,
      title: t`Send an email`,
    },
  ]
  return (
    <div
      aria-label={t`Step action`}
      className='flex flex-col gap-2'
      role='radiogroup'
    >
      {rows.map((row) => {
        const active = mode === row.id
        return (
          <button
            aria-checked={active}
            key={row.id}
            role='radio'
            type='button'
            className={cn(
              'animate-in fade-in flex items-center gap-3 rounded-lg border-[1.5px] p-3 text-left transition-colors duration-150 active:scale-[0.99]',
              active
                ? 'border-primary-9 bg-primary-1'
                : 'border-gray-4 bg-surface hover:border-primary-6',
            )}
            onClick={() => onChange(row.id)}
          >
            <span
              className={cn(
                'flex size-4.5 shrink-0 items-center justify-center rounded-full border-2',
                active ? 'border-primary-9' : 'border-gray-6',
              )}
            >
              {active && <span className='size-2 rounded-full bg-primary-9' />}
            </span>
            <span className='flex flex-col gap-0.5'>
              {/* A fixed line height, so a row with the badge is as tall as one without. */}
              <span className='flex h-5 items-center gap-2 text-13 font-semibold text-gray-13'>
                {row.title}
                {row.preview && (
                  <Badge className='h-5' color='gold' label={t`Preview`} />
                )}
              </span>
              <span className='text-12 text-gray-10'>{row.desc}</span>
            </span>
          </button>
        )
      })}
    </div>
  )
}
