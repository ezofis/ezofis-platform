import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { Option } from '@/types/option'
import {
  agentUseApi,
  agentUseKeys,
  toUseError,
  type UseAttachBody,
  type UseAttachResult,
  type UseRuleChoice,
} from '@/api/v6/agentUse'
import { workflowsApiV6 } from '@/api/v6/workflows'
import Button from '@/components/base/button/Button'
import InputSelect from '@/components/base/inputs/InputSelect'
import { agentDraftKey } from '@/pages/workflows/hooks/useAgentDraftEditor'
import { stepOptions } from './useItModel'
import UseResult from './UseResult'
import useUseErrorText from './useUseErrorText'

const loadWorkflows = async () => {
  const { data, error } = await workflowsApiV6.getWorkflows()
  if (error) throw new Error(String(error))
  return data?.items ?? []
}

const loadWorkflow = async (id: string) => {
  const { data, error } = await workflowsApiV6.getWorkflowById(id)
  if (error) throw new Error(String(error))
  return data
}

/**
 * "Add to an existing workflow" (`POST use/attach`): pick a workflow and the
 * step the agent follows. The server puts the agent step on that step's way
 * out, suggests the mapping and checks the workflow before saving. When the
 * step has several ways out the server lists them and the person picks one;
 * a published workflow needs an explicit "add it anyway".
 */
