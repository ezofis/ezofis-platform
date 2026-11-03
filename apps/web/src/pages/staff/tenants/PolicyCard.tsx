import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { Option } from '@/types/option'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import {
  type PolicyField,
  setGatewayTenantPolicy,
  type TenantDetail,
} from '@/api/v6/staff'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import Card from '@/components/base/Card'
import InputSelect from '@/components/base/inputs/InputSelect'
import showToast from '@/components/base/toast/showToast'
import {
  buildPolicyPatch,
  describeGlobal,
  GLOBAL,
  type PolicyEdits,
  policyEditValue,
} from './helpers'

const opt = (id: string, name: string): Option => ({ id, name, value: id })

const optionsFor = (field: PolicyField, globalLabel: string): Option[] => [
  opt(GLOBAL, globalLabel),
  ...(field.type === 'bool'
    ? [opt('on', 'On'), opt('off', 'Off')]
    : (field.values ?? []).map((v) => opt(v, v))),
]

type Props = { detail: TenantDetail }

/** The customer's own gateway policy: smart retry, governance, what Burgr may read, our own models, pins. */
const PolicyCard = ({ detail }: Props) => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const [edits, setEdits] = useState<PolicyEdits>({})
  const tenantId = detail.tenant.id

  const save = useMutation({
    mutationFn: (patch: Record<string, boolean | null | string>) =>
      setGatewayTenantPolicy(tenantId, patch),
    onError: (e: AxiosError) =>
      showToast({
        message: getV6ApiErrorMessage(
          e.response?.data,
          t`Could not save the policy`,
        ),
        variant: 'error',
      }),
    onSuccess: (next) => {
      queryClient.setQueryData(['staff', 'tenant', tenantId], next)
      queryClient.invalidateQueries({ queryKey: ['staff', 'tenants'] })
      setEdits({})
      showToast({
        message: t`Saved. The change is live for this customer now.`,
        variant: 'success',
      })
    },
  })

  const patch = buildPolicyPatch(detail.policy, edits)
  const changed = Object.keys(patch).length > 0

  return (
    <Card title={t`Gateway policy for this customer`}>
      <p className='mb-4 text-12 text-gray-10'>
        {t`Each setting can follow the global gateway setting or be set for this customer only. A customer's own value is used for every AI call made for them.`}
      </p>
      <div className='grid gap-4 md:grid-cols-2'>
        {detail.policy.map((field) => {
          const globalText = describeGlobal(field)
          const value = edits[field.name] ?? policyEditValue(field)
          const options = optionsFor(field, t`Use global (${globalText})`)
          return (
            <div key={field.name}>
              <InputSelect
                description={field.help}
                label={field.label}
                options={options}
                value={options.find((o) => o.id === value) ?? options[0]}
                onChange={(option) =>
                  option &&
                  setEdits((previous) => ({
                    ...previous,
                    [field.name]: String(option.id),
                  }))
                }
              />
              {field.note && (
                <div className='mt-2'>
                  <Alert text={field.note} />
                </div>
              )}
            </div>
          )
        })}
      </div>
      <div className='mt-4 flex gap-3'>
        <Button
          disabled={!changed}
          label={t`Save policy`}
          loading={save.isPending}
          onClick={() => save.mutate(patch)}
        />
        <Button
          disabled={!changed}
          label={t`Discard`}
          variant='outline'
          onClick={() => setEdits({})}
        />
      </div>
    </Card>
  )
}

PolicyCard.displayName = 'PolicyCard'
export default PolicyCard
