import { useLingui } from '@lingui/react/macro'
import { useRef, useState } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import AgentTextDiff from '@/pages/workflows/components/settings/common/AgentTextDiff'
import cn from '@/utils/cn'
import type { AgentDraftSession } from './useAgentDraftSession'

/** Conflict, invalid-save and "cannot go live yet" messages above the tabs. */
export function DraftBanners({ session }: { session: AgentDraftSession }) {
  const { t } = useLingui()
  const [showDiff, setShowDiff] = useState(false)
  const { editor } = session
  const { content, save, server } = editor
  // Kept while the next save runs, so the page below does not jump up and down.
  const fixes = useRef<string[]>([])
  if (save.kind !== 'saving')
    fixes.current =
      save.kind === 'saved' && save.result.needs === 'fixes'
        ? (save.result.problems ?? [])
        : []

  if (save.kind === 'conflict') {
    const who = session.otherSaver
    const names = (items: { name: string }[] | undefined) =>
      (items ?? []).map((i) => i.name).join(', ') || '-'
    const theirSkills = names(server?.skills)
    const mySkills = names(content?.skills)
    const theirRules = names(server?.rules)
    const myRules = names(content?.rules)
    return (
      <div
        className='space-y-2 rounded-xl border border-orange-4 bg-orange-2 p-3 text-13 text-orange-11'
        data-testid='agent-conflict-banner'
        role='alert'
      >
        <div className='flex items-start gap-2'>
          <Icon className='mt-0.5 size-4 shrink-0' name='lucide:users' />
          <span>
            {who
              ? t`${who} saved changes to this agent while you were editing. Your text is still here and nothing is lost: every save is in the history.`
              : t`Someone else saved changes to this agent while you were editing. Your text is still here and nothing is lost: every save is in the history.`}
          </span>
        </div>
        <div className='flex flex-wrap gap-2'>
          <Button
            color='gray'
            label={showDiff ? t`Hide differences` : t`See differences`}
            size='sm'
            variant='outline'
            onClick={() => setShowDiff((v) => !v)}
          />
          <Button
            color='gray'
            label={t`Use theirs`}
            size='sm'
            variant='outline'
            onClick={session.useTheirs}
          />
          <Button label={t`Keep mine`} size='sm' onClick={session.keepMine} />
        </div>
        {showDiff && server && content ? (
          <div
            className='space-y-2 text-12 text-gray-12'
            data-testid='agent-conflict-diff'
          >
            <p className='font-medium'>{t`Instructions: theirs (struck out) and yours (marked +)`}</p>
            <AgentTextDiff
              after={content.instructions}
              before={server.instructions}
            />
            <p>{t`Their skills: ${theirSkills}`}</p>
            <p>{t`Your skills: ${mySkills}`}</p>
            <p>{t`Their rules: ${theirRules}`}</p>
            <p>{t`Your rules: ${myRules}`}</p>
          </div>
        ) : null}
      </div>
    )
  }

  if (save.kind === 'invalid')
    return (
      <div
        className='rounded-xl border border-red-4 bg-red-2 p-3 text-12 text-red-11'
        data-testid='agent-invalid-banner'
        role='alert'
      >
        <p className='font-medium'>{t`Not saved. Nothing was stored. Please fix:`}</p>
        <ul className='list-disc pl-5'>
          {save.issues.map((i, n) => (
            <li key={`${i.path}-${n}`}>{i.message}</li>
          ))}
        </ul>
      </div>
    )

  if (
    (save.kind === 'saved' && save.result.needs === 'fixes') ||
    (save.kind === 'saving' && fixes.current.length)
  )
    return (
      <div
        className='rounded-xl border border-orange-4 bg-orange-2 p-3 text-12 text-orange-11'
        data-testid='agent-fixes-banner'
        role='status'
      >
        <p className='font-medium'>{t`Saved as a draft. It cannot go live until these are fixed:`}</p>
        <ul className='list-disc pl-5'>
          {fixes.current.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      </div>
    )

  return null
}

/** Autosave state for the header: "Saving...", "Saved just now", "Not saved. Retry". */
export function DraftSaveState({
  quietWhenSaved,
  session,
}: {
  /** Show nothing while everything is saved; only saving, unsaved and failed states appear. */
  quietWhenSaved?: boolean
  session: AgentDraftSession
}) {
  const { t } = useLingui()
  const { editor } = session
  const { dirty, problems, save } = editor
  if (!editor.server) return null
  const firstProblem = problems[0] ?? ''
  const n = save.kind === 'saved' ? save.result.version : 0
  const [text, tone]: [string, 'blue' | 'green' | 'orange' | 'red'] =
    save.kind === 'saving'
      ? [t`Saving...`, 'blue']
      : save.kind === 'conflict'
        ? [t`Not saved: someone else changed this agent`, 'red']
        : save.kind === 'error'
          ? [t`Not saved.`, 'red']
          : save.kind === 'invalid'
            ? [t`Not saved: fix the problems shown`, 'red']
            : dirty && problems.length > 0
              ? [t`Not saved yet: ${firstProblem}`, 'red']
              : dirty
                ? [t`Unsaved changes`, 'orange']
                : save.kind === 'saved'
                  ? save.result.state === 'live'
                    ? [t`Saved and live (version ${n})`, 'green']
                    : [t`Saved just now (draft, version ${n})`, 'green']
                  : [t`All changes saved`, 'green']

  if (quietWhenSaved && tone === 'green') return null

  return (
    <span
      data-testid='agent-save-state'
      role='status'
      className={cn(
        'inline-flex items-center gap-1.5 text-12 leading-4 font-medium',
        tone === 'blue' && 'text-primary-11',
        tone === 'green' && 'text-green-11',
        tone === 'orange' && 'text-orange-11',
        tone === 'red' && 'text-red-11',
      )}
    >
      <Icon
        className='size-3.5 shrink-0'
        name={
          tone === 'red'
            ? 'lucide:circle-alert'
            : save.kind === 'saving'
              ? 'lucide:loader'
              : 'lucide:circle-check'
        }
      />
      {text}
      {save.kind === 'error' ? (
        <button
          className='font-medium underline hover:opacity-80 active:opacity-60'
          type='button'
          onClick={session.retry}
        >
          {t`Retry`}
        </button>
      ) : null}
    </span>
  )
}
