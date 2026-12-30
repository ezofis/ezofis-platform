import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { AgentUsage } from '@/api/v6/agentDraft'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputRadioCard from '@/components/base/inputs/InputRadioCard'
import type { SaveState } from '../../../hooks/useAgentDraftEditor'

/** What Save makes: a new version, or a copy for this workflow. */
export type SaveKind = 'copy' | 'publish'
/** Who uses what Save makes: the Setup tab's "Changes apply to". */
export type SaveTarget = 'all' | 'workflow'

interface Props {
  dirty: boolean
  /** The tenant has the optional evaluation gate. */
  gated: boolean
  problems: string[]
  save: SaveState
  /** Workflows of the tenant that use the agent. */
  usedBy: AgentUsage | null
  /** Why "Make a copy" can't be chosen yet (the workflow is not saved), or empty. */
  copyBlockedReason?: string
  /** The step already runs this workflow's own copy. */
  isCopy?: boolean
  kind?: SaveKind
  /** Why the save can't apply to all workflows (only an admin may), or empty. */
  scopeBlockedReason?: string
  target?: SaveTarget
  /** Versions view, shown inline when opened. */
  versions?: ReactNode
  onKind?: (kind: SaveKind) => void
  onReload: () => void
  onSave: () => void
}

/**
 * Sticky footer of the node panel: who is affected, Save, and what happened.
 * One Save covers the Instruction and Skill sections. Shown only while those are changed (or a save has something to report): the node's
 * own settings are saved by the panel's Save.
 */
export default function AgentSaveBar({
  copyBlockedReason = '',
  dirty,
  gated,
  isCopy = false,
  kind = 'publish',
  problems,
  save,
  scopeBlockedReason = '',
  target = 'all',
  usedBy,
  versions,
  onKind,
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
      {isCopy ? null : (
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
      )}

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
          <SaveChoice
            checked={kind === 'publish'}
            label={t`Publish as a new version`}
            note={t`Saves your changes as the agent's next version.`}
            onPick={() => onKind?.('publish')}
          />
          <SaveChoice
            checked={kind === 'copy'}
            label={t`Make a copy`}
            note={t`This workflow gets its own copy with your changes.`}
            disabledReason={
              isCopy
                ? t`This workflow already has its own copy.`
                : copyBlockedReason
            }
            onPick={() => onKind?.('copy')}
          />
          <p
            data-testid='agent-save-result'
            className={
              'text-12 ' + (scopeBlockedReason ? 'text-red-11' : 'text-teal-11')
            }
          >
            {scopeBlockedReason ||
              (target === 'workflow'
                ? isCopy
                  ? t`Only this workflow gets these changes (its own copy). Other workflows keep the agent as it is.`
                  : t`Only this workflow gets these changes: it gets its own copy. Other workflows keep the agent as it is.`
                : isCopy
                  ? t`All workflows get these changes: the copy becomes the agent's new version for everyone.`
                  : t`All workflows that use this agent get these changes.`)}{' '}
            <span className='text-gray-10'>
              {t`Who gets them is set under "Changes apply to" on the Setup tab.`}
            </span>
          </p>
        </div>
      ) : null}

      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='flex items-center gap-2'>
          <Button
            label={saving ? t`Saving...` : t`Save`}
            size='sm'
            disabled={
              !dirty ||
              problems.length > 0 ||
              saving ||
              Boolean(scopeBlockedReason)
            }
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

function SaveChoice({
  checked,
  disabledReason = '',
  label,
  note,
  onPick,
}: {
  checked: boolean
  disabledReason?: string
  label: string
  note: string
  onPick: () => void
}) {
  return (
    <InputRadioCard
      checked={checked}
      className='px-3 py-2'
      description={disabledReason || note}
      disabled={Boolean(disabledReason)}
      label={label}
      size='sm'
      onClick={onPick}
    />
  )
}
