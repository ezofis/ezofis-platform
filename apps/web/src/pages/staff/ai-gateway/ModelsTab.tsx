import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { Option } from '@/types/option'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import {
  editGatewayModel,
  encryptGatewayKeys,
  type GatewayModel,
  type GatewayTestResult,
  listGatewayModels,
  setGatewayProviderKey,
  testGatewayModel,
} from '@/api/v6/staff'
import Alert from '@/components/base/Alert'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import Modal from '@/components/base/Modal'
import showToast from '@/components/base/toast/showToast'
import NewModelForm from './NewModelForm'
import { tableWrap, td, th } from './styles'
import TabLoading from './TabLoading'

const ALL = 'all'
const opt = (id: string, name: string): Option => ({ id, name, value: id })
const KEY = ['staff', 'ai-gateway', 'models']

/**
 * Staff console → AI gateway → Models (Master models): every cloud model the gateway can call, with its capabilities, an
 * on/off switch, the key state (never the key itself), and a one-call connection test. A provider's key is shared by all
 * of its models and is stored encrypted by the AI service.
 */
const ModelsTab = () => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const [provider, setProvider] = useState(ALL)
  const [capability, setCapability] = useState(ALL)
  const [status, setStatus] = useState(ALL)
  const [adding, setAdding] = useState(false)
  const [keyFor, setKeyFor] = useState<null | string>(null)
  const [keyValue, setKeyValue] = useState('')
  const [results, setResults] = useState<Record<string, GatewayTestResult>>({})

  const { data, error, isLoading } = useQuery({
    queryFn: listGatewayModels,
    queryKey: KEY,
    retry: false,
  })
  const refresh = () => queryClient.invalidateQueries({ queryKey: KEY })
  const fail = (fallback: string) => (e: AxiosError) =>
    showToast({
      message: getV6ApiErrorMessage(e.response?.data, fallback),
      variant: 'error',
    })

  const toggle = useMutation({
    mutationFn: (v: { enabled: boolean; id: string }) =>
      editGatewayModel(v.id, { enabled: v.enabled }),
    onError: fail(t`Could not change the model.`),
    onSuccess: refresh,
  })
  const test = useMutation({
    mutationFn: testGatewayModel,
    onError: fail(t`The test could not run.`),
    onSuccess: (r, id) => setResults((prev) => ({ ...prev, [id]: r })),
  })
  const saveKey = useMutation({
    mutationFn: (v: { key: string; provider: string }) =>
      setGatewayProviderKey(v.provider, v.key),
    onError: fail(t`The key could not be saved.`),
    onSuccess: ({ models, provider: p }) => {
      setKeyFor(null)
      setKeyValue('')
      setResults({})
      void refresh()
      showToast({
        message: t`Key saved for ${p}. ${models} models use it. It is not shown again.`,
        variant: 'success',
      })
    },
  })
  const encrypt = useMutation({
    mutationFn: encryptGatewayKeys,
    onError: fail(t`The keys could not be encrypted.`),
    onSuccess: ({ encrypted }) => {
      void refresh()
      showToast({
        message: t`${encrypted} keys are now stored encrypted.`,
        variant: 'success',
      })
    },
  })

  if (isLoading) return <TabLoading />
  if (error || !data) {
    return (
      <Alert
        text={t`The AI service did not answer. Check that the gateway admin key is set on both the API and the AI service.`}
        variant='red'
      />
    )
  }

  const providers = [
    opt(ALL, t`Providers (All)`),
    ...data.providers.map((p) => opt(p.provider, p.provider)),
  ]
  const capabilities = [
    opt(ALL, t`Capabilities (All)`),
    opt('vision', t`Vision`),
    opt('tools', t`Tools`),
    opt('json', t`JSON`),
    opt('text', t`Text`),
  ]
  const statuses = [
    opt(ALL, t`Template status (All)`),
    opt('on', t`Enabled`),
    opt('off', t`Disabled`),
  ]
  const capLabel: Record<string, string> = {
    json: t`JSON`,
    text: t`Text`,
    tools: t`Tools`,
    vision: t`Vision`,
  }

  const plainKeys = data.keys.plain
  const rows = data.models.filter(
    (m) =>
      (provider === ALL || m.provider === provider) &&
      (capability === ALL || m.capabilities.includes(capability)) &&
      (status === ALL || (status === 'on' ? m.enabled : !m.enabled)),
  )

  const shown = rows.length
  const templateLabel = (name: string) => t`Master template for ${name}`

  const statusBadge = (m: GatewayModel) =>
    !m.enabled ? (
      <Badge color='gray' label={t`Disabled`} />
    ) : m.has_api_key ? (
      <Badge color='green' label={t`Ready`} />
    ) : (
      <Badge color='gold' label={t`Needs key`} />
    )

  const testCell = (m: GatewayModel) => {
    const r = results[m.id]
    if (r?.ok)
      return <span className='text-13 text-green-11'>{t`Success ✓`}</span>
    if (!m.has_api_key) {
      return (
        <Button
          label={t`Add key`}
          size='sm'
          variant='outline'
          onClick={() => {
            setKeyFor(m.provider)
            setKeyValue('')
          }}
        />
      )
    }
    return (
      <div className='space-y-1'>
        <Button
          label={t`Test connection`}
          loading={test.isPending && test.variables === m.id}
          size='sm'
          variant='outline'
          onClick={() => test.mutate(m.id)}
        />
        {r && !r.ok && <div className='text-12 text-red-11'>{r.message}</div>}
      </div>
    )
  }

  return (
    <div className='space-y-4'>
      <div className='flex items-start justify-between gap-3'>
        <div>
          <h3 className='text-16 font-semibold text-gray-13'>{t`Master models`}</h3>
          <p className='text-13 text-gray-10'>
            {t`Every cloud model the gateway can call. Add a model or a provider key here.`}
          </p>
        </div>
        <Button label={t`Add New Model`} onClick={() => setAdding(true)} />
      </div>

      {data.keys.can_encrypt && plainKeys > 0 && (
        <div className='flex items-center gap-3'>
          <div className='min-w-0 flex-1'>
            <Alert
              text={t`${plainKeys} provider keys are still stored as plain text.`}
              variant='orange'
            />
          </div>
          <Button
            label={t`Encrypt now`}
            loading={encrypt.isPending}
            size='sm'
            onClick={() => encrypt.mutate()}
          />
        </div>
      )}

      <Modal opened={adding} width={520} onClose={() => setAdding(false)}>
        <NewModelForm
          canStoreKey={data.keys.can_encrypt}
          models={data.models}
          onCancel={() => setAdding(false)}
          onCreated={() => {
            setAdding(false)
            void refresh()
            showToast({ message: t`Model added.`, variant: 'success' })
          }}
        />
      </Modal>

      {keyFor && (
        <div className='space-y-3 rounded-lg border border-gray-4 bg-surface p-4'>
          <div>
            <h4 className='mb-1 text-14 leading-5 font-semibold text-gray-13'>{t`Add provider key`}</h4>
            <p className='text-13 text-gray-10'>
              {t`Shared by every ${keyFor} model. It is stored encrypted and not shown again.`}
            </p>
          </div>
          <InputText
            autoComplete='off'
            label={t`API key`}
            placeholder={t`Paste the key`}
            type='password'
            value={keyValue}
            onChange={setKeyValue}
          />
          <div className='flex gap-2'>
            <Button
              disabled={keyValue.trim() === '' || !data.keys.can_encrypt}
              label={t`Save key`}
              loading={saveKey.isPending}
              onClick={() =>
                saveKey.mutate({ key: keyValue.trim(), provider: keyFor })
              }
            />
            <Button
              label={t`Cancel`}
              variant='outline'
              onClick={() => setKeyFor(null)}
            />
          </div>
        </div>
      )}

      <div className='flex flex-wrap items-center gap-3'>
        <div className='w-52'>
          <InputSelect
            options={providers}
            value={providers.find((o) => o.id === provider) ?? providers[0]}
            onChange={(o) => setProvider(o ? String(o.id) : ALL)}
          />
        </div>
        <div className='w-52'>
          <InputSelect
            options={capabilities}
            value={
              capabilities.find((o) => o.id === capability) ?? capabilities[0]
            }
            onChange={(o) => setCapability(o ? String(o.id) : ALL)}
          />
        </div>
        <div className='w-52'>
          <InputSelect
            options={statuses}
            value={statuses.find((o) => o.id === status) ?? statuses[0]}
            onChange={(o) => setStatus(o ? String(o.id) : ALL)}
          />
        </div>
        <span className='text-13 text-gray-10'>
          {t`Showing ${shown} models`}
        </span>
      </div>

      <div className={tableWrap}>
        <table className='w-full text-left text-13'>
          <thead>
            <tr>
              <th className={th}>{t`Model name`}</th>
              <th className={th}>{t`Capabilities`}</th>
              <th className={th}>{t`Master template`}</th>
              <th className={th}>{t`API key`}</th>
              <th className={th}>{t`Test connection`}</th>
              <th className={th}>{t`Status`}</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td className={`${td} text-center text-gray-10`} colSpan={6}>
                  {t`No models match these filters.`}
                </td>
              </tr>
            )}
            {rows.map((m) => (
              <tr className='border-t border-gray-3 align-top' key={m.id}>
                <td className={td}>
                  <div className='font-medium text-gray-13'>{m.label}</div>
                  <div className='text-11 text-gray-10'>{m.provider}</div>
                </td>
                <td className={`${td} text-gray-11`}>
                  {m.capabilities.map((c) => capLabel[c] ?? c).join(', ')}
                </td>
                <td className={td}>
                  <InputSwitch
                    aria-label={templateLabel(m.label)}
                    checked={m.enabled}
                    disabled={toggle.isPending}
                    onChange={(on) => toggle.mutate({ enabled: on, id: m.id })}
                  />
                </td>
                <td className={`${td} font-mono text-12 text-gray-11`}>
                  {m.has_api_key
                    ? m.api_key_last4
                      ? `••••${m.api_key_last4}`
                      : '••••'
                    : '-'}
                </td>
                <td className={td}>{testCell(m)}</td>
                <td className={td}>{statusBadge(m)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

ModelsTab.displayName = 'ModelsTab'
export default ModelsTab
