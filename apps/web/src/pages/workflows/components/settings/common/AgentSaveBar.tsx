import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { AgentUsage } from '@/api/v6/agentDraft'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import type { SaveState } from '../../../hooks/useAgentDraftEditor'

interface Props {
  dirty: boolean
  /** The tenant has the optional evaluation gate. */
  gated: boolean
  problems: string[]
  save: SaveState
  /** Workflows of the tenant that use the agent. */
  usedBy: AgentUsage | null
  /** Versions view, shown inline when opened. */
  versions?: ReactNode
  onReload: () => void
  onSave: () => void
}

/**
 * Sticky footer of the node panel: who is affected, Save, and what happened.
 * One Save covers the Instruction and Skill sections. Shown only while those are changed (or a save has something to report): the node's
 * own settings are saved by the panel's Save.
 */
export default function AgentSaveBar({
  dirty,
  gated,
  problems,
  save,
  usedBy,
  versions,
  onReload,
  onSave,
}: Props) {
  const { t } = useLingui()
  const [showVersions, setShowVersions] = useState(false)
  const saving = save.kind === 'saving'
  const usedCount = usedBy?.count ?? 0
  const usedNames = (usedBy?.items ?? [])
    .map((i) => i.workflowName)
    .filter(Boolean)
    .join(', ')
  const savedVersion = save.kind === 'saved' ? save.result.version : 0
  if (!dirty && save.kind === 'idle') return null
  return (
    <div
      className='sticky bottom-0 z-10 -mx-4 mt-3 -mb-4 space-y-2 border-t border-gray-3 bg-surface px-4 py-3'
      data-testid='agent-save-bar'
    >
      <div
        className='flex items-start gap-2 text-11 text-gray-10'
        data-testid='agent-used-by'
      >
        <Icon className='mt-0.5 size-3.5 shrink-0' name='lucide:users' />
        <span>
          {usedBy === null
            ? t`Could not check which workflows use this agent. Saving changes it in every workflow of your company that uses it.`
            : usedCount > 0
              ? t`Used by ${usedCount} workflows (${usedNames}). Saving changes this agent in all of them, except workflows pinned to an older version.`
              : t`No workflow uses this agent yet. Saving changes it for every workflow of your company that uses it.`}
          {gated
            ? ` ${t`Your company checks changes first: a saved version stays a draft until the evaluation passes.`}`
            : ''}
        </span>
      </div>

      {save.kind === 'saved' ? (
        <div
          className='flex items-center gap-1.5 text-12 text-green-11'
          data-testid='agent-save-status'
          role='status'
        >
          <Icon className='size-4' name='lucide:circle-check' />
          {save.result.state === 'live'
            ? t`Saved, live (v${savedVersion})`
            : save.result.needs === 'fixes'
              ? t`Saved as draft (v${savedVersion}). It cannot go live yet, see below.`
              : t`Saved as draft (v${savedVersion}), waiting for evaluation`}
        </div>
      ) : null}
      {save.kind === 'saved' && save.result.problems ? (
        <ul
          className='list-disc space-y-0.5 pl-5 text-11 text-orange-11'
          data-testid='agent-save-blocked'
        >
          {save.result.problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}
      {save.kind === 'conflict' ? (
        <div
          className='flex flex-wrap items-center justify-between gap-2 rounded-lg bg-red-2 px-3 py-2 text-12 text-red-11'
          data-testid='agent-save-conflict'
          role='alert'
        >
          <span>
            {t`Someone else changed this agent. Reload to see their changes. Your edits here will be lost.`}
          </span>
          <Button
            color='red'
            label={t`Reload`}
            size='sm'
            variant='outline'
            onClick={onReload}
          />
        </div>
      ) : null}
      {save.kind === 'invalid' ? (
        <ul
          className='list-disc space-y-0.5 rounded-lg bg-red-2 py-2 pr-3 pl-7 text-12 text-red-11'
          data-testid='agent-save-invalid'
          role='alert'
        >
          {save.issues.length === 0 ? (
            <li>{t`The agent could not be saved because something is not valid.`}</li>
          ) : (
            save.issues.map((i, n) => <li key={n}>{i.message}</li>)
          )}
        </ul>
      ) : null}
      {save.kind === 'error' ? (
        <p
          className='text-12 text-red-11'
          data-testid='agent-save-error'
          role='alert'
        >
          {t`Could not save. Try again.`}
        </p>
      ) : null}
      {problems.length > 0 && dirty ? (
        <ul
          className='list-disc space-y-0.5 pl-5 text-11 text-orange-11'
          data-testid='agent-save-problems'
        >
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}

      {dirty ? (
        <div
          className='flex flex-col gap-1.5'
          data-testid='agent-save-choice'
          role='radiogroup'
        >
          <div
            aria-checked='true'
            className='flex items-start gap-2 rounded-lg border border-primary-8 bg-primary-1 px-3 py-2'
            role='radio'
          >
            <span className='mt-0.5 size-3.5 shrink-0 rounded-full border-[4px] border-primary-9' />
            <span className='flex flex-col'>
              <span className='text-12 font-medium text-gray-13'>
                {t`Publish as a new version`}
              </span>
              <span className='text-11 text-gray-10'>
                {t`Every workflow on the latest version gets the change.`}
              </span>
            </span>
          </div>
          <div
            aria-checked='false'
            aria-disabled='true'
            className='flex items-start gap-2 rounded-lg border border-gray-3 px-3 py-2 opacity-60'
            role='radio'
          >
            <span className='mt-0.5 size-3.5 shrink-0 rounded-full border-2 border-gray-6' />
            <span className='flex flex-1 flex-col'>
              <span className='text-12 font-medium text-gray-13'>
                {t`Keep in this workflow only`}
              </span>
              <span className='text-11 text-gray-10'>
                {t`Other workflows keep the agent as it is.`}
              </span>
            </span>
            <Badge color='gold' label={t`Coming soon`} />
          </div>
        </div>
      ) : null}

      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='flex items-center gap-2'>
          <Button
            disabled={!dirty || problems.length > 0 || saving}
            label={saving ? t`Saving...` : t`Save`}
            size='sm'
            onClick={onSave}
          />
          {dirty ? (
            <span
              className='flex items-center gap-1 text-11 text-orange-11'
              data-testid='agent-unsaved'
            >
              <span className='size-1.5 rounded-full bg-orange-9' />
              {t`Unsaved changes`}
            </span>
          ) : null}
        </div>
        {versions ? (
          <Button
            color='gray'
            label={showVersions ? t`Hide versions` : t`Versions`}
            size='sm'
            variant='ghost'
            onClick={() => setShowVersions(!showVersions)}
          />
        ) : null}
      </div>
      {showVersions ? versions : null}
    </div>
  )
}
