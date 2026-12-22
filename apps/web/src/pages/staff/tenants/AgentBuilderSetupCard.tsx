import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import {
  installAgentBuilderStarters,
  type StarterInstallResult,
} from '@/api/v6/staff'
import Button from '@/components/base/button/Button'
import Card from '@/components/base/Card'
import showToast from '@/components/base/toast/showToast'

type Props = { tenantId: string }

/**
 * Agent Builder setup for the selected customer: install the starter agents. The model they use is the inference point "agent-builder" in
 * the table above. Safe to repeat. Agents made for one customer are built and published in Agent Builder, not from here.
 */
const AgentBuilderSetupCard = ({ tenantId }: Props) => {
  const { t } = useLingui()
  const [installed, setInstalled] = useState<null | StarterInstallResult>(null)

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
    onSuccess: setInstalled,
  })

  return (
    <Card title={t`Agent Builder setup`}>
      <p className='mb-4 text-12 text-gray-10'>
        {t`For this customer. The model these agents use is the inference point "agent-builder" in the table above. Safe to repeat.`}
      </p>

      <div className='space-y-2'>
        <div className='text-13 font-medium text-gray-12'>{t`Starter agents`}</div>
        <p className='text-12 text-gray-10'>
          {t`Installs Document Preparation (published). Agents already up to date are skipped.`}
        </p>
        <Button
          label={t`Install starter agents`}
          loading={install.isPending}
          onClick={() => install.mutate()}
        />
        {installed && (
          <ul
            aria-label={t`Install result`}
            className='space-y-1 text-12 text-gray-11'
          >
            {installed.installed.map(({ issues, slug, state, version }) => (
              <li key={slug}>
                {t`Installed ${slug} v${version} (${state})`}
                {issues?.map((issue) => (
                  <div className='pl-4 text-orange-11' key={issue}>
                    {t`Issue: ${issue}`}
                  </div>
                ))}
              </li>
            ))}
            {installed.skipped.map(({ slug, version }) => (
              <li key={slug}>{t`Skipped ${slug} v${version} (up to date)`}</li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  )
}

AgentBuilderSetupCard.displayName = 'AgentBuilderSetupCard'
export default AgentBuilderSetupCard
