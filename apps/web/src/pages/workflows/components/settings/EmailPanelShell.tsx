import type { Node } from '@xyflow/react'
import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { useEdges } from '@xyflow/react'
import { useRef, useState } from 'react'
import type { PanelChrome, PanelIssue, PanelTab } from '../panel-shell/types'
import { useSamplePreviewOn } from '../../stores/useSamplePreviewStore'
import { SamplePreviewSwitch } from '../agent/SamplePreviews'
import NodePanelShell from '../panel-shell/NodePanelShell'
import PanelCard from '../panel-shell/PanelCard'
import PlainWords from '../panel-shell/PlainWords'
import ConnectionsRouting from './common/ConnectionsRouting'
import {
  EmailConditionsPreview,
  type EmailMode,
  EmailModeChoice,
  SendEmailPreview,
} from './email/EmailStepPreviews'

type EmailTab = 'data' | 'mailbox' | 'routes'

interface Props {
  chrome: PanelChrome
  /** The connection picker, from EmailSettingsPanel. */
  connectionSetup: ReactNode
  node: Node
  /** Trigger conditions (hidden behind a flag for now). */
  triggerConditions: ReactNode
  /** Mailboxes watched for this workflow. */
  watchSection: ReactNode
}

/** The Gmail / Outlook step in the tabbed panel: Mailbox, Update data and Routes. */
export default function EmailPanelShell({
  chrome,
  connectionSetup,
  node,
  triggerConditions,
  watchSection,
}: Props) {
  const { t } = useLingui()
  const liveEdges = useEdges()
  const [activeTab, setActiveTab] = useState<EmailTab>('mailbox')
  const previewOn = useSamplePreviewOn()
  // Only "read" is real; "send" is a preview and never saved.
  const [pickedMode, setPickedMode] = useState<EmailMode>('read')
  const mode: EmailMode = previewOn ? pickedMode : 'read'
  const data = (node.data || {}) as Record<string, any>
  const openedDataRef = useRef(JSON.stringify(data))
  const edited = JSON.stringify(data) !== openedDataRef.current

  const connectionName = String(
    data.connectionLabel || data.externalAccountEmail || '',
  )
  const isConnected = Boolean(data.connectorId || data.connection)
  const routeCount = liveEdges.filter((e) => e.source === node.id).length

  const issues: PanelIssue<EmailTab>[] =
    routeCount === 0
      ? [
          {
            message: t`connect it to the next step, or new emails go nowhere`,
            tab: 'routes',
          },
        ]
      : []

  const tabs: PanelTab<EmailTab>[] = [
    {
      id: 'mailbox',
      label: t`Mailbox`,
      state: isConnected ? 'done' : 'off',
    },
    {
      id: 'data',
      label: t`Update data`,
      state: data.endSync?.enabled ? 'done' : 'off',
    },
    { count: routeCount, id: 'routes', label: t`Routes` },
  ]

  const summary = isConnected
    ? connectionName
      ? t`New emails in ${connectionName} start a request.`
      : t`New emails in the connected mailbox start a request.`
    : t`No mailbox is connected to this step yet.`

  return (
    <NodePanelShell
      activeTab={activeTab}
      chrome={chrome}
      edited={edited}
      issues={issues}
      subtitle={t`Email step`}
      tabs={tabs}
      onTabChange={setActiveTab}
    >
      {activeTab === 'mailbox' && (
        <>
          <PanelCard
            description={t`Pick one. You can change it later.`}
            icon='lucide:mail-question'
            title={t`What should this step do?`}
          >
            <EmailModeChoice
              mode={mode}
              previewOn={previewOn}
              onChange={setPickedMode}
            />
            {mode === 'send' && (
              <PlainWords>
                {t`Sending is a preview. Nothing below is saved, and this step still reads incoming emails.`}
              </PlainWords>
            )}
          </PanelCard>
          {mode === 'send' && <SendEmailPreview />}
          {mode === 'read' && (
            <>
              <PanelCard
                description={t`Every new email in this mailbox can start a request.`}
                icon='lucide:mail'
                title={t`Which mailbox?`}
              >
                {connectionSetup}
                <PlainWords>{summary}</PlainWords>
              </PanelCard>
              {triggerConditions}
              {previewOn && <EmailConditionsPreview />}
              {watchSection}
            </>
          )}
          <SamplePreviewSwitch />
        </>
      )}

      {activeTab === 'data' && (
        <ConnectionsRouting node={node} parts={{ routing: false }} />
      )}

      {activeTab === 'routes' && (
        <PanelCard
          description={t`Where each new request goes next.`}
          icon='lucide:git-branch'
          title={t`Action buttons`}
        >
          <ConnectionsRouting
            node={node}
            parts={{ dataIntegration: false }}
            bare
          />
        </PanelCard>
      )}
    </NodePanelShell>
  )
}
