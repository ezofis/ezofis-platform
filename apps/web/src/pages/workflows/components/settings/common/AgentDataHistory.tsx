import { useLingui } from '@lingui/react/macro'
import { useCallback, useEffect, useState } from 'react'
import {
  agentDataApi,
  type Cell,
  type Diff,
  type RevisionView,
} from '@/api/v6/agentData'
import Button from '@/components/base/button/Button'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import Drawer from '@/components/base/Drawer'
import cn from '@/utils/cn'
import { cellText } from '../../../utils/agentDataModel'

interface Props {
  coll: 'rules' | 'tables'
  name: string
  opened: boolean
  slug: string
  disabled?: boolean
  /** Called after a rollback or a publish, so the editor reloads. */
  onChanged: () => void
  onClose: () => void
}

const show = (v: Cell) => (v === null || v === '' ? '(empty)' : cellText(v))

/** Every saved revision of a table or rule set, what changed in one, and rollback (a rollback is a new revision). */
export default function AgentDataHistory({
  coll,
  disabled,
  name,
  opened,
  slug,
  onChanged,
  onClose,
}: Props) {
  const { t } = useLingui()
  const [etag, setEtag] = useState('')
  const [revisions, setRevisions] = useState<RevisionView[]>([])
  const [picked, setPicked] = useState<RevisionView | null>(null)
  const [diff, setDiff] = useState<Diff | null>(null)
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)

  const stateLabel: Record<RevisionView['state'], string> = {
    draft: t`Draft (not in use yet)`,
    failed: t`Upload failed`,
    live: t`In use`,
    older: t`Older`,
    processing: t`Processing`,
  }

  const load = useCallback(async () => {
    try {
      const h = await agentDataApi.history(slug, coll, name)
      setRevisions(h.revisions)
      setEtag(h.etag)
      setError('')
    } catch {
      setError(t`The history could not be loaded.`)
    }
  }, [slug, coll, name, t])

  useEffect(() => {
    if (opened) void load()
  }, [opened, load])

  const pick = async (r: RevisionView) => {
    setPicked(r)
    setDiff(null)
    const earlier = revisions
      .filter((x) => x.revision < r.revision && x.state !== 'failed')
      .map((x) => x.revision)
    if (!earlier.length) return
    try {
      setDiff(
        await agentDataApi.diff(
          slug,
          coll,
          name,
          Math.max(...earlier),
          r.revision,
        ),
      )
    } catch {
      setError(t`The changes could not be loaded.`)
    }
  }

  const act = async (what: 'publish' | 'rollback') => {
    if (!picked) return
    setBusy(true)
    try {
      if (what === 'rollback')
        await agentDataApi.rollback(slug, coll, name, picked.revision, etag)
      else await agentDataApi.publish(slug, coll, name, picked.revision)
      setConfirm(false)
      setPicked(null)
      setDiff(null)
      await load()
      onChanged()
    } catch {
      setError(t`That did not work. Reload the history and try again.`)
    } finally {
      setBusy(false)
    }
  }

  const sourceLabel = (r: RevisionView) =>
    r.source === 'upload'
      ? t`Uploaded${r.file ? `: ${r.file}` : ''}`
      : r.source === 'rollback'
        ? t`Rolled back to revision ${r.rolled_back_from ?? ''}`
        : t`Saved in the editor`

  return (
    <Drawer opened={opened} width={460} onClose={onClose}>
      <div className='space-y-3 p-4' data-testid='agent-data-history'>
        <div className='flex items-center justify-between'>
          <div className='text-15 font-medium text-gray-12'>
            {t`History of ${name}`}
          </div>
          <Button
            color='gray'
            label={t`Close`}
            size='xs'
            variant='ghost'
            onClick={onClose}
          />
        </div>
        {error ? (
          <p className='text-12 text-red-10' role='alert'>
            {error}
          </p>
        ) : null}
        <ul className='space-y-1'>
          {revisions.map((r) => (
            <li key={r.revision}>
              <button
                data-testid={`data-revision-${r.revision}`}
                type='button'
                className={cn(
                  'w-full rounded-lg border px-2.5 py-1.5 text-left hover:bg-surface-hover',
                  picked?.revision === r.revision
                    ? 'border-primary-8'
                    : 'border-gray-3',
                )}
                onClick={() => void pick(r)}
              >
                <div className='flex items-center justify-between gap-2 text-12'>
                  <span className='font-medium text-gray-12'>
                    {t`Revision ${r.revision}`}
                  </span>
                  <span
                    className={cn(
                      'text-11',
                      r.state === 'live' ? 'text-green-11' : 'text-gray-9',
                    )}
                  >
                    {stateLabel[r.state]}
                  </span>
                </div>
                <div className='text-11 text-gray-9'>
                  {sourceLabel(r)}
                  {r.saved_by ? ` · ${r.saved_by}` : ''}
                  {r.saved_at
                    ? ` · ${new Date(r.saved_at).toLocaleString()}`
                    : ''}
                  {r.rows ? ` · ${r.rows} ${t`rows`}` : ''}
                </div>
                {r.note ? (
                  <div className='text-11 text-gray-10'>{r.note}</div>
                ) : null}
                {r.error ? (
                  <div className='text-11 text-red-10'>{r.error}</div>
                ) : null}
              </button>
            </li>
          ))}
        </ul>

        {picked ? (
          <div
            className='space-y-2 border-t border-gray-3 pt-3'
            data-testid='data-revision-detail'
          >
            <div className='text-13 font-medium text-gray-12'>
              {t`What changed in revision ${picked.revision}`}
            </div>
            {diff ? (
              <DiffView diff={diff} />
            ) : (
              <p className='text-11 text-gray-9'>
                {picked.revision ===
                Math.min(...revisions.map((x) => x.revision))
                  ? t`This is the first revision.`
                  : t`Loading…`}
              </p>
            )}
            <div className='flex gap-2'>
              {picked.state === 'draft' ? (
                <Button
                  data-testid='data-publish'
                  disabled={disabled || busy}
                  label={t`Use this revision`}
                  size='xs'
                  onClick={() => void act('publish')}
                />
              ) : null}
              {picked.state !== 'live' &&
              picked.state !== 'failed' &&
              picked.state !== 'processing' ? (
                <Button
                  color='gray'
                  data-testid='data-rollback'
                  disabled={disabled || busy}
                  label={t`Go back to this revision`}
                  size='xs'
                  variant='outline'
                  onClick={() => setConfirm(true)}
                />
              ) : null}
            </div>
          </div>
        ) : null}
        <ConfirmDialog
          cancelLabel={t`Cancel`}
          confirmLabel={t`Go back`}
          description={t`This saves revision ${picked?.revision ?? ''} again as the newest revision. Nothing is deleted, and every workflow that uses this agent follows it.`}
          isConfirming={busy}
          opened={confirm}
          title={t`Go back to revision ${picked?.revision ?? ''}?`}
          onCancel={() => setConfirm(false)}
          onConfirm={() => void act('rollback')}
        />
      </div>
    </Drawer>
  )
}

