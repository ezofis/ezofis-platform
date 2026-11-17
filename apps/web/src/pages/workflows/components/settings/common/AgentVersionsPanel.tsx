import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { AgentVersionItem } from '@/api/v6/agentBuilder'
import type { AgentDraftContent } from '@/api/v6/agentDraft'
import Button from '@/components/base/button/Button'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import cn from '@/utils/cn'
import { changedParts } from '../../../utils/agentDraftModel'
import AgentTextDiff from './AgentTextDiff'

interface Props {
  /** What the editor shows now (saved copy), compared with a picked version. */
  current: AgentDraftContent
  liveVersion: number | null
  versions: AgentVersionItem[]
  loadContent: (versionId: string) => Promise<AgentDraftContent>
  onRollback: (versionId: string) => void
}

/** Version list with what changed against the current copy, and rollback. */
export default function AgentVersionsPanel({
  current,
  liveVersion,
  loadContent,
  versions,
  onRollback,
}: Props) {
  const { t } = useLingui()
  const [picked, setPicked] = useState<AgentVersionItem | null>(null)
  const [content, setContent] = useState<AgentDraftContent | null>(null)
  const [failed, setFailed] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const pickedNumber = picked?.number ?? 0
  const sorted = [...versions].sort((a, b) => b.number - a.number)

  const pick = async (v: AgentVersionItem) => {
    setPicked(v)
    setContent(null)
    setFailed(false)
    try {
      setContent(await loadContent(v.id))
    } catch {
      setFailed(true)
    }
  }
  const parts = content ? changedParts(content, current) : []
  const changeList = parts.join(', ')

  return (
    <div className='space-y-2' data-testid='agent-versions'>
      {sorted.length === 0 ? (
        <p className='text-11 text-gray-9'>{t`No versions yet.`}</p>
      ) : (
        <ul className='max-h-40 space-y-1 overflow-auto'>
          {sorted.map((v) => (
            <li key={v.id}>
              <button
                data-testid={`agent-version-${v.number}`}
                type='button'
                className={cn(
                  'flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-12 transition-colors hover:bg-surface-hover',
                  picked?.id === v.id ? 'border-primary-8' : 'border-gray-3',
                )}
                onClick={() => void pick(v)}
              >
                <span className='font-medium text-gray-12'>v{v.number}</span>
                <span className='truncate text-11 text-gray-9'>
                  {v.number === liveVersion ? t`Live` : v.state}
                  {v.note ? ` · ${v.note}` : ''}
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
          ) : !content ? (
            <p className='text-11 text-gray-9'>{t`Loading...`}</p>
          ) : (
            <>
              <div
                className='text-11 text-gray-9'
                data-testid='agent-version-changes'
              >
                {parts.length === 0
                  ? t`Same as the current copy.`
                  : t`Compared with the current copy: ${changeList}.`}
              </div>
              {content.instructions !== current.instructions ? (
                <AgentTextDiff
                  after={current.instructions}
                  before={content.instructions}
                />
              ) : null}
              {picked.number !== liveVersion ? (
                <Button
                  color='gray'
                  label={t`Go back to v${pickedNumber}`}
                  size='sm'
                  variant='outline'
                  onClick={() => setConfirm(true)}
                />
              ) : null}
            </>
          )}
        </div>
      ) : null}

      <ConfirmDialog
        confirmLabel={t`Go back`}
        description={t`This saves v${pickedNumber} again as a new version. It applies to every workflow that uses this agent.`}
        opened={confirm}
        title={t`Go back to an earlier version?`}
        onCancel={() => setConfirm(false)}
        onConfirm={() => {
          setConfirm(false)
          if (picked) onRollback(picked.id)
        }}
      />
    </div>
  )
}
