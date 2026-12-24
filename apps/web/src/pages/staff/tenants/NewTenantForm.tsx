import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import type { Option } from '@/types/option'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import { createStaffTenant, type StaffTenantCreated } from '@/api/v6/staff'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputText from '@/components/base/inputs/InputText'

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/
export const MIN_PASSWORD = 8

type Props = {
  onCancel: () => void
  onCreated: (created: StaffTenantCreated) => void
}

/**
 * Staff console → Tenants → New tenant. Creates a customer tenant the way the public sign-up does (its own database, the
 * owner as Admin, the trial) with the owner's first password typed here. The password goes to the server once and is
 * not shown again; tell the owner to change it after the first sign-in.
 */
const NewTenantForm = ({ onCancel, onCreated }: Props) => {
  const { t } = useLingui()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [password, setPassword] = useState('')
  const [license, setLicense] = useState('3')
  const [sandbox, setSandbox] = useState(false)

  const licenses: Option[] = [
    { id: '3', name: t`Workflow and documents`, value: '3' },
    { id: '2', name: t`Workflow only`, value: '2' },
    { id: '1', name: t`Documents only`, value: '1' },
  ]

  const create = useMutation({
    mutationFn: createStaffTenant,
    onSuccess: onCreated,
  })

  const emailOk = EMAIL.test(email.trim())
  const passwordOk = password.trim().length >= MIN_PASSWORD
  const valid = name.trim() !== '' && emailOk && passwordOk
  const error = create.error
    ? getV6ApiErrorMessage(
        (create.error as AxiosError).response?.data,
        t`The tenant could not be created.`,
      )
    : null

  return (
    <div className='space-y-4 p-5'>
      <div>
        <h4 className='mb-1 text-14 leading-5 font-semibold text-gray-13'>{t`New tenant`}</h4>
        <p className='text-13 text-gray-10'>
          {t`Creates the customer's workspace and its first admin. The owner signs in with the email and password you set here.`}
        </p>
      </div>

      <div className='grid gap-3 sm:grid-cols-2'>
        <InputText
          label={t`Tenant name`}
          value={name}
          required
          onChange={setName}
        />
        <InputText
          error={email && !emailOk ? t`Enter a valid email.` : undefined}
          label={t`Owner email`}
          value={email}
          required
          onChange={setEmail}
        />
        <InputText
          label={t`Owner first name`}
          value={firstName}
          onChange={setFirstName}
        />
        <InputText
          label={t`Owner last name`}
          value={lastName}
          onChange={setLastName}
        />
        <InputText
          autoComplete='new-password'
          description={t`At least ${MIN_PASSWORD} characters. The owner should change it after signing in.`}
          label={t`First password`}
          type='password'
          value={password}
          required
          error={
            password && !passwordOk
              ? t`At least ${MIN_PASSWORD} characters.`
              : undefined
          }
          onChange={setPassword}
        />
        <InputSelect
          label={t`Includes`}
          options={licenses}
          value={licenses.find((o) => o.id === license) ?? licenses[0]}
          onChange={(o) => o && setLicense(String(o.id))}
        />
      </div>

      <InputCheckbox
        checked={sandbox}
        label={t`Also create a linked sandbox for testing`}
        onChange={setSandbox}
      />

      {error && <Alert text={error} variant='red' />}

      <div className='flex gap-2'>
        <Button
          disabled={!valid}
          label={t`Create tenant`}
          loading={create.isPending}
          onClick={() =>
            create.mutate({
              createSandbox: sandbox,
              firstName: firstName.trim() || undefined,
              lastName: lastName.trim() || undefined,
              licenseType: Number(license),
              name: name.trim(),
              ownerEmail: email.trim(),
              password: password.trim(),
            })
          }
        />
        <Button
          disabled={create.isPending}
          label={t`Cancel`}
          variant='outline'
          onClick={onCancel}
        />
      </div>
    </div>
  )
}

NewTenantForm.displayName = 'NewTenantForm'
export default NewTenantForm