function DiffView({ diff }: { diff: Diff }) {
  const { t } = useLingui()
  if (
    !diff.changed &&
    !diff.columns?.added.length &&
    !diff.columns?.removed.length
  )
    return <p className='text-11 text-gray-9'>{t`Nothing changed.`}</p>
  return (
    <div
      className='max-h-72 space-y-1 overflow-auto text-11'
      data-testid='data-diff'
    >
      <p className='text-gray-11'>
        {t`Compared with revision ${diff.from.revision}`}: {diff.summary}.
      </p>
      {diff.columns?.added.length ? (
        <p className='text-green-11'>
          {t`New columns`}: {diff.columns.added.join(', ')}
        </p>
      ) : null}
      {diff.columns?.removed.length ? (
        <p className='text-red-11'>
          {t`Removed columns`}: {diff.columns.removed.join(', ')}
        </p>
      ) : null}
      {diff.added.items.map((r) => (
        <div
          className='rounded bg-green-3 px-1.5 py-0.5 text-green-11'
          key={`a-${r.key}`}
        >
          + {r.key}
        </div>
      ))}
      {diff.removed.items.map((r) => (
        <div
          className='rounded bg-red-3 px-1.5 py-0.5 text-red-11 line-through'
          key={`r-${r.key}`}
        >
          {r.key}
        </div>
      ))}
      {diff.changed_rows.items.map((r) => (
        <div
          className='rounded border border-gray-3 px-1.5 py-0.5'
          key={`c-${r.key}`}
        >
          <span className='font-medium text-gray-12'>{r.key}</span>
          {r.changes.map((c) => (
            <div className='text-gray-10' key={c.column}>
              {c.column}: <span className='text-red-11'>{show(c.before)}</span>{' '}
              → <span className='text-green-11'>{show(c.after)}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}
