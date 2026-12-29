import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import {
  type GatewayModels,
  type GatewayOverview,
  getGatewayOverview,
  listGatewayModels,
  setGatewayModelOrder,
  updateGatewaySettings,
} from '@/api/v6/staff'
import Alert from '@/components/base/Alert'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import SortableContainer from '@/components/base/sortable/SortableContainer'
import SortableItem from '@/components/base/sortable/SortableItem'
import showToast from '@/components/base/toast/showToast'
import cn from '@/utils/cn'
import AdvancedSettings from './AdvancedSettings'
import { type FieldEdits } from './helpers'
import { card, h2, muted } from './styles'
import TabLoading from './TabLoading'

type Choice = { id: string; label: string }

/** Hosts of the cloud providers. A model with any other address runs on a box of our own. */
const CLOUD_HOSTS =
  /\.(openai\.azure\.com|cognitiveservices\.azure\.com|services\.ai\.azure\.com|openai\.com|anthropic\.com|googleapis\.com|amazonaws\.com)$/

const isOwnBox = (apiBase?: null | string): boolean => {
  if (!apiBase) return false
  try {
    return !CLOUD_HOSTS.test(new URL(apiBase).hostname)
  } catch {
    return true
  }
}

/** The settings with a control of their own on this page; every other one is listed under More settings. */
const OWN_CONTROL = new Set([
  'burgr_content_mode',
  'burgr_pin_enabled',
  'burgr_private_models',
  'llm_answer_check_mode',
])

/** A row of buttons where one is on (the design's segmented control). */
const Segmented = ({
  label,
  options,
  value,
  onPick,
}: {
  label: string
  options: Choice[]
  value: string
  onPick: (id: string) => void
}) => (
  <div
    aria-label={label}
    className='inline-flex overflow-hidden rounded-lg border border-gray-5 bg-surface'
    role='group'
  >
    {options.map((o) => (
      <button
        aria-pressed={o.id === value}
        key={o.id}
        type='button'
        className={cn(
          'h-[34px] border-r border-gray-4 px-3.5 text-13 font-medium last:border-r-0',
          o.id === value
            ? 'bg-primary-9 text-white'
            : 'text-gray-12 hover:bg-gray-2',
        )}
        onClick={() => onPick(o.id)}
      >
        {o.label}
      </button>
    ))}
  </div>
)

const OVERVIEW_KEY = ['staff', 'ai-gateway', 'overview']
const MODELS_KEY = ['staff', 'ai-gateway', 'models']

const fieldValue = (data: GatewayOverview, name: string) =>
  String(data.fields.find((f) => f.name === name)?.value ?? '')

/**
 * Staff console → AI gateway → Routing: the routing goal, the router settings (saved together with Save settings) and
 * the fallback order (each Up or Down is saved at once). Customers follow these unless a customer policy overrides them.
 */
