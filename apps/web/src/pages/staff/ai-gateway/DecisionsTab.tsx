import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { getGatewayDecisions } from '@/api/v6/staff'
import Alert from '@/components/base/Alert'
import Badge, { type BadgeColor } from '@/components/base/Badge'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import { type DecisionResult, decisionResult, formatMs } from './helpers'

const resultColor: Record<DecisionResult, BadgeColor> = {
  'failed': 'red',
  'fell back': 'orange',
  'ok': 'green',
  'retried': 'yellow',
}

const DecisionsTab = () => {
  const { t } = useLingui()
  const [tenant, setTenant] = useState('')
  const [onlyProblems, setOnlyProblems] = useState(false)
  const { data, error, isLoading } = useQuery({
    queryKey: ['staff', 'ai-gateway', 'decisions', tenant.trim(), onlyProblems],
    refetchInterval: 15_000,
    retry: false,
    queryFn: () =>
      getGatewayDecisions({
        limit: 200,
        tenant: tenant.trim() || undefined,
        onlyProblems,
      }),
  })

  const shown = data?.decisions.length ?? 0
  const kept = data?.kept ?? 0
  const capacity = data?.capacity ?? 0

  return (
    <div className='space-y-4'>
      <div className='flex flex-wrap items-end gap-4'>
        <div className='w-72'>
          <InputText
            label={t`Customer (tenant id)`}
            placeholder={t`All customers`}
            value={tenant}
            onChange={setTenant}
          />
        </div>
        <InputSwitch
          checked={onlyProblems}
          label={t`Only problems (failed, fell back or retried)`}
          onChange={setOnlyProblems}
        />
      </div>
      {error && (
        <Alert text={t`The AI service did not answer.`} variant='red' />
      )}
      {!isLoading && !error && (
        <>
          <p className='text-12 text-gray-10'>
            {t`Showing ${shown} of the last ${kept} calls (up to ${capacity} are kept since the AI service started). No prompts or answers are stored.`}
          </p>
          <div className='overflow-auto rounded-lg border border-gray-3 bg-surface'>
            <table className='w-full text-left text-13'>
              <thead className='bg-gray-2 text-12 text-gray-10'>
                <tr>
                  <th className='px-3 py-2 font-medium'>{t`Time`}</th>
                  <th className='px-3 py-2 font-medium'>{t`Customer`}</th>
                  <th className='px-3 py-2 font-medium'>{t`Task`}</th>
                  <th className='px-3 py-2 font-medium'>{t`Result`}</th>
                  <th className='px-3 py-2 font-medium'>{t`Model used`}</th>
                  <th className='px-3 py-2 font-medium'>{t`Tried`}</th>
                  <th className='px-3 py-2 font-medium'>{t`Burgr`}</th>
                  <th className='px-3 py-2 font-medium'>{t`Took`}</th>
                </tr>
              </thead>
              <tbody>
                {(data?.decisions ?? []).map((d, index) => {
                  const result = decisionResult(d)
                  return (
                    <tr
                      className='border-t border-gray-3 align-top'
                      key={`${d.ts}-${index}`}
                    >
                      <td className='px-3 py-2 whitespace-nowrap text-gray-10'>
                        {new Date(d.ts * 1000).toLocaleTimeString()}
                      </td>
                      <td className='px-3 py-2'>{d.tenant_id ?? '-'}</td>
                      <td className='px-3 py-2'>{d.intent ?? '-'}</td>
                      <td className='px-3 py-2'>
                        <Badge color={resultColor[result]} label={result} />
                        {d.error_types && d.error_types.length > 0 && (
                          <div className='mt-1 text-12 text-gray-10'>
                            {[...new Set(d.error_types)].join(', ')}
                          </div>
                        )}
                      </td>
                      <td className='px-3 py-2'>{d.model_used ?? '-'}</td>
                      <td className='px-3 py-2 text-12'>
                        {d.models_tried.join(' → ')}
                        {d.attempts > d.models_tried.length &&
                          ` (${d.attempts} tries)`}
                      </td>
                      <td
                        className='px-3 py-2 text-12'
                        title={(d.burgr_why ?? []).join('\n')}
                      >
                        {d.burgr_status ?? '-'}
                        {d.burgr_pinned ? ' · pinned' : ''}
                        {d.private_mode && d.private_mode !== 'off'
                          ? ` · own: ${d.private_mode}`
                          : ''}
                      </td>
                      <td className='px-3 py-2 whitespace-nowrap'>
                        {formatMs(d.total_ms)}
                      </td>
                    </tr>
                  )
                })}
                {(data?.decisions.length ?? 0) === 0 && (
                  <tr>
                    <td
                      className='px-3 py-6 text-center text-gray-10'
                      colSpan={8}
                    >
                      {t`No calls to show yet.`}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}

DecisionsTab.displayName = 'DecisionsTab'
export default DecisionsTab
