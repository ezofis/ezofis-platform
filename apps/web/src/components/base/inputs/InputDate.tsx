import type React from 'react'
import { DateInput as Base } from '@mantine/dates'
import { forwardRef } from 'react'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'
import { toIsoDate } from '@/utils/parseDate'
import type { InputProps } from './shared/types'
import ClearButton from './ClearButton'
import InputLabel from './InputLabel'
import { classNames, inputWrapperOrder } from './shared/constants'

// The picker only understands YYYY-MM-DD; anything else it shows as
// "Invalid Date" (dayjs's text for a date it can't read) and its calendar
// stops working. So convert what we can read ("15/10/2026") and treat the
// rest ("Net 30", "CUSTOM", "Invalid Date") as empty, so a date can be picked.
const normalizeDateInputValue = (
  value: string | null | undefined,
): string | null => toIsoDate(value)

interface Props extends Omit<
  InputProps,
  | 'leftSection'
  | 'leftSectionPointerEvents'
  | 'rightSection'
  | 'rightSectionPointerEvents'
> {
  value: string | null
  loading?: boolean
  maxDate?: string
  minDate?: string
  popoverProps?: Record<string, any>
  /** Extra control drawn inside the field, before the calendar icon. */
  trailingAction?: React.ReactNode
  valueFormat?: string
  onChange: (value: string | null) => void
  onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => void
}

const InputDate = forwardRef<HTMLInputElement, Props>(
  (
    {
      clearable,
      description,
      label,
      loading,
      optional,
      placeholder = 'dd-mmm-yyyy',
      popoverProps,
      required,
      tooltip,
      tooltipWidth,
      trailingAction,
      value,
      valueFormat = 'DD-MMM-YYYY',
      onChange,
      ...rest
    },
    ref,
  ) => {
    const _label = label ? (
      <InputLabel
        label={label}
        optional={optional}
        required={required}
        tooltip={tooltip}
        tooltipWidth={tooltipWidth}
      />
    ) : undefined

    const normalizedValue = normalizeDateInputValue(value)
    const _clearable = !loading && clearable && normalizedValue
    const _baseRightSection = loading ? (
      <Icon className='animate-spin text-gray-10' name='fa:spinner' />
    ) : _clearable ? (
      <ClearButton onClick={() => onChange(null)} />
    ) : (
      <Icon className='text-gray-9' name='lucide:calendar' />
    )
    const _rightSection = trailingAction ? (
      <span className='flex items-center gap-1.5'>
        {trailingAction}
        {_baseRightSection}
      </span>
    ) : (
      _baseRightSection
    )

    const _previousIcon = <Icon name='lucide:chevron-left' />
    const _nextIcon = <Icon name='lucide:chevron-right' />

    const handleChange = (nextValue: string | Date | null) => {
      if (nextValue == null || nextValue === '') {
        onChange(null)
        return
      }

      if (nextValue instanceof Date) {
        if (Number.isNaN(nextValue.getTime())) {
          onChange(null)
          return
        }
        const year = nextValue.getFullYear()
        const month = String(nextValue.getMonth() + 1).padStart(2, '0')
        const day = String(nextValue.getDate()).padStart(2, '0')
        onChange(`${year}-${month}-${day}`)
        return
      }

      onChange(String(nextValue))
    }

    return (
      <Base
        {...rest}
        description={rest.error ? undefined : description}
        firstDayOfWeek={0}
        inputWrapperOrder={inputWrapperOrder}
        label={_label}
        nextIcon={_nextIcon}
        placeholder={placeholder}
        previousIcon={_previousIcon}
        ref={ref}
        rightSection={_rightSection}
        rightSectionWidth={trailingAction ? 60 : undefined}
        type='default'
        value={normalizedValue}
        valueFormat={valueFormat}
        allowDeselect
        pointer
        classNames={{
          calendarHeaderControl:
            'text-gray-11 transition-colors hover:bg-gray-4 hover:text-gray-12 data-[disabled]:opacity-50',
          calendarHeaderLevel:
            'text-13 font-semibold text-gray-11 transition-colors hover:bg-gray-4 hover:text-gray-12',
          day: 'text-13 text-gray-11 transition-colors hover:bg-gray-4 hover:text-gray-12 data-[outside]:text-gray-8 data-[outside]:opacity-100 data-[outside]:hover:text-gray-12 data-[selected]:!bg-primary-9 data-[selected]:!font-medium data-[selected]:!text-white data-[today]:bg-primary-4 data-[today]:font-medium data-[today]:text-primary-11',
          description: classNames.description,
          error: classNames.error,
          input: cn(classNames.input, 'cursor-pointer focus:cursor-pointer'),
          label: classNames.label,
          monthsListControl:
            'text-gray-11 transition-colors hover:bg-gray-4 hover:text-gray-12 data-[disabled]:opacity-50 data-[selected]:!bg-primary-9 data-[selected]:!font-medium data-[selected]:!text-white',
          weekday: 'p-2 text-13 text-gray-10',
          wrapper: classNames.wrapper,
          yearsListControl:
            'text-gray-11 transition-colors hover:bg-gray-4 hover:text-gray-12 data-[disabled]:opacity-50 data-[selected]:!bg-primary-9 data-[selected]:!font-medium data-[selected]:!text-white',
        }}
        popoverProps={{
          withinPortal: true,
          zIndex: 10050,
          ...popoverProps,
          classNames: {
            dropdown: 'border border-gray-3 bg-surface-raised p-3 shadow-md',
            ...popoverProps?.classNames,
          },
        }}
        rightSectionPointerEvents={
          _clearable || trailingAction ? 'auto' : 'none'
        }
        styles={{
          input: { cursor: 'pointer' },
          wrapper: {
            ['--input-cursor' as string]: 'pointer',
            cursor: 'pointer',
          },
        }}
        onChange={handleChange as any}
      />
    )
  },
)

InputDate.displayName = 'InputDate'
export default InputDate