const RoutingTab = () => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const [goal, setGoal] = useState<string>()
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [screen, setScreen] = useState<boolean>()
  const [more, setMore] = useState<FieldEdits>({})
  const discard = () => {
    setGoal(undefined)
    setEdits({})
    setScreen(undefined)
    setMore({})
  }

  const overview = useQuery({
    queryFn: getGatewayOverview,
    queryKey: OVERVIEW_KEY,
    retry: false,
  })
  const models = useQuery({
    queryFn: listGatewayModels,
    queryKey: MODELS_KEY,
    retry: false,
  })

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
      queryClient.setQueryData(OVERVIEW_KEY, next)
      discard()
      showToast({
        message: t`Saved. The change is live now.`,
        variant: 'success',
      })
    },
  })
  const reorder = useMutation({
    mutationFn: setGatewayModelOrder,
    onError: (e: AxiosError, _ids, ctx) => {
      if (ctx?.before) queryClient.setQueryData(MODELS_KEY, ctx.before)
      showToast({
        message: getV6ApiErrorMessage(
          e.response?.data,
          t`Could not change the order`,
        ),
        variant: 'error',
      })
    },
    // Show the new order at once; it is put back if the save fails.
    onMutate: async (ids: string[]) => {
      await queryClient.cancelQueries({ queryKey: MODELS_KEY })
      const before = queryClient.getQueryData<GatewayModels>(MODELS_KEY)
      if (before) {
        const byId = new Map(before.models.map((m) => [m.id, m]))
        queryClient.setQueryData<GatewayModels>(MODELS_KEY, {
          ...before,
          models: ids.flatMap((id) => byId.get(id) ?? []),
        })
      }
      return { before }
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: MODELS_KEY }),
  })

  const data = overview.data
  if (overview.isLoading) return <TabLoading rows={5} />
  if (overview.error || !data) {
    return (
      <Alert
        text={t`The AI service did not answer. Check that the gateway admin key is set on both the API and the AI service.`}
        variant='red'
      />
    )
  }

  const goals: { desc: string; id: string; name: string }[] = [
    {
      desc: t`Good answers at a fair price and speed. The safe default.`,
      id: 'balanced',
      name: t`Balanced`,
    },
    {
      desc: t`Use the cheapest model that can do the job. Best for bulk document work.`,
      id: 'cost',
      name: t`Lowest cost`,
    },
    {
      desc: t`Pick the quickest model. Best for chat and live typing.`,
      id: 'speed',
      name: t`Fastest`,
    },
    {
      desc: t`Use the strongest model. Best for hard reasoning and review.`,
      id: 'quality',
      name: t`Best quality`,
    },
  ]
  const onOff: Choice[] = [
    { id: 'on', label: t`On` },
    { id: 'off', label: t`Off` },
  ]
  const rows: {
    help: string
    label: string
    name: string
    options: Choice[]
  }[] = [
    {
      help: t`off: cloud models only. allow: the router may pick our own models. only: stay on our own models.`,
      label: t`Our own models`,
      name: 'burgr_private_models',
      options: [
        { id: 'off', label: t`Off` },
        { id: 'allow', label: t`Allow` },
        { id: 'only', label: t`Only` },
      ],
    },
    {
      help: t`Only calls that ask for checks (invoice extraction today). Shadow records failures; enforce retries, then moves to the next model.`,
      label: t`Smart retry (answer checks)`,
      name: 'llm_answer_check_mode',
      options: [
        { id: 'off', label: t`Off` },
        { id: 'shadow', label: t`Shadow` },
        { id: 'enforce', label: t`Enforce` },
      ],
    },
    {
      help: t`full: all messages. system only: the system prompt only. none: never read content (the configured models are used).`,
      label: t`What the router may read`,
      name: 'burgr_content_mode',
      options: [
        { id: 'none', label: t`None` },
        { id: 'system_only', label: t`System prompt only` },
        { id: 'full', label: t`Full messages` },
      ],
    },
  ]

  const currentGoal = goal ?? data.routing.goal
  const currentScreen = screen ?? data.routing.prompt_check
  const pinNow =
    edits.burgr_pin_enabled ??
    (fieldValue(data, 'burgr_pin_enabled') === 'true' ? 'on' : 'off')
  const valueOf = (name: string) => edits[name] ?? fieldValue(data, name)

  const moreFields = data.fields.filter((f) => !OWN_CONTROL.has(f.name))
  const settings: Record<string, boolean | number | string> = {}
  for (const f of moreFields) {
    if (f.name in more && more[f.name] !== f.value)
      settings[f.name] = more[f.name]
  }
  for (const r of rows) {
    if (
      edits[r.name] !== undefined &&
      edits[r.name] !== fieldValue(data, r.name)
    )
      settings[r.name] = edits[r.name]
  }
  if (
    edits.burgr_pin_enabled !== undefined &&
    (edits.burgr_pin_enabled === 'on') !==
      (fieldValue(data, 'burgr_pin_enabled') === 'true')
  ) {
    settings.burgr_pin_enabled = edits.burgr_pin_enabled === 'on'
  }
  const routing: { goal?: string; prompt_check?: boolean } = {}
  if (goal !== undefined && goal !== data.routing.goal) routing.goal = goal
  if (screen !== undefined && screen !== data.routing.prompt_check)
    routing.prompt_check = screen
  const dirty =
    Object.keys(settings).length > 0 || Object.keys(routing).length > 0
  const dirtyText = dirty ? t`Unsaved changes` : t`No unsaved changes`

  const list = models.data?.models ?? []
  const cloud = t`Cloud`
  const own = t`Own box`

  return (
    <section className='space-y-4'>
      <h2 className={h2}>{t`Routing`}</h2>

      <div className={card}>
        <div className='border-b border-gray-3 px-5 py-4'>
          <h3 className={h2}>{t`Routing goal`}</h3>
          <p
            className={muted}
          >{t`The router picks the best model for each request by this goal.`}</p>
        </div>
        <div className='grid gap-3 p-5 md:grid-cols-2 xl:grid-cols-4'>
          {goals.map((g) => (
            <button
              aria-pressed={currentGoal === g.id}
              key={g.id}
              type='button'
              className={cn(
                'flex flex-col rounded-xl border p-4 text-left',
                currentGoal === g.id
                  ? 'border-primary-9 bg-primary-1 ring-1 ring-primary-9'
                  : 'border-gray-4 bg-surface hover:border-primary-6',
              )}
              onClick={() => setGoal(g.id)}
            >
              <div className='flex items-center justify-between'>
                <span className='text-15 font-semibold text-gray-13'>
                  {g.name}
                </span>
                {currentGoal === g.id && (
                  <Badge color='purple' label={t`Selected`} />
                )}
              </div>
              <div className={cn(muted, 'mt-1')}>{g.desc}</div>
            </button>
          ))}
        </div>
      </div>

      <div className={card}>
        <div className='flex flex-wrap items-center justify-between gap-3 border-b border-gray-3 px-5 py-4'>
          <div>
            <h3 className={h2}>{t`Router settings`}</h3>
            <p
              className={muted}
            >{t`Customers follow these unless a customer policy overrides them.`}</p>
          </div>
          <div className='flex items-center gap-2'>
            <span className={muted}>{dirtyText}</span>
            <Button
              disabled={!dirty}
              label={t`Discard`}
              variant='outline'
              onClick={discard}
            />
            <Button
              disabled={!dirty}
              label={t`Save settings`}
              loading={save.isPending}
              onClick={() =>
                save.mutate({
                  ...(Object.keys(settings).length > 0 ? { settings } : {}),
                  ...(Object.keys(routing).length > 0 ? { routing } : {}),
                })
              }
            />
          </div>
        </div>
        <div className='divide-y divide-gray-3 px-5'>
          {rows.map((r) => (
            <div
              className='flex flex-wrap items-center justify-between gap-3 py-4'
              key={r.name}
            >
              <div className='min-w-0 flex-1'>
                <div className='text-14 font-semibold text-gray-13'>
                  {r.label}
                </div>
                <div className={muted}>{r.help}</div>
              </div>
              <Segmented
                label={r.label}
                options={r.options}
                value={valueOf(r.name)}
                onPick={(id) => setEdits((p) => ({ ...p, [r.name]: id }))}
              />
            </div>
          ))}
          <div className='flex flex-wrap items-center justify-between gap-3 py-4'>
            <div className='min-w-0 flex-1'>
              <div className='text-14 font-semibold text-gray-13'>{t`Governance screen`}</div>
              <div
                className={muted}
              >{t`Each prompt is screened (personal data, security and other checks) and findings are recorded; it never blocks. Pinned choices are not given while this is on.`}</div>
            </div>
            <Segmented
              label={t`Governance screen`}
              options={onOff}
              value={currentScreen ? 'on' : 'off'}
              onPick={(id) => setScreen(id === 'on')}
            />
          </div>
          <div className='flex flex-wrap items-center justify-between gap-3 py-4'>
            <div className='min-w-0 flex-1'>
              <div className='text-14 font-semibold text-gray-13'>{t`Reuse pinned choices`}</div>
              <div
                className={muted}
              >{t`Skip the routing lookup for tasks that already have a pinned model.`}</div>
            </div>
            <Segmented
              label={t`Reuse pinned choices`}
              options={onOff}
              value={pinNow}
              onPick={(id) =>
                setEdits((p) => ({ ...p, burgr_pin_enabled: id }))
              }
            />
          </div>
        </div>
      </div>

      <AdvancedSettings
        edits={more}
        fields={moreFields}
        overridden={data.fields.some((f) => f.overridden)}
        onEdit={(name, value) => setMore((p) => ({ ...p, [name]: value }))}
        onReset={(next) => {
          queryClient.setQueryData(OVERVIEW_KEY, next)
          discard()
        }}
      />

      <div className={card}>
        <div className='border-b border-gray-3 px-5 py-4'>
          <h3 className={h2}>{t`Fallback order`}</h3>
          <p
            className={muted}
          >{t`Tried from the top when a call fails. Drag a row by its handle to change the order.`}</p>
        </div>
        <div className='px-5'>
          <SortableContainer
            constrainToParent={false}
            items={list.map((m) => m.id)}
            onItemsChange={(ids) => reorder.mutate(ids)}
          >
            <ol className='divide-y divide-gray-3'>
              {list.map((m, i) => (
                <li key={m.id}>
                  <SortableItem
                    className='gap-3 py-2.5'
                    handlerPosition='before'
                    id={m.id}
                  >
                    <span className='inline-flex h-7 min-w-9 items-center justify-center rounded-full bg-gray-3 text-13 font-semibold text-gray-12'>
                      {i + 1}
                    </span>
                    <span className='flex-1 text-15 font-semibold text-gray-13'>
                      {m.label}
                    </span>
                    <span className={muted}>
                      {isOwnBox(m.api_base) ? own : cloud}
                    </span>
                  </SortableItem>
                </li>
              ))}
            </ol>
          </SortableContainer>
        </div>
      </div>
    </section>
  )
}

RoutingTab.displayName = 'RoutingTab'
export default RoutingTab
