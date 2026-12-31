import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import {
  getGatewayTenant,
  installAgentBuilderStarters,
  listTenantAgents,
  type StarterInstallResult,
} from '@/api/v6/staff'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import Skeleton from '@/components/base/Skeleton'
import showToast from '@/components/base/toast/showToast'
import cn from '@/utils/cn'
import { formatMs } from '../ai-gateway/helpers'
import { card, h2, muted, td, th } from '../ai-gateway/styles'

/** Agents of one tenant: who runs on which model, plus the Agent Builder starter-agents setup. */
const TenantAgents = ({ tenantId }: { tenantId: string }) => {
  const { t } = useLingui()
  const qc = useQueryClient()
  const agents = useQuery({
    queryKey: ['staff', 'tenant-agents', tenantId],
    retry: false,
    queryFn: () => listTenantAgents(tenantId),
  })
  const detail = useQuery({
    queryKey: ['staff', 'tenant', tenantId],
    retry: false,
    queryFn: () => getGatewayTenant(tenantId),
  })
  const point = detail.data?.inference_points.find(
    (p) => p.slug === 'agent-builder',
  )
  const [result, setResult] = useState<null | StarterInstallResult>(null)
  const install = useMutation({
    mutationFn: () => installAgentBuilderStarters(tenantId),
    onError: (e: AxiosError) =>
      showToast({
        message: getV6ApiErrorMessage(
          e.response?.data,
          t`Could not install the starter agents`,
        ),
        variant: 'error',
      }),
    onSuccess: (r) => {
      setResult(r)
      void qc.invalidateQueries({
        queryKey: ['staff', 'tenant-agents', tenantId],
      })
    },
  })

  return (
    <div className='space-y-4'>
      <section className={cn(card, 'overflow-hidden')}>
        <div className='px-5 py-4'>
          <h3 className={h2}>{t`Agents`}</h3>
          <p className={muted}>
            {t`Agents run on the model of their inference point. Change it under Inference points.`}
          </p>
        </div>
        <div className='overflow-x-auto'>
          <table className='w-full'>
            <thead>
              <tr>
                {[
                  t`Agent`,
                  t`Status`,
                  t`Inference point`,
                  t`Model`,
                  t`Fallbacks`,
                  t`Last run`,
                ].map((h) => (
                  <th className={th} key={h}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(agents.data?.agents ?? []).map((a) => (
                <tr key={a.slug}>
                  <td className={`${td} font-semibold text-gray-13`}>
                    {a.name}
                  </td>
                  <td className={td}>
                    <Badge
                      color={a.status === 'published' ? 'green' : 'gray'}
                      label={
                        a.status === 'published'
                          ? t`Published`
                          : a.status === 'archived'
                            ? t`Archived`
                            : t`Draft`
                      }
                    />
                  </td>
                  <td className={`${td} font-mono text-13`}>agent-builder</td>
                  <td className={td}>{point?.model.label ?? '-'}</td>
                  <td className={`${td} text-gray-10`}>
                    {point && point.fallbacks.length > 0
                      ? point.fallbacks.map((f) => f.label).join(' → ')
                      : t`No fallback set`}
                  </td>
                  <td className={`${td} text-gray-10`}>
                    {point?.recent && a.status === 'published'
                      ? formatMs(point.recent.total_ms)
                      : '—'}
                  </td>
                </tr>
              ))}
              {agents.isLoading &&
                Array.from({ length: 6 }, (_, i) => (
                  <tr key={`sk-${i}`}>
                    <td className={td} colSpan={6}>
                      <Skeleton className='h-9' />
                    </td>
                  </tr>
                ))}
              {!agents.isLoading &&
                (agents.data?.agents ?? []).length === 0 && (
                  <tr>
                    <td className={`${td} text-gray-10`} colSpan={6}>
                      {agents.error
                        ? t`The agents could not be read. Check that the AI service is running.`
                        : t`No agents yet. Install the starter agents below, or build one in Agent Builder.`}
                    </td>
                  </tr>
                )}
            </tbody>
          </table>
        </div>
      </section>

      <section className={cn(card, 'overflow-hidden')}>
        <div className='border-b border-gray-3 px-5 py-4'>
          <h3 className={h2}>{t`Agent Builder setup`}</h3>
        </div>
        <div className='flex flex-wrap items-center justify-between gap-4 px-5 py-4'>
          <div className='min-w-0 flex-1 basis-80'>
            <div className='text-14 font-semibold text-gray-13'>{t`Starter agents`}</div>
            <div className={muted}>
              {t`Installs Document Preparation (published). Agents already up to date are skipped. Safe to repeat.`}
            </div>
            {result && (
              <ul
                aria-label={t`Install result`}
                className='mt-2 space-y-1 text-12 text-gray-11'
              >
                {result.installed.map(({ issues, slug, state, version }) => (
                  <li key={slug}>
                    {t`Installed ${slug} v${version} (${state})`}
                    {issues?.length ? `: ${issues.join('; ')}` : ''}
                  </li>
                ))}
                {result.skipped.map(({ slug }) => (
                  <li key={slug}>{t`${slug} is already up to date`}</li>
                ))}
              </ul>
            )}
          </div>
          <Button
            label={t`Install starter agents`}
            loading={install.isPending}
            onClick={() => install.mutate()}
          />
        </div>
      </section>
    </div>
  )
}

TenantAgents.displayName = 'TenantAgents'
export default TenantAgents
