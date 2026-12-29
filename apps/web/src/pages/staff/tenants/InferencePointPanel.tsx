import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { Option } from '@/types/option'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import {
  type InferencePoint,
  runGatewaySample,
  type SampleResult,
  setGatewayAgentModel,
  type TenantDetail,
} from '@/api/v6/staff'
import Alert from '@/components/base/Alert'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import Card from '@/components/base/Card'
import InputSelect from '@/components/base/inputs/InputSelect'
import showToast from '@/components/base/toast/showToast'
import {
  costLabel,
  defaultsFromRanking,
  modelIdBySlug,
  NONE,
  routeLabels,
  sourceLabel,
} from './helpers'

type Props = { detail: TenantDetail; point: InferencePoint }

const toOption = (id: string, name: string): Option => ({ id, name, value: id })

/** One inference point of one customer: its model and fallback route, a Burgr dry run, and where to set the default. */
const InferencePointPanel = ({ detail, point }: Props) => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const tenantId = detail.tenant.id
  const [sample, setSample] = useState<null | SampleResult>(null)

  const noneOption = toOption(NONE, t`None`)
  const options = [
    noneOption,
    ...detail.models.map((m) => toOption(m.id, `${m.label} (${m.model})`)),
  ]
  const initial = (index: number) => {
    const ref = index === 0 ? point.model : point.fallbacks[index - 1]
    return modelIdBySlug(detail.models, ref?.slug)
  }
  const [primary, setPrimary] = useState(initial(0))
  const [fallback1, setFallback1] = useState(initial(1))
  const [fallback2, setFallback2] = useState(initial(2))

  const apply = (next: TenantDetail) => {
    queryClient.setQueryData(['staff', 'tenant', tenantId], next)
    queryClient.invalidateQueries({ queryKey: ['staff', 'tenants'] })
    queryClient.invalidateQueries({
      queryKey: ['staff', 'agent-models', tenantId],
    })
  }
  const failed = (e: AxiosError) =>
    showToast({
      message: getV6ApiErrorMessage(e.response?.data, t`Could not save`),
      variant: 'error',
    })

  const run = useMutation({
    mutationFn: () => runGatewaySample(tenantId, point.slug),
    onError: failed,
    onSuccess: setSample,
  })
  const save = useMutation({
    mutationFn: (body: Parameters<typeof setGatewayAgentModel>[2]) =>
      setGatewayAgentModel(tenantId, point.slug, body),
    onError: failed,
    onSuccess: (next) => {
      apply(next)
      showToast({
        message: t`Saved. The next AI call for this customer uses it.`,
        variant: 'success',
      })
    },
  })

  const pick = (id: string) => options.find((o) => o.id === id) ?? noneOption
  const body = {
    fallback2_model_id: fallback2 === NONE ? null : fallback2,
    fallback_model_id: fallback1 === NONE ? null : fallback1,
    model_id: primary === NONE ? null : primary,
  }
  const lastModel = point.recent?.model_used ?? t`failed`
  const lastRoute = point.recent?.models_tried.join(' → ') ?? ''
  const lastRetries = point.recent?.retries ?? 0
  const sampleText = sample?.sample ?? ''
  const useCase = sample?.use_case || t`general`
  const goalText = sample?.goal ?? ''
  const ownMode = sample?.private_mode ?? ''
  const unreachable = (sample?.not_callable ?? []).join(', ')
  const fromBurgr =
    sample?.status === 'ok' && sample.ranking
      ? defaultsFromRanking(sample.ranking, detail.models)
      : null

  return (
    <Card
      right={<Badge color='blue' label={sourceLabel(point.source)} />}
      title={point.name}
    >
      <p className='text-12 text-gray-10'>{point.description}</p>

      <div className='mt-4'>
        <div className='text-12 font-medium text-gray-10'>
          {t`Route used now`}
        </div>
        <div className='mt-1 flex flex-wrap items-center gap-2 text-13 text-gray-13'>
          {routeLabels(point).map((label, index) => (
            <span className='flex items-center gap-2' key={`${label}-${index}`}>
              {index > 0 && <span className='text-gray-9'>→</span>}
              <Badge
                color={index === 0 ? 'blue' : 'gray'}
                label={`${index === 0 ? t`Model` : t`Fallback ${index}`}: ${label}`}
              />
            </span>
          ))}
        </div>
        {point.fallbacks.length === 0 && (
          <p className='mt-1 text-12 text-gray-10'>
            {t`No catalog fallback is set. When a call fails the gateway retries it, then moves down Burgr's ranking.`}
          </p>
        )}
        {point.recent && (
          <p className='mt-2 text-12 text-gray-10'>
            {lastRetries > 0
              ? t`Last call: ${lastModel} after ${lastRoute}, ${lastRetries} retries.`
              : t`Last call: ${lastModel} after ${lastRoute}.`}
          </p>
        )}
      </div>

      <div className='mt-5 grid gap-3 md:grid-cols-3'>
        <InputSelect
          label={t`Model`}
          options={options}
          value={pick(primary)}
          onChange={(o) => o && setPrimary(String(o.id))}
        />
        <InputSelect
          label={t`Fallback 1`}
          options={options}
          value={pick(fallback1)}
          onChange={(o) => o && setFallback1(String(o.id))}
        />
        <InputSelect
          label={t`Fallback 2`}
          options={options}
          value={pick(fallback2)}
          onChange={(o) => o && setFallback2(String(o.id))}
        />
      </div>
      <div className='mt-3 flex flex-wrap gap-3'>
        <Button
          disabled={primary === NONE}
          label={t`Save for this inference point`}
          loading={save.isPending}
          onClick={() => save.mutate(body)}
        />
        <Button
          color='red'
          disabled={!point.own_row}
          label={t`Remove (use the customer default)`}
          loading={save.isPending}
          variant='outline'
          onClick={() => save.mutate({ model_id: null })}
        />
      </div>

      <div className='mt-6 border-t border-gray-3 pt-4'>
        <div className='flex flex-wrap items-center gap-3'>
          <Button
            label={t`Try a sample with Burgr`}
            loading={run.isPending}
            variant='outline'
            onClick={() => run.mutate()}
          />
          <span className='text-12 text-gray-10'>
            {t`Asks Burgr what it would choose for a built-in sample. No model is called and no customer data is sent.`}
          </span>
        </div>

        {sample && sample.status !== 'ok' && (
          <div className='mt-3'>
            <Alert
              text={sample.message ?? t`Burgr did not answer.`}
              variant='red'
            />
          </div>
        )}

        {sample?.status === 'ok' && (
          <div className='mt-3 space-y-3'>
            <p className='text-12 text-gray-10'>
              {t`Sample sent: "${sampleText}"`}
            </p>
            <p className='text-13 text-gray-12'>
              {t`Kind of task: ${useCase} · goal: ${goalText} · own models: ${ownMode}`}
            </p>
            {(sample.why ?? []).length > 0 && (
              <ul className='list-disc pl-5 text-12 text-gray-10'>
                {(sample.why ?? []).map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            )}
            <table className='w-full text-left text-13'>
              <thead className='text-12 text-gray-10'>
                <tr>
                  <th className='pb-2 font-medium'>{t`Order`}</th>
                  <th className='pb-2 font-medium'>{t`Model`}</th>
                  <th className='pb-2 font-medium'>{t`Quality`}</th>
                  <th className='pb-2 font-medium'>{t`Cost per call`}</th>
                  <th className='pb-2 font-medium'>{t`Retires`}</th>
                </tr>
              </thead>
              <tbody>
                {(sample.ranking ?? []).map((row, index) => (
                  <tr
                    className='border-t border-gray-3'
                    key={`${row.model}-${index}`}
                  >
                    <td className='py-2'>
                      <Badge
                        color={row.role === 'chosen' ? 'green' : 'gray'}
                        label={
                          row.role === 'chosen'
                            ? t`Burgr's pick`
                            : t`Fallback ${index}`
                        }
                      />
                    </td>
                    <td className='py-2 text-gray-12'>
                      {row.label ?? row.name}
                      {row.own_model && (
                        <span className='ml-2'>
                          <Badge color='violet' label={t`our own model`} />
                        </span>
                      )}
                    </td>
                    <td className='py-2'>{row.score ?? '-'}</td>
                    <td className='py-2'>{costLabel(row.estimated_cost)}</td>
                    <td className='py-2 text-12 text-gray-10'>
                      {row.retires
                        ? `${row.retires}${row.days_left != null ? ` (${row.days_left} days)` : ''}`
                        : '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {(sample.not_callable ?? []).length > 0 && (
              <p className='text-12 text-gray-10'>
                {t`Burgr also ranked models we cannot call here: ${unreachable}.`}
              </p>
            )}
            {fromBurgr ? (
              <div className='flex flex-wrap items-center gap-3'>
                <Button
                  label={t`Use Burgr's pick as this point's default`}
                  loading={save.isPending}
                  onClick={() => save.mutate(fromBurgr.body)}
                />
                {fromBurgr.skippedOwn > 0 && (
                  <span className='text-12 text-gray-10'>
                    {t`Our own models are not saved as a default. This customer's "Our own models" policy decides when Burgr may use them.`}
                  </span>
                )}
              </div>
            ) : (
              <Alert
                text={t`None of the ranked models can be saved as a default (our own models follow the customer's policy instead).`}
              />
            )}
            <p className='text-12 text-gray-10'>
              {t`This is a guide. Burgr chooses again for the real content of each request.`}
            </p>
          </div>
        )}
      </div>
    </Card>
  )
}

InferencePointPanel.displayName = 'InferencePointPanel'
export default InferencePointPanel
