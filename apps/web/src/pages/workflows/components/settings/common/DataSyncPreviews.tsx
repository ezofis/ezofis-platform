import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import InputSelect from '@/components/base/inputs/InputSelect'
import { PreviewCard } from '../../agent/SamplePreviews'
import PlainWords from '../../panel-shell/PlainWords'

/**
 * Parts of the design's Data sync step that have no backend yet: which record
 * an external app updates, and what happens when saving fails. Shown only
 * while the sample preview switch is on; nothing here is saved.
 */

/** "Record to update" and "What should it do?" for QuickBooks / SAP. */
export function ExternalRecordPreview({ destName }: { destName: string }) {
  const { t } = useLingui()
  const records = [
    { id: 'invoice', name: t`Supplier invoice` },
    { id: 'po', name: t`Purchase order` },
    { id: 'vendor', name: t`Vendor` },
  ]
  const modes = [
    { id: 'create', name: t`Create new` },
    { id: 'update', name: t`Update existing` },
    { id: 'upsert', name: t`Create or update` },
  ]
  const [record, setRecord] = useState(records[0])
  const [mode, setMode] = useState(modes[2])
  const recordName = record.name.toLowerCase()
  const hint =
    mode.id === 'create'
      ? t`Each request adds a new ${recordName} in ${destName}.`
      : mode.id === 'update'
        ? t`Each request updates the matching ${recordName}. Nothing is added.`
        : t`Updates the matching ${recordName}, or adds one if there's no match.`

  return (
    <PreviewCard
      description={t`Which record the request changes in ${destName}.`}
      icon='lucide:file-input'
      title={t`Record to update in ${destName}`}
    >
      <div className='flex flex-col gap-3'>
        <InputSelect
          aria-label={t`Record to update`}
          options={records}
          value={record}
          onChange={(o) => o && setRecord(o as typeof record)}
        />
        <div className='flex flex-col gap-1.5'>
          <span className='text-13 font-medium text-gray-12'>
            {t`What should it do?`}
          </span>
          <InputSegmentedControl
            className='[&_button]:whitespace-nowrap'
            options={modes}
            value={mode}
            onChange={(o) => setMode(o as typeof mode)}
          />
        </div>
        <PlainWords>{hint}</PlainWords>
      </div>
    </PreviewCard>
  )
}

/** "If it can't save": retry choices. */
export function SaveFailurePreview() {
  const { t } = useLingui()
  const options = [
    { id: 'retry', name: t`Try 3 times, 5 min apart` },
    { id: 'once', name: t`Once` },
    { id: 'none', name: t`Don't retry` },
  ]
  const [choice, setChoice] = useState(options[0])
  const summary =
    choice.id === 'retry'
      ? t`If saving fails, it tries again 3 times, 5 minutes apart, then flags the request.`
      : choice.id === 'once'
        ? t`If saving fails, it tries once more, then flags the request.`
        : t`If saving fails, the request is flagged right away.`

  return (
    <PreviewCard
      description={t`The request still moves on. Failed saves show on the request.`}
      icon='lucide:rotate-cw'
      title={t`If it can't save`}
    >
      <div className='flex flex-col gap-3'>
        <InputSegmentedControl
          className='[&_button]:whitespace-nowrap'
          options={options}
          value={choice}
          onChange={(o) => setChoice(o as typeof choice)}
        />
        <PlainWords>{summary}</PlainWords>
      </div>
    </PreviewCard>
  )
}