export default function AddToWorkflow({ slug }: { slug: string }) {
  const { t } = useLingui()
  const client = useQueryClient()
  const errorText = useUseErrorText()
  const [workflow, setWorkflow] = useState<Option | null>(null)
  const [step, setStep] = useState<Option | null>(null)
  const [rules, setRules] = useState<UseRuleChoice[]>([])
  const [askLive, setAskLive] = useState(false)

  const workflows = useQuery({
    queryFn: loadWorkflows,
    queryKey: ['agent-builder', 'use', 'workflows'],
    retry: false,
    staleTime: 60 * 1000,
  })
  const detail = useQuery({
    enabled: Boolean(workflow?.id),
    queryKey: ['agent-builder', 'use', 'workflow', workflow?.id],
    retry: false,
    queryFn: () => loadWorkflow(String(workflow?.id)),
  })

  const attach = useMutation({
    mutationFn: (body: UseAttachBody) => agentUseApi.attach(slug, body),
    onError: (e) => {
      const err = toUseError(e)
      setRules(err.rules)
      setAskLive(err.code === 'workflow_is_live')
    },
    onSuccess: async () => {
      setRules([])
      setAskLive(false)
      // The header's "Used by N workflows" comes from the draft: refresh both.
      await Promise.all([
        client.invalidateQueries({ queryKey: agentUseKeys.whereUsed(slug) }),
        client.invalidateQueries({ queryKey: agentDraftKey(slug) }),
      ])
    },
  })

  const workflowOptions: Option[] = (workflows.data ?? []).map((w) => ({
    id: w.id,
    name: w.name || t`Untitled workflow`,
  }))
  const steps: Option[] = stepOptions(detail.data)

  const send = (extra: Partial<UseAttachBody> = {}) => {
    if (!workflow || !step) return
    attach.mutate({
      afterStepId: String(step.id),
      workflowId: String(workflow.id),
      ...extra,
    })
  }

  const pickWorkflow = (value: Option | null) => {
    setWorkflow(value)
    setStep(null)
    setRules([])
    setAskLive(false)
    attach.reset()
  }
  const pickStep = (value: Option | null) => {
    setStep(value)
    setRules([])
    setAskLive(false)
    attach.reset()
  }

  const done = attach.data
  const ruleLabel = (rule: UseRuleChoice) => {
    const action = rule.action || rule.id
    const to = rule.toStepName
    return t`${action} (to ${to})`
  }
  const doneTitle = (result: UseAttachResult) => {
    const step = result.stepName
    const wf = result.workflowName
    return result.live
      ? t`Added "${step}" to the published workflow "${wf}". New requests run it now.`
      : t`Added "${step}" to the workflow "${wf}".`
  }
  const failed = attach.isError && !askLive && !rules.length

  return (
    <section
      aria-label={t`Add to an existing workflow`}
      className='space-y-3 rounded-xl border border-gray-4 bg-surface p-4'
      data-testid='use-attach'
    >
      <div>
        <h3 className='text-14 font-semibold text-gray-12'>{t`Add to an existing workflow`}</h3>
        <p className='text-12 text-gray-10'>
          {t`Choose a workflow and the step the agent comes after. Nothing else in the workflow changes.`}
        </p>
      </div>
      {workflows.isError ? (
        <div className='flex items-center gap-2 text-13 text-gray-11'>
          <span>{t`Could not load your workflows.`}</span>
          <Button
            color='gray'
            label={t`Try again`}
            size='xs'
            variant='outline'
            onClick={() => void workflows.refetch()}
          />
        </div>
      ) : (
        <div className='grid gap-2 md:grid-cols-2'>
          <InputSelect
            disabled={attach.isPending}
            label={t`Workflow`}
            loading={workflows.isLoading}
            options={workflowOptions}
            placeholder={t`Choose a workflow`}
            value={workflow}
            searchable
            onChange={pickWorkflow}
          />
          <InputSelect
            disabled={!workflow || detail.isLoading || attach.isPending}
            label={t`After this step`}
            loading={detail.isLoading}
            options={steps}
            placeholder={t`Choose a step`}
            value={step}
            searchable
            onChange={pickStep}
          />
        </div>
      )}
      {detail.isError ? (
        <p className='text-13 text-red-11' role='alert'>
          {t`Could not load this workflow's steps.`}
        </p>
      ) : null}
      {!rules.length && !askLive ? (
        <Button
          data-testid='use-attach-submit'
          disabled={!workflow || !step}
          label={t`Add the agent`}
          loading={attach.isPending}
          onClick={() => send()}
        />
      ) : null}

      {rules.length ? (
        <div
          className='space-y-2 rounded-lg border border-gray-4 p-3'
          data-testid='use-attach-rules'
        >
          <p className='text-13 text-gray-12'>{errorText(attach.error)}</p>
          <div className='flex flex-wrap gap-2'>
            {rules.map((rule) => (
              <Button
                color='gray'
                data-testid={`use-attach-rule-${rule.id}`}
                key={rule.id}
                label={ruleLabel(rule)}
                loading={attach.isPending}
                variant='outline'
                onClick={() => send({ ruleId: rule.id })}
              />
            ))}
          </div>
        </div>
      ) : null}

      {askLive ? (
        <div
          className='space-y-2 rounded-lg border border-orange-4 bg-orange-2 p-3 text-13 text-orange-11'
          data-testid='use-attach-live'
          role='alert'
        >
          <p>{errorText(attach.error)}</p>
          <div className='flex flex-wrap gap-2'>
            <Button
              color='orange'
              data-testid='use-attach-confirm-live'
              label={t`Add it to the live workflow`}
              loading={attach.isPending}
              onClick={() =>
                send({
                  confirmLive: true,
                  ruleId: attach.variables?.ruleId,
                })
              }
            />
            <Button
              color='gray'
              label={t`Cancel`}
              variant='outline'
              onClick={() => pickStep(step)}
            />
          </div>
        </div>
      ) : null}

      {failed ? (
        <p
          className='text-13 text-red-11'
          data-testid='use-attach-error'
          role='alert'
        >
          {errorText(attach.error)}
        </p>
      ) : null}
      {done ? (
        <UseResult
          inputs={done.inputs}
          notes={done.notes}
          outputs={done.outputs}
          title={doneTitle(done)}
          unmapped={done.unmapped}
          workflowId={done.workflowId}
        />
      ) : null}
    </section>
  )
}
