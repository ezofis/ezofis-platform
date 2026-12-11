import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import {
  type DataTableSource,
  type DataTableSourcePreview,
  type DataTableSourceType,
  previewSource,
} from '@/api/v6/dataTables'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import SourcePicker, {
  sourceMissing,
  useDataTableProviders,
} from './SourcePicker'
import { emptySource, PROVIDER_ICONS, SOURCE_META } from './tableHelpers'

type Props = {
  /** What the person asked for, to choose the records they named. */
  hint: string
  /** The connection the table has now. */
  source: DataTableSource | null
  /** The source they named; null to choose one. */
  type: DataTableSourceType | null
  onCancel: () => void
  onUse: (source: DataTableSource, preview: DataTableSourcePreview) => void
}

/** Beside the chat: connects the new table to QuickBooks, OneDrive and the like, so its rows come from there. */
export default function TableChatConnect(props: Props) {
  const { hint, source, type } = props
  const providersQuery = useDataTableProviders()
  // Which records the source has is needed first.
  if (type && !source && providersQuery.isLoading)
    return (
      <div
        className='flex min-h-[28rem] flex-1 items-center justify-center bg-gray-1 lg:min-h-0'
        aria-busy
      >
        <Icon
          className='size-6 animate-spin text-primary-11'
          name='lucide:loader-circle'
        />
      </div>
    )
  // Starts with the records the person mentioned ("my QuickBooks vendors").
  const entities =
    providersQuery.data?.find((provider) => provider.code === type)?.entities ??
    []
  const said = hint.toLowerCase()
  const entity =
    entities.find(({ label }) =>
      said.includes(label.toLowerCase().replace(/s$/, '')),
    ) ?? entities[0]
  return (
    <ConnectPanel
      {...props}
      source={
        source ?? {
          ...emptySource(),
          entity: entity?.id ?? null,
          syncIntervalMinutes: type ? 1440 : 0,
          type: type ?? 'MANUAL',
        }
      }
    />
  )
}

function ConnectPanel({
  source: initial,
  type,
  onCancel,
  onUse,
}: Props & { source: DataTableSource }) {
  const { i18n, t } = useLingui()
  const [source, setSource] = useState(initial)
  const [isReading, setIsReading] = useState(false)
  const [error, setError] = useState('')
  const [showErrors, setShowErrors] = useState(false)

  const use = async () => {
    const missing = source.type === 'MANUAL' ? null : sourceMissing(source)
    if (missing || source.type === 'MANUAL') {
      setShowErrors(true)
      setError(missing ? i18n._(missing) : t`Choose a data source.`)
      return
    }
    setError('')
    setIsReading(true)
    try {
      const preview = await previewSource(source)
      if (!preview.fields.length)
        throw new Error(t`No records were found there.`)
      onUse(source, preview)
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : t`Could not read the source fields.`,
      )
    } finally {
      setIsReading(false)
    }
  }

  const meta = source.type === 'MANUAL' ? null : SOURCE_META[source.type]
  const label = meta ? i18n._(meta.label) : ''

  return (
    <section
      aria-label={t`Connect a data source`}
      className='agent-chat-in flex min-h-[28rem] min-w-0 flex-1 flex-col bg-gray-1 lg:min-h-0'
    >
      <div className='min-h-0 flex-1 overflow-y-auto px-6 py-6'>
        <div className='mx-auto flex max-w-3xl flex-col gap-6'>
          <div className='flex items-center gap-4'>
            <span className='flex size-12 shrink-0 items-center justify-center rounded-xl border border-gray-4 bg-surface shadow-xs'>
              <Icon
                className='size-6 text-primary-11'
                name={
                  meta
                    ? PROVIDER_ICONS[source.type] || meta.icon
                    : 'lucide:plug'
                }
              />
            </span>
            <div className='min-w-0'>
              <h2 className='text-18/6 font-semibold text-gray-12'>
                {label ? t`Connect ${label}` : t`Connect a data source`}
              </h2>
              <p className='mt-1 text-13 text-gray-11'>
                {t`The table's rows come from here and stay up to date.`}
              </p>
            </div>
          </div>

          <div className='rounded-xl border border-gray-4 bg-surface p-5 shadow-sm'>
            <SourcePicker
              allowManual={false}
              hideTypes={Boolean(type)}
              showErrors={showErrors}
              source={source}
              showSchedule
              onChange={(next) => {
                setError('')
                setSource(next)
              }}
            />
          </div>
          {error ? (
            <p className='text-13 text-red-11' role='alert'>
              {error}
            </p>
          ) : null}
        </div>
      </div>
      <div className='flex shrink-0 items-center justify-end gap-3 border-t border-gray-4 bg-surface px-6 py-3'>
        <Button
          color='gray'
          disabled={isReading}
          label={t`Cancel`}
          size='lg'
          variant='outline'
          onClick={onCancel}
        />
        <Button
          disabled={isReading}
          label={isReading ? t`Reading the data…` : t`Use this data`}
          loading={isReading}
          size='lg'
          onClick={() => void use()}
        />
      </div>
    </section>
  )
}
