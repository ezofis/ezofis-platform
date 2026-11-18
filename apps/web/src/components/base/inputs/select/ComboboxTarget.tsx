import {
  Combobox as Base,
  Input,
  InputBase,
  Tooltip as MantineTooltip,
} from '@mantine/core'
import { forwardRef, type ReactNode, useMemo } from 'react'
import type { Option } from '@/types/option'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'
import type { InputProps, SelectVariant } from '../shared/types'
import ClearButton from '../ClearButton'
import InputLabel from '../InputLabel'
import { classNames, inputWrapperOrder } from '../shared/constants'

interface Props extends InputProps {
  value: Option[]
  iconOnly?: boolean
  leftSection?: ReactNode
  loading?: boolean
  maxDisplayCount?: number
  rightSectionIcon?: string
  /** Extra control drawn inside the field, before the chevron. */
  trailingAction?: ReactNode
  variant?: SelectVariant
  onChange: (value: Option[]) => void
  onClick: () => void
}

const ComboboxTarget = forwardRef<HTMLButtonElement, Props>(
  (
    {
      clearable,
      description,
      iconOnly,
      label,
      loading,
      maxDisplayCount,
      optional,
      placeholder,
      readOnly,
      required,
      rightSectionIcon,
      tooltip,
      tooltipWidth,
      trailingAction,
      value,
      variant = 'single',
      onChange,
      onClick,
      ...rest
    },
    ref,
  ) => {
    const locked = Boolean(rest.disabled || readOnly)
    const list = value ?? []
    const firstValue = list[0] || null

    const selectedIconKey = (
      firstValue as (Option & { iconKey?: string }) | null
    )?.iconKey
    const selectedRightIconKey = (
      firstValue as (Option & { rightIconKey?: string }) | null
    )?.rightIconKey

    const trailingTypeIcon = selectedRightIconKey?.includes(':')
      ? selectedRightIconKey
      : undefined

    const _classNames = {
      description: classNames.description,
      error: classNames.error,
      input: cn(
        classNames.input,
        'select-none',
        variant === 'multiple' &&
          'flex !h-auto min-h-9 overflow-visible whitespace-normal',
        variant === 'multiple' &&
          (list.length > 0 ? 'items-start py-1' : 'items-center'),
        locked
          ? 'cursor-not-allowed bg-gray-3 text-gray-10 [&_*]:cursor-not-allowed'
          : 'cursor-pointer focus:cursor-pointer focus-visible:cursor-pointer [&_*]:cursor-pointer',
      ),
      label: classNames.label,
      wrapper: cn(
        classNames.wrapper,
        locked ? 'cursor-not-allowed' : 'cursor-pointer',
      ),
    }

    const _label = label ? (
      <InputLabel
        label={label}
        optional={optional}
        required={required}
        tooltip={tooltip}
        tooltipWidth={tooltipWidth}
      />
    ) : undefined

    const chevron = (
      <Icon
        className='size-4 text-gray-10'
        name={rightSectionIcon || 'lucide:chevron-down'}
      />
    )

    let _rightSection: ReactNode = trailingTypeIcon ? (
      <span className='flex items-center gap-1.5'>
        <Icon
          className='size-4 shrink-0 text-primary-9'
          name={trailingTypeIcon}
        />
        {chevron}
      </span>
    ) : (
      chevron
    )
    if (loading) {
      _rightSection = (
        <Icon className='animate-spin text-gray-10' name='fa:spinner' />
      )
    } else if (clearable && list.length && !locked) {
      _rightSection = (
        <span className='flex items-center gap-1.5'>
          {trailingTypeIcon ? (
            <Icon
              className='size-4 shrink-0 text-primary-9'
              name={trailingTypeIcon}
            />
          ) : null}
          <ClearButton onClick={() => onChange([])} />
        </span>
      )
    }

    // A trailing action needs pointer events, so the chevron opens the menu itself.
    if (trailingAction) {
      _rightSection = (
        <span className='flex items-center gap-1.5'>
          {trailingAction}
          <span
            className={cn('flex items-center', !locked && 'cursor-pointer')}
            onClick={locked ? undefined : onClick}
          >
            {_rightSection}
          </span>
        </span>
      )
    }

    const children = useMemo(() => {
      if (!list.length) {
        return (
          <Input.Placeholder className='flex items-center leading-none font-normal text-gray-8'>
            {placeholder || 'Select'}
          </Input.Placeholder>
        )
      }

      if (variant === 'single') {
        if (iconOnly) {
          return firstValue ? (
            <span className='sr-only'>{firstValue.name}</span>
          ) : (
            <Input.Placeholder className='font-normal text-gray-8'>
              {placeholder || 'Select'}
            </Input.Placeholder>
          )
        }

        // Show leading iconKey on the left side of selected item
        const showLeadingIcon = Boolean(selectedIconKey?.includes(':'))

        return (
          <div className='flex min-w-0 items-center gap-2'>
            {showLeadingIcon ? (
              <Icon className='size-4 shrink-0' name={selectedIconKey!} />
            ) : null}
            <MantineTooltip
              disabled={!firstValue?.name || firstValue.name.length < 20}
              label={firstValue?.name}
              openDelay={200}
              position='top'
              w={220}
              zIndex={20000}
              multiline
              withArrow
              classNames={{
                tooltip:
                  'rounded-md bg-gray-13 px-2.5 py-1.5 font-sans text-xs leading-relaxed font-normal break-words whitespace-normal text-white shadow-lg',
              }}
            >
              <div className='truncate text-13 font-normal text-gray-12'>
                {firstValue?.name}
              </div>
            </MantineTooltip>
          </div>
        )
      }

      // Options marked hideChip stay selected but get no chip of their own
      // (e.g. members of a group whose chip is already shown).
      const chips = list.filter(
        (opt) => !(opt as Option & { hideChip?: boolean }).hideChip,
      )
      const limit = maxDisplayCount ?? 3
      const visibleList =
        limit && chips.length > limit ? chips.slice(0, limit) : chips
      const remainingCount =
        limit && chips.length > limit ? chips.length - limit : 0
      const remainingItems =
        limit && chips.length > limit ? chips.slice(limit) : []

      return (
        <div className='flex min-w-0 flex-wrap items-center gap-1'>
          {visibleList.map((opt, index) => (
            <div
              className='inline-flex max-w-full items-center gap-0.5 rounded bg-gray-4 py-0.5 pr-0.5 pl-2 text-13 font-normal text-gray-12'
              key={`${opt.id}-${opt.name}-${index}`}
            >
              <MantineTooltip
                disabled={!opt.name || opt.name.length < 15}
                label={opt.name}
                openDelay={150}
                position='top'
                w={220}
                zIndex={20000}
                multiline
                withArrow
                classNames={{
                  tooltip:
                    'rounded-md bg-gray-13 px-2.5 py-1.5 font-sans text-xs leading-relaxed font-normal break-words whitespace-normal text-white shadow-lg',
                }}
              >
                <span className='max-w-[130px] truncate select-none'>
                  {opt.name}
                </span>
              </MantineTooltip>
              {!locked && (
                <button
                  aria-label={`Remove ${opt.name}`}
                  className='flex size-5 shrink-0 items-center justify-center rounded text-gray-8 transition-all hover:bg-gray-6 hover:text-gray-13 active:scale-90'
                  type='button'
                  onClick={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    onChange(list.filter((item) => item !== opt))
                  }}
                  onMouseDown={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                  }}
                >
                  <Icon className='size-3' name='lucide:x' />
                </button>
              )}
            </div>
          ))}

          {remainingCount > 0 && (
            <MantineTooltip
              label={remainingItems.map((item) => item.name).join(', ')}
              openDelay={150}
              position='top'
              w={220}
              zIndex={20000}
              multiline
              withArrow
              classNames={{
                tooltip:
                  'rounded-md bg-gray-13 px-2.5 py-1.5 font-sans text-xs leading-relaxed font-normal break-words whitespace-normal text-white shadow-lg',
              }}
            >
              <div className='inline-flex items-center rounded-md border border-gray-4 bg-gray-2 px-1.5 py-0.5 text-11 font-semibold text-gray-11 transition-colors hover:bg-gray-3 hover:text-gray-13'>
                +{remainingCount}
              </div>
            </MantineTooltip>
          )}
        </div>
      )
    }, [
      firstValue,
      iconOnly,
      list,
      locked,
      maxDisplayCount,
      onChange,
      placeholder,
      selectedIconKey,
      trailingTypeIcon,
      variant,
    ])

    return (
      <Base.Target>
        <InputBase
          {...rest}
          classNames={_classNames}
          component={(variant === 'multiple' ? 'div' : 'button') as any}
          description={rest.error ? undefined : description}
          disabled={locked}
          inputWrapperOrder={inputWrapperOrder}
          label={_label}
          pointer={!locked}
          ref={ref}
          rightSection={_rightSection}
          type={variant === 'multiple' ? undefined : 'button'}
          rightSectionPointerEvents={
            trailingAction || (clearable && !locked) ? 'auto' : 'none'
          }
          rightSectionWidth={
            trailingAction
              ? 60
              : trailingTypeIcon && !loading
                ? clearable && list.length && !locked
                  ? 68
                  : 52
                : undefined
          }
          styles={{
            input: {
              cursor: locked ? 'not-allowed' : 'pointer',
              ...(variant === 'multiple'
                ? { height: 'auto', minHeight: '2.25rem' }
                : {}),
            },
            wrapper: {
              ['--input-cursor' as string]: locked ? 'not-allowed' : 'pointer',
              cursor: locked ? 'not-allowed' : 'pointer',
            },
          }}
          onClick={locked ? undefined : onClick}
        >
          {children}
        </InputBase>
      </Base.Target>
    )
  },
)

ComboboxTarget.displayName = 'ComboboxTarget'
export default ComboboxTarget
