import { useLingui } from '@lingui/react/macro'
import { useEffect, useState } from 'react'
import type { Option } from '@/types/option'
import { listReportBuilderReports } from '@/api/v6/reportBuilder'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputSelect from '@/components/base/inputs/InputSelect'
import Input from '@/components/base/inputs/InputText'
import type { ListReportButton } from '../../utils/listReportButtons'
import { generateId } from '../../utils/generateId'

type Props = {
  buttons: ListReportButton[]
  onChange: (buttons: ListReportButton[]) => void
}

/** Workflow Settings → Report buttons shown on this workflow's request list. */
export default function ListReportButtonsSettingsSection({
  buttons,
  onChange,
}: Props) {
  const { t } = useLingui()
  const [reports, setReports] = useState<Option[]>([])

  useEffect(() => {
    let cancelled = false
    listReportBuilderReports().then(({ data }) => {
      if (!cancelled)
        setReports(data.map((r) => ({ id: String(r.id), name: r.name })))
    })
    return () => {
      cancelled = true
    }
  }, [])

  const update = (id: string, patch: Partial<ListReportButton>) =>
    onChange(buttons.map((b) => (b.id === id ? { ...b, ...patch } : b)))

  return (
    <div className='space-y-3'>
      <p className='text-12 leading-5 text-gray-10'>
        {t`Add buttons to this workflow's Requests page that open a saved report. Buttons with the same menu name are grouped into one menu.`}
      </p>

      {buttons.map((button) => (
        <div
          className='space-y-2 rounded-xl border border-gray-3 bg-surface p-3 shadow-xs'
          key={button.id}
        >
          <div className='flex items-end gap-2'>
            <div className='min-w-0 flex-1'>
              <Input
                label={t`Button name`}
                value={button.label}
                onChange={(value) => update(button.id, { label: value })}
              />
            </div>
            <IconButton
              ariaLabel={t`Remove button`}
              color='red'
              icon='lucide:trash-2'
              size='xs'
              variant='ghost'
              onClick={() =>
                onChange(buttons.filter((b) => b.id !== button.id))
              }
            />
          </div>
          <InputSelect
            label={t`Report`}
            options={reports}
            placeholder={t`Select a saved report`}
            value={reports.find((r) => r.id === button.reportId) || null}
            searchable
            onChange={(opt: Option | null) =>
              update(button.id, { reportId: String(opt?.id ?? '') })
            }
          />
          <Input
            label={t`Menu name (optional)`}
            placeholder={t`e.g. Productivity Report`}
            value={button.group || ''}
            onChange={(value) => update(button.id, { group: value })}
          />
        </div>
      ))}

      <button
        className='flex items-center gap-1 text-13 font-medium text-gray-11 transition-colors hover:text-primary-9 active:text-primary-10'
        type='button'
        onClick={() =>
          onChange([
            ...buttons,
            { id: generateId(), label: t`Report`, reportId: '' },
          ])
        }
      >
        <Icon className='size-4' name='lucide:plus' />
        {t`Add report button`}
      </button>
    </div>
  )
}
