import { useLingui } from '@lingui/react/macro'
import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { connectEmailIntakeImap } from '@/api/v6/emailIntake'
import Button from '@/components/base/button/Button'
import InputText from '@/components/base/inputs/InputText'
import InputPassword from '@/components/base/inputs/password/InputPassword'

interface Props {
  /** The signed-in user's own mailbox. */
  forSelf?: boolean
  onCancel: () => void
  /** The sign-in worked and the mailbox is saved as a connection. */
  onConnected: (mailbox: { connectorId: string; email: string }) => void
}

/** "Other (IMAP)" on the Email step: the server details of any other mailbox. */
export default function ImapConnectForm({
  forSelf = false,
  onCancel,
  onConnected,
}: Props) {
  const { t } = useLingui()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [host, setHost] = useState('')
  const [port, setPort] = useState('993')
  const [username, setUsername] = useState('')

  const connect = useMutation({
    mutationFn: () =>
      connectEmailIntakeImap({
        email: email.trim(),
        forSelf,
        host: host.trim(),
        password,
        port: Number(port),
        username: username.trim() || undefined,
      }),
    onSuccess: (result) => onConnected(result),
  })

  const ready =
    email.includes('@') &&
    Boolean(password) &&
    Boolean(host.trim()) &&
    ['143', '993'].includes(port.trim())

  return (
    <form
      autoComplete='off'
      className='animate-in fade-in slide-in-from-top-1 flex flex-col gap-2.5 border-t border-gray-3 px-3 py-3 duration-200'
      onSubmit={(event) => {
        event.preventDefault()
        if (ready && !connect.isPending) connect.mutate()
      }}
    >
      <div className='grid grid-cols-1 gap-2.5 sm:grid-cols-2'>
        <InputText
          label={t`Email address`}
          placeholder={t`name@your-domain.com`}
          value={email}
          onChange={setEmail}
        />
        <InputPassword
          autoComplete='new-password'
          label={t`Password or app password`}
          value={password}
          onChange={setPassword}
        />
        <InputText
          label={t`IMAP server`}
          placeholder={t`imap.your-domain.com`}
          value={host}
          onChange={setHost}
        />
        <InputText
          label={t`Port (993 or 143)`}
          value={port}
          onChange={setPort}
        />
        {/* Alone on its row, so it takes the whole width. */}
        <div className='sm:col-span-2'>
          <InputText
            label={t`User name (optional)`}
            placeholder={t`If not the email`}
            value={username}
            onChange={setUsername}
          />
        </div>
      </div>
      {connect.isError && (
        <p className='text-12 text-red-11' role='alert'>
          {connect.error.message}
        </p>
      )}
      <div className='flex justify-end gap-2'>
        <Button
          color='gray'
          label={t`Cancel`}
          size='sm'
          type='button'
          variant='outline'
          onClick={onCancel}
        />
        <Button
          disabled={!ready}
          label={t`Connect & watch`}
          loading={connect.isPending}
          size='sm'
          type='submit'
        />
      </div>
    </form>
  )
}
