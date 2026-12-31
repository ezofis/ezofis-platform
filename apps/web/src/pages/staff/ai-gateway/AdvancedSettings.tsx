import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import type { Option } from '@/types/option'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import {
  type GatewayField,
  type GatewayOverview,
  resetGatewaySettings,
} from '@/api/v6/staff'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import InputNumber from '@/components/base/inputs/InputNumber'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import showToast from '@/components/base/toast/showToast'
import { type FieldEdits, groupFields } from './helpers'
import { card, h2, muted } from './styles'

const toOption = (value: string): Option => ({ id: value, name: value, value })

const FieldInput = ({
  field,
  value,
  onChange,
}: {
  field: GatewayField
  value: boolean | number | string
  onChange: (value: boolean | number | string) => void
}) => {
  if (field.type === 'bool') {
    return (
      <InputSwitch
        checked={Boolean(value)}
        description={field.help}
        label={field.label}
        onChange={(checked) => onChange(checked)}
      />
    )
  }
  if (field.type === 'enum') {
    return (
      <InputSelect
        description={field.help}
        label={field.label}
        options={(field.values ?? []).map(toOption)}
        value={toOption(String(value))}
        onChange={(option) => option && onChange(String(option.value))}
      />
    )
  }
  if (field.type === 'int' || field.type === 'float') {
    return (
      <InputNumber
        allowDecimal={field.type === 'float'}
        description={field.help}
        label={field.label}
        value={value as number}
        onChange={(next) => next !== '' && onChange(Number(next))}
      />
    )
  }
  return (
    <InputText
      description={field.help}
      label={field.label}
      value={String(value ?? '')}
      onChange={onChange}
    />
  )
}

type Props = {
  edits: FieldEdits
  /** Every setting that has no control of its own higher up the page. */
  fields: GatewayField[]
  /** Some setting differs from the environment, so there is something to reset. */
  overridden: boolean
  onEdit: (name: string, value: boolean | number | string) => void
  onReset: (next: GatewayOverview) => void
}

/** The remaining gateway settings, grouped, and the way back to the environment settings. */
const AdvancedSettings = ({
  edits,
  fields,
  overridden,
  onEdit,
  onReset,
}: Props) => {
  const { t } = useLingui()
  const [confirming, setConfirming] = useState(false)
  const reset = useMutation({
    mutationFn: resetGatewaySettings,
    onError: (e: AxiosError) =>
      showToast({
        message: getV6ApiErrorMessage(e.response?.data, t`Could not reset`),
        variant: 'error',
      }),
    onSettled: () => setConfirming(false),
    onSuccess: (next) => {
      onReset(next)
      showToast({
        message: t`Back to the environment settings.`,
        variant: 'success',
      })
    },
  })

  return (
    <div className={card}>
      <div className='flex flex-wrap items-center justify-between gap-3 border-b border-gray-3 px-5 py-4'>
        <div>
          <h3 className={h2}>{t`More settings`}</h3>
          <p
            className={muted}
          >{t`Saved with Save settings above. Settings you have not changed follow the environment.`}</p>
        </div>
        <Button
          color='red'
          disabled={!overridden}
          label={t`Reset to environment settings`}
          variant='outline'
          onClick={() => setConfirming(true)}
        />
      </div>
      {groupFields(fields).map((group) => (
        <div
          className='border-b border-gray-3 px-5 py-4 last:border-b-0'
          key={group.name}
        >
          <h4 className='mb-3 text-14 font-semibold text-gray-13'>
            {group.name}
          </h4>
          <div className='grid gap-4 md:grid-cols-2'>
            {group.fields.map((field) => (
              <div key={field.name}>
                <FieldInput
                  field={field}
                  value={field.name in edits ? edits[field.name] : field.value}
                  onChange={(value) => onEdit(field.name, value)}
                />
                {field.overridden && (
                  <span className='mt-1 inline-block'>
                    <Badge color='blue' label={t`changed`} />
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      ))}
      <ConfirmDialog
        cancelLabel={t`Cancel`}
        confirmLabel={t`Reset`}
        description={t`Every change made on this page, including the routing goal and governance screen, goes back to the environment settings. This applies at once.`}
        isConfirming={reset.isPending}
        opened={confirming}
        title={t`Reset to environment settings?`}
        variant='danger'
        onCancel={() => setConfirming(false)}
        onConfirm={() => reset.mutate()}
      />
    </div>
  )
}

AdvancedSettings.displayName = 'AdvancedSettings'
export default AdvancedSettings
