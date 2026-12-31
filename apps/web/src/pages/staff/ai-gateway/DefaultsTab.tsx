import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { Option } from '@/types/option'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import {
  getSystemDefaults,
  listGatewayModels,
  setSystemDefault,
  type SystemDefaultBody,
  type SystemDefaultPoint,
} from '@/api/v6/staff'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputSelect from '@/components/base/inputs/InputSelect'
import Modal from '@/components/base/Modal'
import showToast from '@/components/base/toast/showToast'
import cn from '@/utils/cn'
import NewModelForm from './NewModelForm'
import { card, h2, muted, tableWrap, td, th } from './styles'
import TabLoading from './TabLoading'

const KEY = ['staff', 'ai-gateway', 'system-defaults']
const NONE = 'none'
const ADD = '__add__'

type Draft = { f1: string; f2: string; m: string }

const savedOf = (p: SystemDefaultPoint): Draft => ({
  f1: p.fallback_model_id ?? NONE,
  f2: p.fallback2_model_id ?? NONE,
  m: p.model_id ?? NONE,
})

/**
 * Staff console → AI gateway → System defaults: the model, fallback 1 and fallback 2 each inference point uses when neither
 * the customer nor the inference point sets one. Nothing here is required: an empty row keeps using the settings default.
 * Amber cells are suggestions only (empty, switched off, or without a key).
 */
