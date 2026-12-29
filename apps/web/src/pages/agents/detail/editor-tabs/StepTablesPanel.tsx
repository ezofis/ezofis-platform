import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { AgentNodeSettings } from '@/pages/workflows/utils/agentNode'
import { agentDraftApi } from '@/api/v6/agentDraft'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import Drawer from '@/components/base/Drawer'
import Icon from '@/components/base/icon/Icon'
import showToast from '@/components/base/toast/showToast'
import AgentMastersTable from '@/pages/workflows/components/settings/common/AgentMastersTable'
import type { ConnectedEntry } from './connectedTables'

interface Props {
  /** The workflow step being edited; null closes the panel. */
  entry: ConnectedEntry | null
  slug: string
  onClose: () => void
  onSaved: () => void
}

/**
 * Picks the table one workflow step reads for each master, the same list as the step's Tables section in the workflow builder.
 * Saving changes only this step of this workflow.
 */
export default function StepTablesPanel({
  entry,
  slug,
  onClose,
  onSaved,
}: Props) {
  return (
    <Drawer opened={entry !== null} width={560} onClose={onClose}>
      {entry ? (
        <PanelBody
          entry={entry}
          key={`${entry.workflowId}-${entry.activityId}`}
          slug={slug}
          onClose={onClose}
          onSaved={onSaved}
        />
      ) : null}
    </Drawer>
  )
}

function PanelBody({
  entry,
  slug,
  onClose,
  onSaved,
}: Props & { entry: ConnectedEntry }) {
  const { t } = useLingui()
  const [sources, setSources] = useState(entry.recordSources)
  const [saving, setSaving] = useState(false)
  // Only what AgentMastersTable reads: the agent and the step's masters.
  const agent = { agentSlug: slug, recordSources: sources } as AgentNodeSettings
  const changed =
    JSON.stringify(sortKeys(sources)) !==
    JSON.stringify(sortKeys(entry.recordSources))
  const where = entry.stepName
    ? `${entry.workflowName} · ${entry.stepName}`
    : entry.workflowName

  const save = async () => {
    setSaving(true)
    try {
      await agentDraftApi.setStepTables(
        slug,
        entry.workflowId,
        entry.activityId,
        sources,
      )
      showToast({ message: t`Tables saved for ${where}.`, variant: 'success' })
      onSaved()
      onClose()
    } catch {
      showToast({
        message: t`Could not save the tables. Try again.`,
        variant: 'error',
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className='flex h-full flex-col' data-testid='step-tables-panel'>
      <div className='flex items-start gap-2 border-b border-gray-5 px-5 py-4'>
        <Icon
          className='mt-0.5 size-4 shrink-0 text-gray-10'
          name='lucide:workflow'
        />
        <div className='min-w-0'>
          <div className='text-14 font-semibold text-gray-12'>{t`Tables`}</div>
          <div className='truncate text-12 text-gray-11'>{where}</div>
        </div>
      </div>
      <div className='flex-1 space-y-3 overflow-y-auto px-5 py-4'>
        <Alert
          text={t`Changes apply only to this workflow step. Other workflows that use this agent keep their tables.`}
          variant='primary'
        />
        <AgentMastersTable
          agent={agent}
          slug={slug}
          update={(patch) =>
            setSources((prev) => {
              const next = patch({ ...agent, recordSources: prev })
              return next.recordSources ?? {}
            })
          }
        />
      </div>
      <div className='flex justify-end gap-2 border-t border-gray-5 px-5 py-3'>
        <Button
          color='gray'
          label={t`Cancel`}
          variant='outline'
          onClick={onClose}
        />
        <Button
          color='primary'
          data-testid='step-tables-save'
          disabled={!changed}
          label={t`Save`}
          loading={saving}
          onClick={() => void save()}
        />
      </div>
    </div>
  )
}

const sortKeys = (r: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(r)
      .filter(([, v]) => v)
      .sort(([a], [b]) => a.localeCompare(b)),
  )
