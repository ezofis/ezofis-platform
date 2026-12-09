import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { CheckView } from '@/api/v6/agentChecks'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import type { AgentNodeSettings } from '../../../utils/agentNode'
import useAgentChecks from '../../../hooks/useAgentChecks'
import {
  checkLabel,
  newAdvancedCheck,
  newBuilderCheck,
} from '../../../utils/agentChecksModel'
import AgentCheckForm from './AgentCheckForm'

interface Props {
  agent: AgentNodeSettings
  slug: string
  /** Read-only checks of the published version, shown when the editor cannot load. */
  fallback?: Array<{ id: string; message?: string; severity: string }>
  /** Show the per-step "make this warning an error" switch. Off outside a workflow step. */
  nodeSeverity?: boolean
  update: (patch: (prev: AgentNodeSettings) => AgentNodeSettings) => void
}

/**
 * The agent's checks: list, add, edit, delete, test and Save. Checks belong to
 * the agent (every workflow that uses it); "Severity at this node" is the one
 * per-node setting and can only make a warning stricter.
 */
export default function AgentChecksEditor({
  agent,
  fallback = [],
  nodeSeverity = true,
  slug,
  update,
}: Props) {
  const { t } = useLingui()
  const ed = useAgentChecks(slug)
  const [openIndex, setOpenIndex] = useState<number | null>(null)
  const [deleteIndex, setDeleteIndex] = useState<number | null>(null)
  const { checks, server } = ed

  if (ed.isLoading || ed.isError || !server || !checks)
    return (
      <div className='space-y-1.5'>
        <p className='text-11 text-gray-9'>
          {ed.isLoading
            ? t`Loading the checks...`
            : t`Editing the checks is not available yet.`}
        </p>
        {fallback.map((v) => (
          <div
            className='flex items-center justify-between gap-3 rounded-lg border border-gray-3 px-2.5 py-1.5'
            data-testid={`agent-validator-${v.id}`}
            key={v.id}
          >
            <div className='min-w-0'>
              <div className='truncate text-12 font-medium text-gray-12'>
                {v.id}
              </div>
              <div className='line-clamp-2 text-11 text-gray-9'>
                {v.message}
              </div>
            </div>
            <InputSwitch
              disabled={v.severity === 'error'}
              checked={
                v.severity === 'error' ||
                agent.validatorOverrides?.[v.id] === 'error'
              }
              onChange={(checked) =>
                update((prev) => {
                  const next = { ...prev.validatorOverrides }
                  if (checked) next[v.id] = 'error'
                  else delete next[v.id]
                  return { ...prev, validatorOverrides: next }
                })
              }
            />
          </div>
        ))}
      </div>
    )

  const setCheck = (i: number, next: CheckView) =>
    ed.edit((prev) => prev.map((c, j) => (j === i ? next : c)))
  const add = (advanced: boolean) => {
    const first = server.templates[0]
    if (!advanced && !first) return
    ed.edit((prev) => [
      ...prev,
      advanced ? newAdvancedCheck() : newBuilderCheck(first),
    ])
    setOpenIndex(checks.length)
  }
  const doomed = deleteIndex === null ? undefined : checks[deleteIndex]
  const doomedName = doomed ? checkLabel(doomed) : ''
  const draftReason =
    ed.save.kind === 'saved'
      ? (ed.save.result.publish_blocked?.issues?.[0] ?? '')
      : ''

  return (
    <div className='space-y-2' data-testid='agent-checks-editor'>
      {checks.length === 0 ? (
        <p className='text-11 text-gray-9'>{t`No checks yet. A check says what a good answer looks like.`}</p>
      ) : null}
      {checks.map((c, i) => {
        const open = openIndex === i
        const strict =
          c.severity === 'error' || agent.validatorOverrides?.[c.id] === 'error'
        return (
          <div
            className='rounded-lg border border-gray-3 bg-surface'
            data-testid={`agent-validator-${c.id || `new-${i}`}`}
            key={c.id || `new-${i}`}
          >
            <div className='flex items-center gap-2 px-2.5 py-1.5'>
              <button
                aria-expanded={open}
                className='flex min-w-0 flex-1 flex-col items-start text-left'
                type='button'
                onClick={() => setOpenIndex(open ? null : i)}
              >
                <span className='flex max-w-full items-center gap-1.5'>
                  <span className='truncate text-12 font-medium text-gray-12'>
                    {checkLabel(c) || t`(new check)`}
                  </span>
                  <Badge
                    color={c.severity === 'error' ? 'red' : 'yellow'}
                    label={c.severity === 'error' ? t`Error` : t`Warning`}
                  />
                  {!c.builder ? (
                    <Badge color='gray' label={t`Advanced`} />
                  ) : null}
                </span>
                <span className='line-clamp-2 text-11 text-gray-9'>
                  {c.plain?.text || c.message}
                </span>
              </button>
              {nodeSeverity ? (
                <div
                  className='flex shrink-0 items-center gap-1'
                  title={t`Severity at this node`}
                >
                  <InputSwitch
                    checked={strict}
                    disabled={c.severity === 'error' || !c.id}
                    onChange={(checked) =>
                      update((prev) => {
                        const next = { ...prev.validatorOverrides }
                        if (checked) next[c.id] = 'error'
                        else delete next[c.id]
                        return { ...prev, validatorOverrides: next }
                      })
                    }
                  />
                </div>
              ) : null}
              <IconButton
                ariaLabel={t`Delete check`}
                color='primary'
                icon='lucide:trash-2'
                size='sm'
                variant='ghost'
                onClick={() => setDeleteIndex(i)}
              />
            </div>
            {open ? (
              <AgentCheckForm
                check={c}
                editor={server}
                slug={slug}
                onChange={(next) => setCheck(i, next)}
              />
            ) : null}
          </div>
        )
      })}
      {nodeSeverity ? (
        <p className='text-11 text-gray-9'>
          {t`The switch makes a warning an error at this node only; it is never looser than the agent's own errors. Checks themselves change for every workflow that uses this agent.`}
        </p>
      ) : null}
      <div className='flex flex-wrap gap-2'>
        <Button
          icon='lucide:plus'
          label={t`Add check`}
          size='sm'
          variant='outline'
          onClick={() => add(false)}
        />
        <Button
          label={t`Add advanced check`}
          size='sm'
          variant='ghost'
          onClick={() => add(true)}
        />
      </div>

      {ed.dirty ? (
        <div
          className='space-y-1.5 rounded-lg border border-gray-3 p-2.5'
          data-testid='agent-checks-save'
        >
          {ed.problems.map((p) => (
            <p className='text-11 text-red-11' key={p}>
              {p}
            </p>
          ))}
          {ed.save.kind === 'invalid'
            ? ed.save.issues.map((i, k) => (
                <p className='text-11 text-red-11' key={k}>
                  {i.path ? `${i.path}: ` : ''}
                  {i.message}
                </p>
              ))
            : null}
          {ed.save.kind === 'conflict' ? (
            <p className='text-11 text-red-11'>
              {t`Someone else changed this agent. Reload to see their change; your edits here will be lost.`}{' '}
              <button
                className='underline'
                type='button'
                onClick={ed.reload}
              >{t`Reload`}</button>
            </p>
          ) : null}
          {ed.save.kind === 'error' ? (
            <p className='text-11 text-red-11'>{t`Saving failed. Try again.`}</p>
          ) : null}
          <div className='flex gap-2'>
            <Button
              disabled={ed.problems.length > 0}
              label={t`Save checks`}
              loading={ed.save.kind === 'saving'}
              size='sm'
              onClick={() => void ed.saveNow()}
            />
            <Button
              label={t`Discard changes`}
              size='sm'
              variant='ghost'
              onClick={ed.reload}
            />
          </div>
        </div>
      ) : ed.save.kind === 'saved' ? (
        <p className='text-11 text-green-11' data-testid='agent-checks-saved'>
          {ed.save.result.outcome === 'published'
            ? t`Saved. The new version is live.`
            : ed.save.result.outcome === 'draft'
              ? draftReason
                ? t`Saved as a draft: ${draftReason}`
                : t`Saved as a draft. It waits for the evaluation.`
              : t`Nothing changed.`}
        </p>
      ) : null}

      <ConfirmDialog
        confirmLabel={t`Delete`}
        description={t`Delete the check ${doomedName}? It stops applying to every workflow that uses this agent once you Save.`}
        opened={deleteIndex !== null}
        title={t`Delete check`}
        variant='danger'
        onCancel={() => setDeleteIndex(null)}
        onConfirm={() => {
          if (deleteIndex !== null)
            ed.edit((prev) => prev.filter((_, j) => j !== deleteIndex))
          setOpenIndex(null)
          setDeleteIndex(null)
        }}
      />
    </div>
  )
}
