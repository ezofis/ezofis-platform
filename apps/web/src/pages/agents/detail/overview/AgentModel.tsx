import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { Option } from '@/types/option'
import { agentModelApi } from '@/api/v6/agentModel'
import Button from '@/components/base/button/Button'
import InputSelect from '@/components/base/inputs/InputSelect'
import { useAgentDetail } from '../AgentDetailContext'
import { overviewHeading, overviewSection, overviewText } from './sectionStyle'

const DEFAULT = '__default__'

/** The AI model the agent runs on. Admins choose one of the models EZOFIS opened for the account; everyone else only reads it. */
export default function AgentModel() {
  const { t } = useLingui()
  const { slug } = useAgentDetail()
  const queryClient = useQueryClient()
  const [picked, setPicked] = useState<null | string>(null)

  const queryKey = ['agent-builder', 'agent-model', slug]
  const model = useQuery({
    queryKey,
    retry: false,
    queryFn: () => agentModelApi.get(slug),
  })
  const save = useMutation({
    mutationFn: (id: string) =>
      agentModelApi.set(slug, id === DEFAULT ? null : id),
    onSuccess: (next) => {
      queryClient.setQueryData(queryKey, next)
      setPicked(null)
    },
  })

  if (model.isLoading) return null
  const view = model.data
  if (!view)
    return (
      <section className={overviewSection} data-testid='agent-model'>
        <h3 className={overviewHeading}>{t`Model`}</h3>
        <p
          className={overviewText}
        >{t`Could not read which model this agent uses.`}</p>
      </section>
    )

  const { chosen, effective } = view
  const current = effective.label ?? ''
  const ownModel = effective.source === 'own_model'
  const fallback = view.default.label ?? ''
  const options: Option[] = [
    { id: DEFAULT, name: t`Default (${fallback})` },
    ...view.choices.map((m) => ({ id: m.id, name: m.label })),
  ]
  // A model chosen by EZOFIS, or closed since, is not one of the choices.
  if (chosen && !view.choices.some((m) => m.id === chosen.id))
    options.push({ disabled: true, id: chosen.id, name: chosen.label })
  const saved = chosen?.id ?? DEFAULT
  const selected = picked ?? saved

  const pick = (id: string) => {
    save.reset()
    setPicked(id)
  }

  return (
    <section className={overviewSection} data-testid='agent-model'>
      <h3 className={overviewHeading}>{t`Model`}</h3>
      {ownModel ? (
        <p className={overviewText}>
          {t`${current}. This is your own model from Settings; every agent uses it.`}
        </p>
      ) : view.can_change ? (
        <>
          <div className='flex max-w-md items-end gap-2'>
            <InputSelect
              aria-label={t`Model`}
              className='flex-1'
              disabled={save.isPending}
              options={options}
              value={options.find((o) => o.id === selected) ?? null}
              onChange={(o) => o && pick(String(o.id))}
            />
            {selected !== saved ? (
              <Button
                label={t`Save`}
                loading={save.isPending}
                onClick={() => save.mutate(selected)}
              />
            ) : null}
          </div>
          <p className={overviewText}>
            {t`A change applies from the next run, without publishing. Answers can differ between models, so run the evaluation again.`}
          </p>
        </>
      ) : (
        <p className={overviewText}>{current}</p>
      )}
      {save.isError ? (
        <p className='text-12 text-red-11' role='alert'>
          {t`The model could not be changed. Try again.`}
        </p>
      ) : save.isSuccess ? (
        <p className='text-12 text-gray-11' role='status'>
          {t`Saved. The next run uses ${current}.`}
        </p>
      ) : null}
    </section>
  )
}
