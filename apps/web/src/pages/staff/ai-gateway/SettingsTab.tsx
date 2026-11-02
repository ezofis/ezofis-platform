import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { Option } from '@/types/option'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import {
  type GatewayField,
  getGatewayOverview,
  resetGatewaySettings,
  updateGatewaySettings,
} from '@/api/v6/staff'
import Alert from '@/components/base/Alert'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import Card from '@/components/base/Card'
import InputNumber from '@/components/base/inputs/InputNumber'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import showToast from '@/components/base/toast/showToast'
import {
  buildSettingsPatch,
  type FieldEdits,
  groupFields,
  hasChanges,
} from './helpers'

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

const SettingsTab = () => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const { data, isLoading } = useQuery({
    queryFn: getGatewayOverview,
    queryKey: ['staff', 'ai-gateway', 'overview'],
    retry: false,
  })
  const [edits, setEdits] = useState<FieldEdits>({})
  const [goal, setGoal] = useState<string | undefined>()
  const [promptCheck, setPromptCheck] = useState<boolean | undefined>()

  const done = (next: Awaited<ReturnType<typeof updateGatewaySettings>>) => {
    queryClient.setQueryData(['staff', 'ai-gateway', 'overview'], next)
    setEdits({})
    setGoal(undefined)
    setPromptCheck(undefined)
  }

  const save = useMutation({
    mutationFn: updateGatewaySettings,
    onError: (e: AxiosError) =>
      showToast({
        message: getV6ApiErrorMessage(
          e.response?.data,
          t`Could not save the changes`,
        ),
        variant: 'error',
      }),
    onSuccess: (next) => {
      done(next)
      showToast({
        message: t`Saved. The change is live now.`,
        variant: 'success',
      })
    },
  })
  const reset = useMutation({
    mutationFn: resetGatewaySettings,
    onError: () => showToast({ message: t`Could not reset`, variant: 'error' }),
    onSuccess: (next) => {
      done(next)
      showToast({
        message: t`Back to the environment settings.`,
        variant: 'success',
      })
    },
  })

  if (isLoading || !data) return null

  const patch = buildSettingsPatch(data.fields, edits, data.routing, {
    goal,
    prompt_check: promptCheck,
  })
  const anyOverridden = data.fields.some((f) => f.overridden)
  const screenOn = promptCheck ?? data.routing.prompt_check

  return (
    <div className='space-y-4'>
      <Alert
        text={t`Changes apply at once and are kept across restarts. Settings you have not changed follow the environment. Keys and addresses cannot be changed here.`}
      />

      <Card title={t`Routing`}>
        <div className='grid gap-4 md:grid-cols-2'>
          <InputSelect
            description={t`What Burgr optimises for when it ranks the models.`}
            label={t`Goal`}
            options={data.routing.goals.map(toOption)}
            value={toOption(goal ?? data.routing.goal)}
            onChange={(option) => option && setGoal(String(option.value))}
          />
          <InputSwitch
            checked={screenOn}
            description={t`Burgr screens each prompt. While this is on, Burgr gives no pins, so repeated tasks cannot be pinned.`}
            label={t`Screen prompts (governance)`}
            onChange={setPromptCheck}
          />
        </div>
      </Card>

      {groupFields(data.fields).map((group) => (
        <Card
          key={group.name}
          title={group.name}
          right={
            group.fields.some((f) => f.overridden) ? (
              <Badge color='blue' label={t`changed from default`} />
            ) : undefined
          }
        >
          <div className='grid gap-4 md:grid-cols-2'>
            {group.fields.map((field) => (
              <div key={field.name}>
                <FieldInput
                  field={field}
                  value={field.name in edits ? edits[field.name] : field.value}
                  onChange={(value) =>
                    setEdits((previous) => ({
                      ...previous,
                      [field.name]: value,
                    }))
                  }
                />
                {field.overridden && (
                  <span className='mt-1 inline-block'>
                    <Badge color='blue' label={t`changed`} />
                  </span>
                )}
              </div>
            ))}
          </div>
        </Card>
      ))}

      <div className='flex items-center gap-3'>
        <Button
          disabled={!hasChanges(patch)}
          label={t`Save changes`}
          loading={save.isPending}
          onClick={() => save.mutate(patch)}
        />
        <Button
          disabled={!hasChanges(patch)}
          label={t`Discard`}
          variant='outline'
          onClick={() => {
            setEdits({})
            setGoal(undefined)
            setPromptCheck(undefined)
          }}
        />
        <Button
          color='red'
          disabled={!anyOverridden}
          label={t`Reset to environment settings`}
          loading={reset.isPending}
          variant='outline'
          onClick={() => {
            if (
              globalThis.confirm(
                t`Remove every change made here and go back to the environment settings?`,
              )
            ) {
              reset.mutate()
            }
          }}
        />
      </div>
    </div>
  )
}

SettingsTab.displayName = 'SettingsTab'
export default SettingsTab
