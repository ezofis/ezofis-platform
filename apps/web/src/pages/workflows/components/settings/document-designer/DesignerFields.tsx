/* eslint-disable @typescript-eslint/no-explicit-any -- the template JSON is open-ended; unknown keys are kept as is */
import { type ReactNode, useEffect, useState } from 'react'
import Icon from '@/components/base/icon/Icon'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputNumber from '@/components/base/inputs/InputNumber'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputText from '@/components/base/inputs/InputText'
import cn from '@/utils/cn'

/** Small labelled inputs shared by the designer's property panels. */

export function FieldLabel({ children }: { children: ReactNode }) {
  return (
    <span className='mb-1 block text-12 font-medium text-gray-11'>
      {children}
    </span>
  )
}

export function Group({
  children,
  title,
}: {
  children: ReactNode
  title?: string
}) {
  return (
    <div className='space-y-3 rounded-lg border border-gray-4 bg-white p-3'>
      {title && (
        <div className='text-12 font-semibold tracking-wide text-gray-11 uppercase'>
          {title}
        </div>
      )}
      {children}
    </div>
  )
}

export function NumberField({
  disabled,
  label,
  max,
  min,
  step = 0.5,
  suffix,
  value,
  onChange,
}: {
  disabled?: boolean
  label: string
  max?: number
  min?: number
  step?: number
  suffix?: string
  value: number | undefined
  onChange: (value: number | undefined) => void
}) {
  return (
    <div className='min-w-0'>
      <FieldLabel>{label}</FieldLabel>
      <InputNumber
        decimalScale={2}
        disabled={disabled}
        suffix={suffix}
        value={value ?? ''}
        withControls={false}
        allowDecimal
        onChange={(v) => {
          if (v === '' || v == null) return onChange(undefined)
          let n = Number(v)
          if (Number.isNaN(n)) return
          if (min != null) n = Math.max(min, n)
          if (max != null) n = Math.min(max, n)
          onChange(n)
        }}
        {...({ step } as any)}
      />
    </div>
  )
}

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i

export function Check({
  checked,
  description,
  label,
  onChange,
}: {
  checked: boolean
  description?: string
  label: string
  onChange: (checked: boolean) => void
}) {
  return (
    <InputCheckbox
      checked={checked}
      description={description}
      label={label}
      onChange={(v) => onChange(!!v)}
    />
  )
}

export function ColorField({
  allowEmpty = true,
  label,
  value,
  onChange,
}: {
  allowEmpty?: boolean
  label: string
  value: string | undefined
  onChange: (value: string | undefined) => void
}) {
  const [draft, setDraft] = useState(value || '')
  useEffect(() => setDraft(value || ''), [value])
  return (
    <div className='min-w-0'>
      <FieldLabel>{label}</FieldLabel>
      <div className='flex items-center gap-1.5'>
        <label
          style={value ? { backgroundColor: value } : undefined}
          className={cn(
            'relative size-8 shrink-0 cursor-pointer overflow-hidden rounded-md border border-gray-6 transition-shadow hover:ring-2 hover:ring-primary-5',
            !value &&
              'bg-[repeating-conic-gradient(#e5e7eb_0_25%,white_0_50%)] bg-[length:8px_8px]',
          )}
        >
          <input
            aria-label={label}
            className='absolute inset-0 cursor-pointer opacity-0'
            type='color'
            value={
              HEX.test(value || '') && (value || '').length === 7
                ? value
                : '#000000'
            }
            onChange={(e) => onChange(e.target.value.toUpperCase())}
          />
        </label>
        <div className='min-w-0 flex-1'>
          <InputText
            placeholder={allowEmpty ? 'none' : '#000000'}
            value={draft}
            onBlur={() => {
              const v = draft.trim()
              if (!v && allowEmpty) return onChange(undefined)
              const hex = v.startsWith('#') ? v : `#${v}`
              if (HEX.test(hex)) onChange(hex.toUpperCase())
              else setDraft(value || '')
            }}
            onChange={setDraft}
          />
        </div>
      </div>
    </div>
  )
}

/** Row of icon toggles, e.g. text alignment. */
export function IconToggleGroup<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: { icon: string; id: T; title: string }[]
  value: T | undefined
  onChange: (value: T) => void
}) {
  return (
    <div className='min-w-0'>
      <FieldLabel>{label}</FieldLabel>
      <div className='inline-flex rounded-md border border-gray-6 bg-gray-1 p-0.5'>
        {options.map((o) => (
          <button
            aria-label={o.title}
            aria-pressed={value === o.id}
            key={o.id}
            title={o.title}
            type='button'
            className={cn(
              'flex size-7 items-center justify-center rounded transition-colors active:scale-95',
              value === o.id
                ? 'bg-white text-primary-11 shadow-sm'
                : 'text-gray-10 hover:bg-gray-3 hover:text-gray-12',
            )}
            onClick={() => onChange(o.id)}
          >
            <Icon className='size-4' name={o.icon} />
          </button>
        ))}
      </div>
    </div>
  )
}

export function SelectField<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: { id: T; name: string }[]
  value: T | undefined
  onChange: (value: T) => void
}) {
  const current = options.find((o) => o.id === value) || null
  return (
    <div className='min-w-0'>
      <FieldLabel>{label}</FieldLabel>
      <InputSelect
        options={options}
        value={current}
        onChange={(o) => o && onChange(o.id as T)}
      />
    </div>
  )
}
