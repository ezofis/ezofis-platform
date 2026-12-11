import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { AgentHistoryItem, AgentVersionDiff } from '@/api/v6/agentDraft'
import Button from '@/components/base/button/Button'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import cn from '@/utils/cn'
import { AgentEmpty } from './AgentStates'
import { AgentUnifiedDiff } from './AgentTextDiff'

interface Props {
  /** The newest version is an open draft that rolling back would discard. */
  pendingDraft: boolean
  versions: AgentHistoryItem[]
  /** Changes from the picked version to the newest one. */
  loadDiff: (version: number) => Promise<AgentVersionDiff>
  onRollback: (version: number) => void
}

/** Version history with what changed up to the newest version, and rollback. */
export default function AgentVersionsPanel({
  loadDiff,
  pendingDraft,
  versions,
  onRollback,
}: Props) {
  const { t } = useLingui()
  const [pickedId, setPickedId] = useState<null | string>(null)
  // Looked up each time: a discarded draft leaves the list, and its details go with it.
  const picked = versions.find((v) => v.id === pickedId) ?? null
  const [diff, setDiff] = useState<AgentVersionDiff | null>(null)
  const [failed, setFailed] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const pickedNumber = picked?.number ?? 0
  const newest = versions.reduce((m, v) => Math.max(m, v.number), 0)
  const live = versions.find((v) => v.live)
  const isDraft = picked?.state === 'draft'
  // A draft is discarded from its own row. The live version has nothing to go back to.
  const action =
    !picked || picked.live || (isDraft && !live)
      ? null
      : isDraft
        ? 'discard'
        : picked.number !== newest || pendingDraft
          ? 'goBack'
          : null

  const pick = async (v: AgentHistoryItem) => {
    setPickedId(v.id)
    setDiff(null)
    setFailed(false)
    try {
      setDiff(await loadDiff(v.number))
    } catch {
      setFailed(true)
    }
  }

  return (
    <div className='space-y-2' data-testid='agent-versions'>
      {versions.length === 0 ? (
        <AgentEmpty icon='lucide:history'>{t`No versions yet.`}</AgentEmpty>
      ) : (
        <ul className='max-h-96 space-y-1.5 overflow-auto'>
          {versions.map((v) => (
            <li key={v.id}>
              <button
                data-testid={`agent-version-${v.number}`}
                type='button'
                className={cn(
                  'flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left text-13 transition-colors hover:bg-surface-hover',
                  picked?.id === v.id ? 'border-primary-8' : 'border-gray-3',
                )}
                onClick={() => void pick(v)}
              >
                <span className='font-medium text-gray-13'>v{v.number}</span>
                <span className='truncate text-12 text-gray-10'>
                  {v.live ? t`Live` : v.state}
                  {v.note ? ` · ${v.note}` : ''}
                  {v.savedBy ? ` · ${v.savedBy}` : ''}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {picked ? (
        <div className='space-y-2 border-t border-gray-3 pt-2'>
          {failed ? (
            <p className='text-11 text-red-10' role='alert'>
              {t`Could not load that version.`}
            </p>
          ) : !diff ? (
            <p className='text-11 text-gray-9'>{t`Loading...`}</p>
          ) : (
            <div className='space-y-2' data-testid='agent-version-changes'>
              {!diff.changed ? (
                <p className='text-11 text-gray-9'>
                  {t`Same as the newest version.`}
                </p>
              ) : (
                <>
                  <p className='text-11 text-gray-9'>
                    {t`What changed from v${pickedNumber} to the newest version:`}
                  </p>
                  {diff.instructions ? (
                    <div className='space-y-1'>
                      <div className='text-11 font-medium text-gray-12'>
                        {t`Instruction`}
                      </div>
                      <AgentUnifiedDiff diff={diff.instructions} />
                    </div>
                  ) : null}
                  <ListChanges diff={diff.skills} label={t`Skills`} />
                  <ListChanges diff={diff.rules} label={t`Rules`} />
                  {diff.otherSectionsChanged.length > 0 ? (
                    <p className='text-11 text-gray-9'>
                      {t`Also changed: ${diff.otherSectionsChanged.join(', ')}`}
                    </p>
                  ) : null}
                </>
              )}
              {action ? (
                <Button
                  color={action === 'discard' ? 'red' : 'gray'}
                  size='sm'
                  variant='outline'
                  label={
                    action === 'discard'
                      ? t`Discard draft`
                      : t`Go back to v${pickedNumber}`
                  }
                  onClick={() => setConfirm(true)}
                />
              ) : null}
            </div>
          )}
        </div>
      ) : null}

      <ConfirmDialog
        confirmLabel={isDraft ? t`Discard draft` : t`Go back`}
        opened={confirm}
        variant={isDraft ? 'danger' : 'default'}
        description={
          isDraft
            ? t`The changes in this draft are removed, with its test runs. The live version stays as it is.`
            : pendingDraft
              ? t`This saves v${pickedNumber} again as a new version and discards the draft that is waiting. It applies to every workflow that uses this agent.`
              : t`This saves v${pickedNumber} again as a new version. It applies to every workflow that uses this agent.`
        }
        title={
          isDraft
            ? t`Discard draft v${pickedNumber}?`
            : t`Go back to an earlier version?`
        }
        onCancel={() => setConfirm(false)}
        onConfirm={() => {
          setConfirm(false)
          // Naming the live version while a draft is open removes only the draft.
          const target = isDraft ? live?.number : picked?.number
          if (target !== undefined) onRollback(target)
        }}
      />
    </div>
  )
}

function ListChanges({
  diff,
  label,
}: {
  diff: AgentVersionDiff['skills']
  label: string
}) {
  const { t } = useLingui()
  if (!diff.changed) return null
  return (
    <div className='space-y-1'>
      <div className='text-11 font-medium text-gray-12'>{label}</div>
      {diff.added.map((n) => (
        <div className='text-11 text-green-11' key={`a-${n}`}>
          {t`Added`}: {n}
        </div>
      ))}
      {diff.removed.map((n) => (
        <div className='text-11 text-red-11' key={`r-${n}`}>
          {t`Removed`}: {n}
        </div>
      ))}
      {diff.changedItems.map((c) => (
        <div className='space-y-1' key={`c-${c.name}`}>
          <div className='text-11 text-gray-11'>
            {t`Changed`}: {c.name}
          </div>
          {c.bodyDiff ? <AgentUnifiedDiff diff={c.bodyDiff} /> : null}
        </div>
      ))}
    </div>
  )
}
