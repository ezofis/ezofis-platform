import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputText from '@/components/base/inputs/InputText'
import showToast from '@/components/base/toast/showToast'
import {
  type SubscriptionDetails,
  subscriptionDetailsQueryKey,
  updateBillingDetails,
} from '@/features/license/api'
import cn from '@/utils/cn'
import { COUNTRY_CODES, EMAIL, GSTIN } from './billingForm'

type Form = {
  city: string
  country: string
  email: string
  gstNumber: string
  line1: string
  line2: string
  name: string
  postalCode: string
  state: string
}

type Group = 'address' | 'email' | 'gst' | 'name'

/** Turned off for now: true brings back the pencil (on hover) that edits each billing detail. */
const BILLING_DETAILS_EDITABLE = false

const fromSub = (sub?: null | SubscriptionDetails): Form => ({
  city: sub?.billTo?.city ?? '',
  country: sub?.billTo?.country ?? 'IN',
  email: sub?.billingEmail ?? '',
  gstNumber: sub?.billTo?.gstNumber ?? '',
  line1: sub?.billTo?.line1 ?? '',
  line2: sub?.billTo?.line2 ?? '',
  name: sub?.billTo?.name ?? sub?.billingName ?? '',
  postalCode: sub?.billTo?.postalCode ?? '',
  state: sub?.billTo?.state ?? '',
})

/**
 * License page Billing details after payment: each detail as label and value; the pencil (on hover) opens the
 * controls for that one detail. Save updates the Stripe customer, so the next invoices print the new details.
 */
