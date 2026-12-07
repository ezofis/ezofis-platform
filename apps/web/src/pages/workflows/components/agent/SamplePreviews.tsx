import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import cn from '@/utils/cn'
import useSamplePreviewStore from '../../stores/useSamplePreviewStore'
import showNotConnected from '../ask-ai/showNotConnected'
import PanelCard from '../panel-shell/PanelCard'

/**
 * Previews of parts of the design that have no data behind them yet: run
 * history, check failure counts, MCP servers and skill sources. Everything
 * here is made-up sample data, shown only while the preview switch is on and
 * always marked as a preview. Nothing in these cards is saved.
 */

export function PreviewBadge() {
  const { t } = useLingui()
  return <Badge color='gold' label={t`Preview · sample data`} />
}

export function PreviewCard({
  children,
  description,
  icon,
  title,
}: {
  children: React.ReactNode
  description?: string
  icon: string
  title: string
}) {
  return (
    <div className='flex flex-col gap-2 rounded-xl border border-dashed border-gold-7 p-1'>
      <div className='flex justify-end px-1 pt-1'>
        <PreviewBadge />
      </div>
      <PanelCard description={description} icon={icon} title={title}>
        {children}
      </PanelCard>
    </div>
  )
}

/** The switch that turns the sample previews on or off. */
export function SamplePreviewSwitch() {
  const { t } = useLingui()
  const { on, toggle } = useSamplePreviewStore()
  return (
    <div className='flex items-center gap-3 rounded-xl border border-gray-3 bg-surface px-4 py-3'>
      <Icon
        className='size-4 shrink-0 text-gold-10'
        name='lucide:flask-conical'
      />
      <div className='flex min-w-0 flex-1 flex-col'>
        <span className='text-13 font-medium text-gray-13'>
          {t`Show sample data preview`}
        </span>
        <span className='text-12 text-gray-10'>
          {t`How run history, failed checks and MCP servers will look. The numbers are made up and nothing is saved.`}
        </span>
      </div>
      <InputSwitch
        aria-label={t`Show sample data preview`}
        checked={on}
        onChange={() => toggle()}
      />
    </div>
  )
}

const SampleSwitch = ({
  checked,
  label,
  onChange,
}: {
  checked: boolean
  label: string
  onChange: () => void
}) => <InputSwitch aria-label={label} checked={checked} onChange={onChange} />

/**
 * Guardrails tab: what a confidence threshold would have done to the last 50
 * runs. "Use" sets the real auto-proceed threshold (0 to 1).
 */
export function ConfidencePreview({
  current,
  onUse,
}: {
  /** The step's auto-proceed threshold, 0 to 1, if set. */
  current?: number
  onUse: (value: number) => void
}) {
  const { t } = useLingui()
  const isSet = typeof current === 'number'
  const [value, setValue] = useState(isSet ? Math.round(current * 100) : 85)
  const autoN = Math.max(4, Math.min(49, Math.round(42 - (value - 85) * 2.2)))
  const reviewN = 50 - autoN
  const suggested = 85
  return (
    <PreviewCard
      description={t`What this threshold would have done to the last 50 runs.`}
      icon='lucide:gauge'
      title={t`Confidence threshold · ${value}`}
    >
      {!isSet && (
        <div className='flex items-center justify-between gap-2 rounded-lg bg-orange-2 px-3 py-2 text-12 text-orange-11'>
          <span>{t`Not set, so every run goes to human review.`}</span>
          <Button
            color='orange'
            size='xs'
            variant='outline'
            onClick={() => {
              setValue(suggested)
              onUse(suggested / 100)
            }}
          >
            {t`Use ${suggested} (suggested)`}
          </Button>
        </div>
      )}
      <input
        aria-label={t`Confidence threshold`}
        className='w-full cursor-pointer accent-primary-9'
        max={99}
        min={50}
        step={1}
        type='range'
        value={value}
        onChange={(e) => setValue(Number(e.target.value))}
      />
      <div className='flex justify-between text-11 text-gray-10'>
        <span>{t`50 · more automation`}</span>
        <span>{t`99 · more human review`}</span>
      </div>
      <div className='flex h-2 overflow-hidden rounded-full bg-gray-3'>
        <span
          className='bg-green-9 transition-all duration-200'
          style={{ width: `${(autoN / 50) * 100}%` }}
        />
        <span className='flex-1 bg-orange-8' />
      </div>
      <div className='grid grid-cols-2 gap-2'>
        <div className='flex flex-col rounded-lg bg-green-2 px-3 py-2'>
          <span className='text-11 font-semibold tracking-wide text-green-11 uppercase'>
            {t`Auto-continue`}
          </span>
          <span className='text-12 text-gray-12'>
            {t`${autoN} of last 50 runs`}
          </span>
        </div>
        <div className='flex flex-col rounded-lg bg-orange-2 px-3 py-2'>
          <span className='text-11 font-semibold tracking-wide text-orange-11 uppercase'>
            {t`Human review`}
          </span>
          <span className='text-12 text-gray-12'>
            {t`${reviewN} of last 50 runs`}
          </span>
        </div>
      </div>
      {(!isSet || Math.round((current ?? 0) * 100) !== value) && (
        <Button
          className='self-start'
          color='primary'
          size='xs'
          variant='outline'
          onClick={() => onUse(value / 100)}
        >
          {t`Use ${value} as the auto-proceed threshold`}
        </Button>
      )}
    </PreviewCard>
  )
}

