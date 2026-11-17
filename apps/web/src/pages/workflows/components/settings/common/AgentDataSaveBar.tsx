import { useLingui } from '@lingui/react/macro'
import type { DataIssue } from '@/api/v6/agentData'
import Button from '@/components/base/button/Button'

export type DataSaveState =
  | { kind: 'conflict' }
  | { kind: 'error' }
  | { kind: 'idle' }
  | { issues: DataIssue[]; kind: 'invalid' }
  | { kind: 'saved'; live: boolean; revision: number }
  | { kind: 'saving' }

interface Props {
  dirty: boolean
  note: string
  state: DataSaveState
  disabled?: boolean
  /** The company checks changes first: a Save waits as a draft. */
  gated?: boolean
  onHistory: () => void
  onNote: (value: string) => void
  onReload: () => void
  onSave: () => void
}

/** Note, Save, history and what happened. Every Save keeps a revision, so there is no separate publish step. */
export default function AgentDataSaveBar({
  dirty,
  disabled,
  gated,
  note,
  state,
  onHistory,
  onNote,
  onReload,
  onSave,
}: Props) {
  const { t } = useLingui()
  return (
    <div
      className='space-y-2 border-t border-gray-3 pt-2'
      data-testid='agent-data-save-bar'
    >
      <div className='flex flex-wrap items-center gap-2'>
        <input
          aria-label={t`What did you change? (optional)`}
          className='min-w-40 flex-1 rounded-md border border-gray-4 px-2 py-1 text-12'
          disabled={disabled}
          maxLength={300}
          placeholder={t`What did you change? (optional)`}
          value={note}
          onChange={(e) => onNote(e.target.value)}
        />
        <Button
          data-testid='data-save'
          disabled={disabled || !dirty || state.kind === 'saving'}
          label={state.kind === 'saving' ? t`Saving…` : t`Save`}
          size='xs'
          onClick={onSave}
        />
        <Button
          color='gray'
          data-testid='data-history'
          icon='lucide:history'
          label={t`History`}
          size='xs'
          variant='outline'
          onClick={onHistory}
        />
      </div>
      <p className='text-11 text-gray-9'>
        {gated
          ? t`Your company checks changes first: a saved change waits as a draft until it is accepted.`
          : t`Saving makes a new revision that every workflow using this agent follows. You can always go back in History.`}
      </p>
      {state.kind === 'saved' ? (
        <p
          className='text-12 text-green-11'
          data-testid='data-saved'
          role='status'
        >
          {state.live
            ? t`Saved as revision ${state.revision}. The agent uses it now.`
            : t`Saved as draft revision ${state.revision}. It is not used until it is accepted.`}
        </p>
      ) : null}
      {state.kind === 'conflict' ? (
        <div
          className='flex items-center gap-2 text-12 text-red-10'
          data-testid='data-conflict'
          role='alert'
        >
          <span>{t`Someone else changed this while you were editing. Nothing was saved.`}</span>
          <Button
            color='gray'
            label={t`Reload`}
            size='xs'
            variant='outline'
            onClick={onReload}
          />
        </div>
      ) : null}
      {state.kind === 'error' ? (
        <p className='text-12 text-red-10' role='alert'>
          {t`The change could not be saved. Try again.`}
        </p>
      ) : null}
      {state.kind === 'invalid' ? (
        <ul
          className='list-disc space-y-0.5 pl-4 text-12 text-red-10'
          data-testid='data-issues'
          role='alert'
        >
          {state.issues.slice(0, 12).map((i, n) => (
            <li key={n}>{i.message}</li>
          ))}
          {state.issues.length > 12 ? (
            <li>{t`and ${state.issues.length - 12} more`}</li>
          ) : null}
        </ul>
      ) : null}
    </div>
  )
}