export default function PaidBillingDetails({
  sub,
}: {
  sub?: null | SubscriptionDetails
}) {
  const { i18n, t } = useLingui()
  const queryClient = useQueryClient()
  const initial = useMemo(() => fromSub(sub), [sub])
  const [form, setForm] = useState<Form>(initial)
  const [touched, setTouched] = useState(false)
  const [editing, setEditing] = useState<Group[]>([])
  useEffect(() => setForm(initial), [initial])

  const set = (key: keyof Form) => (value: string) =>
    setForm((f) => ({ ...f, [key]: value }))

  const gst = form.gstNumber.replace(/\s/g, '').toUpperCase()
  const errors = {
    city: form.city.trim() ? undefined : t`Enter the city.`,
    country: form.country ? undefined : t`Choose the country.`,
    email: EMAIL.test(form.email.trim())
      ? undefined
      : t`Enter a valid email address.`,
    gstNumber:
      !gst || (form.country === 'IN' && GSTIN.test(gst))
        ? undefined
        : t`Enter a valid GST number: 15 characters, for example 29ABCDE1234F1Z5.`,
    line1: form.line1.trim() ? undefined : t`Enter the street address.`,
    name: form.name.trim() ? undefined : t`Enter your organisation name.`,
    postalCode: form.postalCode.trim() ? undefined : t`Enter the postal code.`,
    state:
      form.country !== 'IN' || form.state.trim()
        ? undefined
        : t`Enter the state.`,
  }
  const invalid = Object.values(errors).some(Boolean)
  const dirty = JSON.stringify(form) !== JSON.stringify(initial)

  const countryOptions = useMemo(() => {
    const names = new Intl.DisplayNames([i18n.locale, 'en'], {
      type: 'region',
    })
    return COUNTRY_CODES.map((id) => ({ id, name: names.of(id) ?? id })).sort(
      (a, b) => a.name.localeCompare(b.name),
    )
  }, [i18n.locale])

  const save = useMutation({
    mutationFn: () =>
      updateBillingDetails({
        billTo: {
          city: form.city.trim(),
          country: form.country,
          gstNumber: form.country === 'IN' && gst ? gst : undefined,
          line1: form.line1.trim(),
          line2: form.line2.trim() || undefined,
          name: form.name.trim(),
          postalCode: form.postalCode.trim(),
          state: form.state.trim() || undefined,
        },
        email: form.email.trim(),
      }),
    onError: (err) => {
      const res = (err as AxiosError).response
      showToast({
        // 404/405: this server's API does not have the save endpoint yet (it is not deployed there).
        message:
          res?.status === 404 || res?.status === 405
            ? t`This server cannot save billing details yet. Update its API and try again.`
            : getV6ApiErrorMessage(
                res?.data,
                t`That did not go through. Try again.`,
              ),
        variant: 'error',
      })
    },
    onSuccess: (data) => {
      if (data) queryClient.setQueryData(subscriptionDetailsQueryKey, data)
      setTouched(false)
      setEditing([])
      showToast({ message: t`Billing details saved.`, variant: 'success' })
    },
  })

  const err = (key: keyof typeof errors) => (touched ? errors[key] : undefined)

  const groupErrors: Record<Group, (keyof typeof errors)[]> = {
    address: ['line1', 'city', 'state', 'postalCode', 'country'],
    email: ['email'],
    gst: ['gstNumber'],
    name: ['name'],
  }
  const addressInvalid = groupErrors.address.some((k) => errors[k])

  const startEdit = (group: Group) =>
    setEditing((open) => (open.includes(group) ? open : [...open, group]))
  const cancelEdit = () => {
    setForm(initial)
    setTouched(false)
    setEditing([])
  }
  const saveEdit = () => {
    if (!editing.length) return
    setTouched(true)
    if (editing.some((g) => groupErrors[g].some((k) => errors[k]))) return
    // Stripe needs the whole bill-to address on every save: open it when it is still missing.
    if (addressInvalid) {
      startEdit('address')
      showToast({
        message: t`Add the billing address to save your changes.`,
        variant: 'error',
      })
      return
    }
    if (invalid) return
    save.mutate()
  }

  const countryName =
    countryOptions.find((c) => c.id === initial.country)?.name ??
    initial.country
  const addressText = [
    initial.line1,
    initial.line2,
    [initial.city, initial.state, initial.postalCode]
      .filter(Boolean)
      .join(', '),
    initial.line1 ? countryName : '',
  ]
    .filter(Boolean)
    .join('\n')

  const row = (
    group: Group,
    label: string,
    value: string,
    editor: ReactNode,
  ) => (
    <div className='pln-kv-row' key={group}>
      <span className='pln-kv-label'>{label}</span>
      {editing.includes(group) ? (
        <div className='pln-kv-form'>{editor}</div>
      ) : (
        <div className='pln-kv-value'>
          <span className={cn(!value && 'empty')}>{value || t`Not added`}</span>
          {BILLING_DETAILS_EDITABLE && (
            <IconButton
              aria-label={t`Edit ${label}`}
              className='pln-kv-edit'
              color='gray'
              icon='lucide:pencil'
              size='sm'
              variant='ghost'
              onClick={() => startEdit(group)}
            />
          )}
        </div>
      )}
    </div>
  )

  return (
    <>
      <div className='pln-kv'>
        {row(
          'name',
          t`Legal business name`,
          initial.name,
          <InputText
            aria-label={t`Legal business name`}
            autoComplete='organization'
            error={err('name')}
            placeholder={t`As registered for tax`}
            value={form.name}
            onChange={set('name')}
          />,
        )}
        {row(
          'email',
          t`Billing email`,
          initial.email,
          <InputText
            aria-label={t`Billing email`}
            autoComplete='email'
            error={err('email')}
            type='email'
            value={form.email}
            onChange={set('email')}
          />,
        )}
        {initial.country === 'IN' &&
          row(
            'gst',
            t`GSTIN`,
            initial.gstNumber,
            <InputText
              aria-label={t`GSTIN`}
              description={t`Add your GSTIN to get a GST invoice and claim input tax credit.`}
              error={err('gstNumber')}
              placeholder='29ABCDE1234F1Z5'
              value={form.gstNumber}
              onChange={(v) => set('gstNumber')(v.toUpperCase())}
            />,
          )}
        {row(
          'address',
          t`Billing address`,
          addressText,
          <>
            <InputSelect
              error={err('country')}
              label={t`Country`}
              options={countryOptions}
              value={countryOptions.find((c) => c.id === form.country) ?? null}
              required
              searchable
              onChange={(o) => set('country')(o ? String(o.id) : '')}
            />
            <InputText
              autoComplete='address-line1'
              error={err('line1')}
              label={t`Street address`}
              placeholder={t`Street, building`}
              value={form.line1}
              required
              onChange={set('line1')}
            />
            <InputText
              aria-label={t`Address line 2`}
              autoComplete='address-line2'
              placeholder={t`Area, landmark (optional)`}
              value={form.line2}
              onChange={set('line2')}
            />
            <div className='pb-row'>
              <InputText
                autoComplete='address-level2'
                error={err('city')}
                label={t`City`}
                value={form.city}
                required
                onChange={set('city')}
              />
              <InputText
                autoComplete='address-level1'
                error={err('state')}
                label={t`State`}
                required={form.country === 'IN'}
                value={form.state}
                onChange={set('state')}
              />
            </div>
            <div className='pb-row'>
              <InputText
                autoComplete='postal-code'
                error={err('postalCode')}
                label={t`Postal code`}
                value={form.postalCode}
                required
                onChange={set('postalCode')}
              />
            </div>
          </>,
        )}
      </div>
      {editing.length > 0 && (
        <div className='pln-kv-foot'>
          <p>{t`The next invoices print the new details.`}</p>
          <Button
            color='gray'
            disabled={save.isPending}
            label={t`Cancel`}
            size='md'
            variant='outline'
            onClick={cancelEdit}
          />
          <Button
            disabled={!dirty}
            label={t`Save changes`}
            loading={save.isPending}
            size='md'
            onClick={saveEdit}
          />
        </div>
      )}
    </>
  )
}
