import type { KeyboardEvent } from 'react'
import { useLingui } from '@lingui/react/macro'
import type { DataTableColumnType } from '@/api/v6/dataTables'
import InputDate from '@/components/base/inputs/InputDate'
import InputNumber from '@/components/base/inputs/InputNumber'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import InputTime from '@/components/base/inputs/InputTime'
import cn from '@/utils/cn'

/** Above the popup that holds a table cell's rows, so its calendar is not hidden behind it. */
const PICKER_Z_INDEX = 40000

/** An app input with no box of its own: the table cell is the box. */
const PLAIN =
  'w-full [&_input]:!h-11 [&_input]:!border-0 [&_input]:!bg-transparent [&_input]:!px-4 [&_input]:!shadow-none [&_input]:!ring-0 [&_textarea]:!border-0 [&_textarea]:!bg-transparent [&_textarea]:!px-4 [&_textarea]:!shadow-none [&_textarea]:!ring-0'

const TEXT_TYPES: Partial<Record<DataTableColumnType, string>> = {
  EMAIL: 'email',
  PHONE: 'tel',
  URL: 'url',
}

interface Props {
  label: string
  type: DataTableColumnType
  value: string
  autoFocus?: boolean
  className?: string
  dataCell?: string
  disabled?: boolean
  onChange: (value: string) => void
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void
}

/** One cell of a table, typed with the app's control for the column's type. */
export default function TableCellInput({
  autoFocus,
  className,
  dataCell,
  disabled,
  label,
  type,
  value,
  onChange,
  onKeyDown,
}: Props) {
  const { t } = useLingui()
  const shared = {
    'aria-label': label,
    'data-autofocus': autoFocus || undefined,
    'data-cell': dataCell,
    disabled,
    onKeyDown,
  }

  if (type === 'NUMBER' || type === 'CURRENCY')
    return (
      // Takes digits only, so a word can't be typed where an amount belongs.
      <InputNumber
        {...shared}
        className={cn(PLAIN, '[&_input]:tabular-nums', className)}
        value={value}
        onChange={(next) => onChange(String(next))}
      />
    )

  if (type === 'DATE' || type === 'DATETIME') {
    // DATETIME is kept as YYYY-MM-DDTHH:mm.
    const [date = '', time = ''] = value.split('T')
    return (
      <div className={cn('flex w-full items-center', className)}>
        <InputDate
          {...shared}
          className={cn(PLAIN, 'min-w-40 flex-1')}
          popoverProps={{ zIndex: PICKER_Z_INDEX }}
          value={date || null}
          clearable
          onChange={(next) =>
            onChange(
              !next
                ? ''
                : type === 'DATE'
                  ? next
                  : `${next}T${time || '00:00'}`,
            )
          }
        />
        {type === 'DATETIME' ? (
          <InputTime
            aria-label={t`${label} time`}
            className={cn(PLAIN, 'w-28 shrink-0')}
            disabled={disabled || !date}
            popoverProps={{ zIndex: PICKER_Z_INDEX }}
            value={time}
            onChange={(next) => onChange(`${date}T${next || '00:00'}`)}
          />
        ) : null}
      </div>
    )
  }

  if (type === 'LONG_TEXT')
    // Keeps its line breaks: Shift + Enter adds one.
    return (
      <InputTextarea
        {...shared}
        className={cn(PLAIN, className)}
        resize='none'
        rows={1}
        value={value}
        onChange={onChange}
      />
    )

  return (
    <InputText
      {...shared}
      className={cn(PLAIN, className)}
      type={TEXT_TYPES[type] ?? 'text'}
      value={value}
      onChange={onChange}
    />
  )
}
