import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { ModelSource } from '@/api/v6/agentModel'
import type { Option } from '@/types/option'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import {
  type AgentModelsView,
  getAgentBuilderModels,
  setAgentBuilderAllowedModels,
  setAgentBuilderModel,
  type StaffAgentModel,
} from '@/api/v6/staff'
import Alert from '@/components/base/Alert'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import Card from '@/components/base/Card'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputSelect from '@/components/base/inputs/InputSelect'
import showToast from '@/components/base/toast/showToast'
import { NONE } from './helpers'

type Props = { tenantId: string }

/** The model of each Agent Builder agent of the selected customer, and the models the customer's own admins may choose from. */
const AgentBuilderModelsCard = ({ tenantId }: Props) => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const queryKey = ['staff', 'agent-models', tenantId]
  /** Rows changed but not saved yet: agent slug → model id (or NONE). */
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [allowedEdit, setAllowedEdit] = useState<null | string[]>(null)

  const models = useQuery({
    queryKey,
    retry: false,
    queryFn: () => getAgentBuilderModels(tenantId),
  })

  const failed = (e: AxiosError) =>
    showToast({
      message: getV6ApiErrorMessage(e.response?.data, t`Could not save`),
      variant: 'error',
    })
  const saved = (next: AgentModelsView, message: string) => {
    queryClient.setQueryData(queryKey, next)
    showToast({ message, variant: 'success' })
  }

  const saveModel = useMutation({
    mutationFn: ({ id, slug }: { id: string; slug: string }) =>
      setAgentBuilderModel(tenantId, slug, id === NONE ? null : id),
    onError: failed,
    onSuccess: (next, { slug }) => {
      setEdits(({ [slug]: _done, ...rest }) => rest)
      saved(next, t`Saved. The agent's next run uses it.`)
    },
  })
  const saveAllowed = useMutation({
    mutationFn: (ids: string[]) => setAgentBuilderAllowedModels(tenantId, ids),
    onError: failed,
    onSuccess: (next) => {
      setAllowedEdit(null)
      saved(next, t`Saved the models the customer's admins may choose.`)
    },
  })

  const sourceText: Record<ModelSource, string> = {
    agent: t`Set for this agent`,
    agent_builder: t`Default for all agents`,
    customer: t`Customer default`,
    own_model: t`Customer's own model`,
    shared_agent: t`Follows its agent`,
    system: t`System default`,
  }

  const view = models.data
  if (!view) {
    const off = (models.error as AxiosError | null)?.response?.status === 404
    return models.error ? (
      <Card title={t`Agent Builder models`}>
        {off ? (
          <p className='text-12 text-gray-10'>
            {t`Agent Builder is not switched on for this customer.`}
          </p>
        ) : (
          <Alert
            text={t`The models of this customer's agents could not be read.`}
            variant='red'
          />
        )}
      </Card>
    ) : null
  }

  const agents = view.agents.filter((a) => a.status !== 'archived')
  const optionsFor = (agent: StaffAgentModel): Option[] => {
    const list = view.models.map((m) => ({ id: m.id, name: m.label }))
    const { chosen } = agent
    if (chosen && !list.some((o) => o.id === chosen.id)) {
      const name = chosen.label
      list.push({ id: chosen.id, name: t`${name} (switched off)` })
    }
    // A workflow copy without its own model follows the agent it was made from.
    const none = agent.copy_of ? t`Same as its agent` : t`Use the default`
    return [{ id: NONE, name: none }, ...list]
  }

  const allowed = allowedEdit ?? view.allowed_model_ids
  const allowedChanged =
    allowed.length !== view.allowed_model_ids.length ||
    allowed.some((id) => !view.allowed_model_ids.includes(id))
  const defaultLabel = view.default.label ?? ''
  const ownModel = view.own_model ?? ''

  return (
    <Card title={t`Agent Builder models`}>
      <p className='mb-3 text-12 text-gray-10'>
        {t`Each agent can have its own model. Without one it uses the default for all agents, now ${defaultLabel}. Fallbacks stay the ones of the inference point "agent-builder" above.`}
      </p>
      {view.own_model && (
        <div className='mb-3'>
          <Alert
            text={t`This customer uses its own model (${ownModel}) for every agent. What you set here has no effect while that is on.`}
          />
        </div>
      )}

      {agents.length === 0 ? (
        <p className='text-13 text-gray-10'>{t`This customer has no agents yet.`}</p>
      ) : (
        <table className='w-full text-left text-13'>
          <thead className='text-12 text-gray-10'>
            <tr>
              <th className='pb-2 font-medium'>{t`Agent`}</th>
              <th className='pb-2 font-medium'>{t`Model used now`}</th>
              <th className='pb-2 font-medium'>{t`Comes from`}</th>
              <th className='pb-2 font-medium'>{t`Change model`}</th>
            </tr>
          </thead>
          <tbody>
            {agents.map((agent) => {
              const options = optionsFor(agent)
              const { copy_of: base, name, slug } = agent
              const current = agent.chosen?.id ?? NONE
              const selected = edits[slug] ?? current
              return (
                <tr className='border-t border-gray-3 align-top' key={slug}>
                  <td className='py-2 pr-3'>
                    <div className='font-medium text-gray-13'>{name}</div>
                    <div className='text-12 text-gray-10'>
                      {base ? t`Workflow copy of ${base}` : slug}
                    </div>
                  </td>
                  <td className='py-2 pr-3'>{agent.effective.label}</td>
                  <td className='py-2 pr-3'>
                    <Badge
                      label={sourceText[agent.effective.source]}
                      color={
                        agent.effective.source === 'agent' ? 'green' : 'gray'
                      }
                    />
                  </td>
                  <td className='w-80 py-2'>
                    <div className='flex items-center gap-2'>
                      <InputSelect
                        aria-label={t`Model for ${name}`}
                        className='flex-1'
                        options={options}
                        value={
                          options.find((o) => o.id === selected) ?? options[0]
                        }
                        onChange={(o) =>
                          o && setEdits({ ...edits, [slug]: String(o.id) })
                        }
                      />
                      {selected !== current && (
                        <Button
                          label={t`Save`}
                          loading={
                            saveModel.isPending &&
                            saveModel.variables.slug === slug
                          }
                          onClick={() =>
                            saveModel.mutate({ id: selected, slug })
                          }
                        />
                      )}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}

      <div className='mt-6 border-t border-gray-3 pt-4'>
        <div className='text-13 font-medium text-gray-12'>
          {t`Models the customer's admins may choose`}
        </div>
        <p className='mt-1 mb-3 text-12 text-gray-10'>
          {t`Tick none to keep model changes with EZOFIS. Removing a model here does not change agents that already use it.`}
        </p>
        <div className='flex flex-wrap gap-x-6 gap-y-2'>
          {view.models.map((m) => (
            <InputCheckbox
              checked={allowed.includes(m.id)}
              key={m.id}
              label={m.label}
              onChange={(on) =>
                setAllowedEdit(
                  on ? [...allowed, m.id] : allowed.filter((id) => id !== m.id),
                )
              }
            />
          ))}
        </div>
        <div className='mt-3'>
          <Button
            disabled={!allowedChanged}
            label={t`Save allowed models`}
            loading={saveAllowed.isPending}
            onClick={() => saveAllowed.mutate(allowed)}
          />
        </div>
      </div>
    </Card>
  )
}

AgentBuilderModelsCard.displayName = 'AgentBuilderModelsCard'
export default AgentBuilderModelsCard
