import { useLingui } from '@lingui/react/macro'
import { useEffect, useState } from 'react'
import Button from '@/components/base/button/Button'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import showToast from '@/components/base/toast/showToast'
import useStaffAccess from '@/hooks/useStaffAccess'
import authUserStore from '@/stores/authUserStore'
import { isAdminRole } from '@/utils/sessionPermissions'
import useAgentWorkflowCopy from '../../../hooks/useAgentWorkflowCopy'
import useWorkflowStore from '../../../stores/useWorkflowStore'
import { savedWorkflowId } from '../../../utils/agentCopyModel'
import SettingCard from './SettingCard'

type Ask = 'back' | 'make' | 'promote' | 'update' | null

/**
 * Where the changes made to this agent apply: every workflow that uses it, or this workflow only (an own copy of the agent). The editors below
 * follow the step's agent, so after the choice they edit the copy or the shared agent without further wiring. The sentences say what happens;
 * nothing here names models, tokens or run ids.
 */
export default function AgentScopeSection({
  agentName,
  agentSlug,
  askBackKey = 0,
  dirty = false,
  pendingWorkflow = false,
  onPending,
  onRepoint,
}: {
  agentName: string
  agentSlug: string
  /** Goes up when the Agent tab's save bar asks to go back to the shared agent: this card then asks to confirm. */
  askBackKey?: number
  /** The agent has unsaved changes: choosing "This workflow only" waits for the Agent tab's Save, so the changes go into the copy. */
  dirty?: boolean
  /** "This workflow only" was chosen and is waiting for that Save (the same choice as on the Agent tab's save bar). */
  pendingWorkflow?: boolean
  onPending?: (target: 'all' | 'workflow') => void
  onRepoint: (from: string, to: string) => void
}) {
  const { t } = useLingui()
  const workflowId = savedWorkflowId(
    String(useWorkflowStore((s) => s.workflowId) ?? ''),
  )
  const role = authUserStore((s) => s.session?.role)
  const { isStaff } = useStaffAccess()
  const canPromote = isAdminRole(role) || isStaff
  const { copy, make, promote, retire, update } =
    useAgentWorkflowCopy(agentSlug)
  const [ask, setAsk] = useState<Ask>(null)
  const [error, setError] = useState('')

  const onCopy = Boolean(copy && copy.state === 'active')
  const busy =
    make.isPending || update.isPending || promote.isPending || retire.isPending
  const fail = () =>
    setError(t`That did not work. Nothing was changed. Try again.`)

  const makeCopy = () => {
    setError('')
    make.mutate(
      { baseSlug: agentSlug, workflowId },
      {
        onError: fail,
        onSuccess: (made) => {
          onRepoint(agentSlug, made.copySlug)
          setAsk(null)
          showToast({
            message: t`This workflow now has its own copy of the agent. Save the workflow to keep it.`,
            variant: 'success',
          })
        },
      },
    )
  }

  const goBack = () => {
    if (!copy) return
    setError('')
    retire.mutate(copy.copySlug, {
      onError: fail,
      onSuccess: (done) => {
        onRepoint(done.copySlug, done.baseSlug)
        setAsk(null)
        showToast({
          message: t`This workflow uses the shared agent again. Save the workflow to keep it.`,
          variant: 'success',
        })
      },
    })
  }

  const updateCopy = () => {
    if (!copy) return
    setError('')
    update.mutate(copy.copySlug, {
      onError: fail,
      onSuccess: () => {
        setAsk(null)
        showToast({
          message: t`The shared agent's latest version is in the copy as a draft. Review it, then save.`,
          variant: 'success',
        })
      },
    })
  }

  const promoteCopy = () => {
    if (!copy) return
    setError('')
    promote.mutate(copy.copySlug, {
      onError: fail,
      onSuccess: () => {
        setAsk(null)
        showToast({
          message: t`Your changes now apply to every workflow that uses this agent.`,
          variant: 'success',
        })
      },
    })
  }

  useEffect(() => {
    if (askBackKey > 0 && onCopy) setAsk('back')
  }, [askBackKey, onCopy])

  const choose = (id: string) => {
    setError('')
    if (dirty && onPending) {
      onPending(id === 'workflow' ? 'workflow' : 'all')
      setAsk(null)
      return
    }
    if (id === 'workflow' && !onCopy) setAsk('make')
    else if (id === 'all' && onCopy) setAsk('back')
    else setAsk(null)
  }

  const name = copy?.baseName || agentName
  const basedOn = copy?.basedOnVersion ?? 0
  const sharedLive = copy?.sharedLiveVersion ?? 0

  return (
    <SettingCard
      description={t`Where your changes to this agent's instructions, skills, tables and checks apply.`}
      icon='lucide:split'
      iconClassName='text-teal-10'
      testId='agent-scope'
      title={t`Changes apply to`}
    >
      {!workflowId ? (
        <p className='text-12 text-gray-11' data-testid='agent-scope-unsaved'>
          {t`Save the workflow first to give it its own copy of this agent.`}
        </p>
      ) : (
        <>
          <InputSegmentedControl
            options={[
              { id: 'all', name: t`All workflows that use this agent` },
              { id: 'workflow', name: t`This workflow only` },
            ]}
            value={
              (dirty && onPending ? pendingWorkflow : onCopy)
                ? { id: 'workflow', name: t`This workflow only` }
                : { id: 'all', name: t`All workflows that use this agent` }
            }
            onChange={(opt) => choose(String(opt.id))}
          />
          <p
            className='text-12 text-gray-11'
            data-testid={onCopy && copy ? 'agent-copy-badge' : undefined}
          >
            {dirty && onPending
              ? pendingWorkflow
                ? t`When you click Save on the Agent tab, only this workflow gets your changes.`
                : t`When you click Save on the Agent tab, every workflow that uses ${name} gets your changes.`
              : onCopy
                ? t`This workflow has its own copy of ${name} (from shared v${basedOn}). Other workflows are not affected.`
                : t`Changes you make to ${name} apply to every workflow that uses it.`}
          </p>
        </>
      )}

      {onCopy && copy?.updateAvailable ? (
        <div
          className='flex flex-col gap-2 rounded-lg bg-orange-2 px-3 py-2 text-12 text-orange-11'
          data-testid='agent-copy-update'
        >
          <span>
            {t`The shared agent has been updated (version ${sharedLive}). This workflow uses its own copy, based on version ${basedOn}.`}
          </span>
          <div>
            <Button
              color='orange'
              disabled={busy}
              label={t`Update my copy`}
              size='sm'
              variant='outline'
              onClick={() => setAsk('update')}
            />
          </div>
        </div>
      ) : null}

      {/* Hidden while the agent has unsaved edits: they are saved from the Agent tab first. */}
      {onCopy && copy && !dirty ? (
        <div className='flex flex-wrap gap-2'>
          <Button
            data-testid='agent-copy-open'
            label={t`Open this workflow's agent`}
            size='sm'
            suffixIcon='lucide:external-link'
            variant='outline'
            onClick={() =>
              window.open(
                `/agents/${encodeURIComponent(copy.copySlug)}`,
                '_blank',
                'noopener',
              )
            }
          />
        </div>
      ) : null}

      {ask ? (
        <div
          className='flex flex-col gap-2 rounded-lg border border-gray-5 bg-gray-2 px-3 py-2 text-12 text-gray-12'
          data-testid='agent-scope-confirm'
          role='alertdialog'
        >
          <span>
            {ask === 'make'
              ? t`This makes a copy of ${name} for this workflow only. Changes you make to the copy will not affect other workflows. You can go back to the shared agent at any time.`
              : ask === 'back'
                ? canPromote
                  ? t`All workflows: either every workflow gets this copy's changes, or this workflow goes back to the shared agent (the copy is kept but no longer used).`
                  : t`This workflow will use the shared agent again. The copy and its changes are kept, but this workflow stops using them.`
                : ask === 'update'
                  ? t`The shared agent's latest version is put in the copy as a draft, for you to review and save. Changes made only in this copy are replaced in that draft.`
                  : t`This replaces the shared agent for every workflow that uses it. The previous version stays in the history and can be restored.`}
          </span>
          <div className='flex gap-2'>
            <Button
              disabled={busy}
              size='sm'
              label={
                ask === 'make'
                  ? t`Make a copy`
                  : ask === 'back'
                    ? t`Use the shared agent`
                    : ask === 'update'
                      ? t`Update my copy`
                      : t`Use for all workflows`
              }
              onClick={
                ask === 'make'
                  ? makeCopy
                  : ask === 'back'
                    ? goBack
                    : ask === 'update'
                      ? updateCopy
                      : promoteCopy
              }
            />
            {ask === 'back' && canPromote ? (
              <Button
                disabled={busy}
                label={t`Use my changes in all workflows`}
                size='sm'
                variant='outline'
                onClick={promoteCopy}
              />
            ) : null}
            <Button
              disabled={busy}
              label={t`Cancel`}
              size='sm'
              variant='outline'
              onClick={() => setAsk(null)}
            />
          </div>
        </div>
      ) : null}
      {error ? (
        <p className='text-12 text-red-11' role='alert'>
          {error}
        </p>
      ) : null}
    </SettingCard>
  )
}