const DefaultsTab = () => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [adding, setAdding] = useState(false)

  const { data, error, isLoading } = useQuery({
    queryFn: getSystemDefaults,
    queryKey: KEY,
    retry: false,
  })

  const catalog = useQuery({
    enabled: adding,
    queryFn: listGatewayModels,
    queryKey: ['staff', 'ai-gateway', 'models-for-add'],
    retry: false,
  })

  const save = useMutation({
    mutationFn: async (
      changes: { body: SystemDefaultBody; slug: string }[],
    ) => {
      for (const c of changes) await setSystemDefault(c.slug, c.body)
    },
    onError: (e: AxiosError) =>
      showToast({
        message: getV6ApiErrorMessage(
          e.response?.data,
          t`The defaults could not be saved.`,
        ),
        variant: 'error',
      }),
    onSuccess: () => {
      setDrafts({})
      void queryClient.invalidateQueries({ queryKey: KEY })
      showToast({ message: t`System defaults saved.`, variant: 'success' })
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

  const byId = new Map(data.models.map((m) => [m.id, m]))
  const options: Option[] = [
    { id: NONE, name: t`None`, value: NONE },
    ...data.models.map((m) => ({
      id: m.id,
      name: !m.enabled
        ? `${m.label} (${t`off`})`
        : !m.has_api_key
          ? `${m.label} (${t`no key`})`
          : m.label,
      value: m.id,
    })),
    { id: ADD, name: t`+ Add new model`, value: ADD },
  ]

  const current = (p: SystemDefaultPoint): Draft => drafts[p.slug] ?? savedOf(p)
  const changed = data.points.filter((p) => {
    const a = current(p)
    const b = savedOf(p)
    return a.m !== b.m || a.f1 !== b.f1 || a.f2 !== b.f2
  })
  const dupes = (d: Draft) => {
    const named = [d.m, d.f1, d.f2].filter((x) => x !== NONE)
    return new Set(named).size !== named.length
  }
  const hasDupes = changed.some((p) => dupes(current(p)))

  // A cell is a suggestion when it is empty, or points at a model that is off or has no key.
  const weak = (id: string) => {
    if (id === NONE) return true
    const m = byId.get(id)
    return !m || !m.enabled || !m.has_api_key
  }

  const setField = (p: SystemDefaultPoint, field: keyof Draft, id: string) =>
    setDrafts((prev) => ({
      ...prev,
      [p.slug]: { ...(prev[p.slug] ?? savedOf(p)), [field]: id },
    }))

  const cell = (p: SystemDefaultPoint, field: keyof Draft, label: string) => {
    const d = current(p)
    const usesName = p.settings_default
    const rowOptions =
      field === 'm'
        ? options.map((o) =>
            o.id === NONE ? { ...o, name: usesLabel(usesName) } : o,
          )
        : options
    return (
      <td className={td}>
        <div
          className={cn(
            weak(d[field]) &&
              '[&_button]:!border-orange-4 [&_button]:!bg-orange-3',
          )}
        >
          <InputSelect
            aria-label={label}
            options={rowOptions}
            value={rowOptions.find((o) => o.id === d[field]) ?? rowOptions[0]}
            onChange={(o) =>
              o && o.id === ADD
                ? setAdding(true)
                : setField(p, field, o ? String(o.id) : NONE)
            }
          />
        </div>
      </td>
    )
  }

  const usesLabel = (name: string) => t`Not set (uses ${name})`
  const ariaFor = (kind: string, name: string) => `${kind} · ${name}`

  const note = (p: SystemDefaultPoint) => {
    const d = current(p)
    if (d.m === NONE) return t`Model is not set`
    if (d.f1 === NONE) return t`Fallback 1 is not set`
    return null
  }

  return (
    <section className={card}>
      <div className='flex flex-wrap items-start justify-between gap-3 px-5 py-4'>
        <div>
          <h2 className={h2}>{t`System defaults`}</h2>
          <p className={muted}>
            {t`Used when neither the inference point nor the customer sets a model. Order of use: model, fallback 1, fallback 2.`}
          </p>
        </div>
        <div className='flex items-center gap-2'>
          <Button
            disabled={changed.length === 0}
            label={t`Discard`}
            variant='outline'
            onClick={() => setDrafts({})}
          />
          <Button
            disabled={changed.length === 0 || hasDupes}
            label={t`Save defaults`}
            loading={save.isPending}
            onClick={() =>
              save.mutate(
                changed.map((p) => {
                  const d = current(p)
                  const id = (x: string) => (x === NONE ? null : x)
                  return {
                    body: {
                      fallback2_model_id: d.m === NONE ? null : id(d.f2),
                      fallback_model_id: d.m === NONE ? null : id(d.f1),
                      model_id: id(d.m),
                    },
                    slug: p.slug,
                  }
                }),
              )
            }
          />
        </div>
      </div>

      <div className='flex items-center gap-3 border-t border-orange-4 bg-orange-3 px-5 py-3 text-14 text-gray-13'>
        <Icon className='size-4 shrink-0 text-orange-11' name='lucide:info' />
        <span>
          {t`Orange cells are suggestions: a model or fallback is empty or looks wrong. None of them is required. Choose`}{' '}
          <strong>{t`+ Add new model`}</strong> {t`in any list to add a model.`}
        </span>
      </div>
      {hasDupes && (
        <div className='px-5 py-3'>
          <Alert
            text={t`Use a different model for the model and each fallback.`}
            variant='red'
          />
        </div>
      )}

      <div className={cn(tableWrap, 'rounded-none border-0')}>
        <table className='w-full text-left text-13'>
          <thead>
            <tr>
              <th className={th}>{t`Inference point`}</th>
              <th className={th}>{t`Model`}</th>
              <th className={th}>{t`Fallback 1`}</th>
              <th className={th}>{t`Fallback 2`}</th>
            </tr>
          </thead>
          <tbody>
            {data.points.map((p) => (
              <tr className='border-t border-gray-3 align-top' key={p.slug}>
                <td className={td}>
                  <div className='font-semibold text-gray-13'>
                    {p.name ?? p.slug}
                  </div>
                  <div className='font-mono text-11 text-gray-10'>{p.slug}</div>
                  {note(p) && (
                    <div className='mt-0.5 text-12 text-orange-11'>
                      {note(p)}
                    </div>
                  )}
                </td>
                {cell(p, 'm', ariaFor(t`Model`, p.name ?? p.slug))}
                {cell(p, 'f1', ariaFor(t`Fallback 1`, p.name ?? p.slug))}
                {cell(p, 'f2', ariaFor(t`Fallback 2`, p.name ?? p.slug))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Modal opened={adding} width={520} onClose={() => setAdding(false)}>
        <NewModelForm
          canStoreKey={catalog.data?.keys.can_encrypt ?? false}
          models={catalog.data?.models ?? []}
          onCancel={() => setAdding(false)}
          onCreated={() => {
            setAdding(false)
            void queryClient.invalidateQueries({
              queryKey: ['staff', 'ai-gateway'],
            })
            showToast({ message: t`Model added.`, variant: 'success' })
          }}
        />
      </Modal>
    </section>
  )
}

DefaultsTab.displayName = 'DefaultsTab'
export default DefaultsTab
