import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputText from '@/components/base/inputs/InputText'
import Modal from '@/components/base/Modal'
import {
  type RequestContact,
  requestUpgrade,
  type UpgradePlan,
  type UpgradeRequestView,
  useRequestContact,
} from './api'
import './license.css'

type Props = {
  opened: boolean
  plan: UpgradePlan
  users: number
  onClose: () => void
  onSent: (request: UpgradeRequestView) => void
}

const EMPTY: RequestContact = { email: '', orgName: '', phone: '' }
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE = /^\+?[0-9(][0-9 ()\-.]{4,30}$/

/**
 * "Request <plan> plan": who EZOFIS sales should contact (organisation, phone, email), prefilled from the last request
 * or the workspace and the signed-in admin. Sends the request to License Center → Approvals and emails sales.
 */
const RequestPlanDialog = ({ opened, plan, users, onClose, onSent }: Props) => {
  const { t } = useLingui()
  const prefill = useRequestContact(opened)
  const [form, setForm] = useState<RequestContact>(EMPTY)
  const [touched, setTouched] = useState(false)

  useEffect(() => {
    if (opened && prefill.data) setForm(prefill.data)
  }, [opened, prefill.data])

  const send = useMutation({
    mutationFn: () =>
      requestUpgrade(plan, users, {
        email: form.email.trim(),
        orgName: form.orgName.trim(),
        phone: form.phone.trim(),
      }),
    onSuccess: onSent,
  })

  const errors = {
    email: EMAIL.test(form.email.trim())
      ? undefined
      : t`Enter a valid email address.`,
    orgName: form.orgName.trim() ? undefined : t`Enter your organisation name.`,
    phone:
      PHONE.test(form.phone.trim()) && form.phone.replace(/\D/g, '').length >= 6
        ? undefined
        : t`Enter a valid phone number, with the country code.`,
  }
  const invalid = Boolean(errors.email ?? errors.orgName ?? errors.phone)
  const serverError = send.error
    ? getV6ApiErrorMessage(
        (send.error as AxiosError).response?.data,
        t`The request could not be sent. Try again.`,
      )
    : null

  const close = () => {
    if (send.isPending) return
    send.reset()
    setTouched(false)
    onClose()
  }
  const submit = () => {
    setTouched(true)
    if (!invalid && !send.isPending) send.mutate()
  }
  const set = (k: keyof RequestContact) => (v: string) => {
    setForm((f) => ({ ...f, [k]: v }))
    send.reset()
  }

  return (
    <Modal
      closeOnInteractOutside={!send.isPending}
      opened={opened}
      width={520}
      onClose={close}
    >
      <div className='lic-upgrade lic-apply'>
        <div className='lic-apply-head'>
          <span className='lic-apply-ic'>
            <Icon name='lucide:send' />
          </span>
          <div>
            <h2>{t`Request ${plan} plan`}</h2>
            <p>{t`${users} users. EZOFIS sales will contact you to confirm the details, then email your activation code.`}</p>
          </div>
        </div>
        <InputText
          autoComplete='organization'
          error={touched ? errors.orgName : undefined}
          label={t`Organisation name`}
          value={form.orgName}
          autoFocus
          required
          onChange={set('orgName')}
        />
        <InputText
          autoComplete='tel'
          error={touched ? errors.phone : undefined}
          label={t`Phone number`}
          placeholder='+91 98765 43210'
          type='tel'
          value={form.phone}
          required
          onChange={set('phone')}
        />
        <InputText
          autoComplete='email'
          error={touched ? errors.email : undefined}
          label={t`Email`}
          type='email'
          value={form.email}
          required
          onChange={set('email')}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit()
          }}
        />
        {serverError && <div className='lic-error'>{serverError}</div>}
        <div className='flex justify-end gap-2'>
          <Button
            disabled={send.isPending}
            label={t`Cancel`}
            variant='outline'
            onClick={close}
          />
          <Button
            label={t`Send request`}
            loading={send.isPending}
            suffixIcon='lucide:arrow-right'
            onClick={submit}
          />
        </div>
      </div>
    </Modal>
  )
}

RequestPlanDialog.displayName = 'RequestPlanDialog'
export default RequestPlanDialog