/** Guardrails tab: checks that failed lately, with how often. */
export function FailedChecksPreview() {
  const { t } = useLingui()
  const checks = [
    {
      fails: 3,
      id: 'labels',
      text: t`Addresses have no labels like “Bill To:”`,
    },
    { fails: 2, id: 'po', text: t`A found PO has its number` },
    {
      fails: 2,
      id: 'total',
      off: true,
      text: t`Invoice has a number or a total`,
    },
    { fails: 1, id: 'terms', text: t`Payment terms have the right days` },
    { fails: 0, id: 'lines', text: t`Each matched line is on the PO` },
    {
      fails: 0,
      id: 'dup',
      text: t`Not marked both duplicate and possible duplicate`,
    },
    {
      fails: 0,
      id: 'addr',
      off: true,
      text: t`Supplier address isn't our Bill-To`,
    },
  ]
  const [off, setOff] = useState<string[]>(
    checks.filter((c) => c.off).map((c) => c.id),
  )
  const [showAll, setShowAll] = useState(false)
  const total = checks.length
  const onCount = total - off.length
  const shown = showAll ? checks : checks.filter((c) => c.fails > 0)
  return (
    <PreviewCard
      description={t`${onCount} of ${total} on. Failures are counted over the last 50 runs.`}
      icon='lucide:shield-check'
      title={showAll ? t`All guardrails` : t`Guardrails that failed lately`}
    >
      <div className='flex flex-col divide-y divide-gray-3'>
        {shown.map((c) => {
          const isOn = !off.includes(c.id)
          const fails = c.fails
          return (
            <div className='flex items-center gap-2 py-2' key={c.id}>
              <span
                className={cn(
                  'min-w-0 flex-1 text-13',
                  isOn ? 'text-gray-13' : 'text-gray-9',
                )}
              >
                {c.text}
              </span>
              {fails > 0 && (
                <Badge color='orange' label={t`Failed ${fails}×`} />
              )}
              <SampleSwitch
                checked={isOn}
                label={c.text}
                onChange={() =>
                  setOff((o) =>
                    o.includes(c.id)
                      ? o.filter((x) => x !== c.id)
                      : [...o, c.id],
                  )
                }
              />
            </div>
          )
        })}
      </div>
      <Button
        className='self-start'
        color='primary'
        size='xs'
        variant='ghost'
        onClick={() => setShowAll((s) => !s)}
      >
        {showAll ? t`Show only failing checks` : t`Show all ${total} checks`}
      </Button>
    </PreviewCard>
  )
}

/** Tools tab: MCP servers the agent can call. */
export function McpServersPreview() {
  const { t } = useLingui()
  const [tools, setTools] = useState<Record<string, boolean>>({
    list_clauses: false,
    search_contracts: true,
    get_contract: true,
  })
  const onCount = Object.values(tools).filter(Boolean).length
  const total = Object.keys(tools).length
  return (
    <PreviewCard
      description={t`Other products' tools the agent can call, through the MCP standard.`}
      icon='lucide:plug'
      title={t`MCP servers`}
    >
      <div className='flex flex-col gap-2 rounded-lg border border-gray-3 p-3'>
        <div className='flex items-center gap-2'>
          <Icon className='size-4 text-gray-10' name='lucide:server' />
          <span className='flex-1 text-13 font-medium text-gray-13'>
            {t`Contracts store`}
          </span>
          <span className='text-12 text-gray-10'>
            {t`${onCount} of ${total} tools on`}
          </span>
        </div>
        {Object.entries(tools).map(([name, on]) => (
          <div className='flex items-center gap-2 pl-6' key={name}>
            <code className='flex-1 text-12 text-gray-12'>{name}</code>
            <SampleSwitch
              checked={on}
              label={name}
              onChange={() => setTools((x) => ({ ...x, [name]: !on }))}
            />
          </div>
        ))}
      </div>
      <Button
        className='self-start'
        color='primary'
        icon='lucide:plus'
        size='xs'
        variant='outline'
        onClick={showNotConnected}
      >
        {t`Add server`}
      </Button>
    </PreviewCard>
  )
}

/** Agent tab: where each skill comes from, and adding one. */
export function SkillSourcesPreview() {
  const { t } = useLingui()
  const skills = [
    { built: true, name: t`Read GST invoices` },
    { built: true, name: t`Match invoice lines to a PO` },
    { built: false, name: t`Our vendor rules` },
  ]
  return (
    <PreviewCard
      description={t`Know-how the agent loads only when it needs it.`}
      icon='lucide:graduation-cap'
      title={t`Skills`}
    >
      <div className='flex flex-col divide-y divide-gray-3'>
        {skills.map((s) => (
          <div className='flex items-center gap-2 py-2' key={s.name}>
            <span className='flex-1 text-13 text-gray-13'>{s.name}</span>
            <Badge
              color={s.built ? 'blue' : 'purple'}
              label={s.built ? t`Built-in` : t`Uploaded`}
            />
          </div>
        ))}
      </div>
      <Button
        className='self-start'
        color='primary'
        icon='lucide:plus'
        size='xs'
        variant='outline'
        onClick={showNotConnected}
      >
        {t`Add a skill`}
      </Button>
    </PreviewCard>
  )
}
