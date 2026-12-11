import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'
import AdminApprovalCopyButton from './AdminApprovalCopyButton'

interface Props {
  isConnecting: boolean
  provider: 'gmail' | 'outlook'
  onConnect: () => void
}

/**
 * Last step of the mailbox connect guide: the Connect button. For Outlook it first asks personal or work account,
 * because a work account may need its IT admin to approve EZOFIS once; the user can copy a message for the admin.
 */
export default function MailboxConnectStep({
  isConnecting,
  provider,
  onConnect,
}: Props) {
  const { t } = useLingui()
  const [outlookAccount, setOutlookAccount] = useState<
    'personal' | 'work' | null
  >(null)
  const isOutlook = provider === 'outlook'
  const providerTitle = isOutlook ? 'Outlook' : 'Gmail'

  return (
    <div className='space-y-3'>
      <p className='text-13 text-gray-11'>
        {isOutlook
          ? t`You'll sign in with Microsoft, click Accept once, then come straight back here.`
          : t`You'll sign in with Google, click Allow, then come straight back here.`}
      </p>
      {isOutlook ? (
        <div className='space-y-2'>
          <p className='text-13 font-medium text-gray-12'>
            {t`Which Outlook account?`}
          </p>
          <div className='grid grid-cols-2 gap-2'>
            {(
              [
                {
                  hint: t`outlook.com, hotmail.com`,
                  id: 'personal',
                  label: t`Personal`,
                },
                {
                  hint: t`Your company email`,
                  id: 'work',
                  label: t`Work or company`,
                },
              ] as const
            ).map((choice) => {
              const active = outlookAccount === choice.id
              return (
                <button
                  aria-pressed={active}
                  key={choice.id}
                  type='button'
                  className={cn(
                    'rounded-xl border px-3 py-2 text-left transition-colors',
                    active
                      ? 'border-primary-9/45 bg-primary-3'
                      : 'border-gray-3 bg-surface hover:border-gray-4',
                  )}
                  onClick={() => setOutlookAccount(choice.id)}
                >
                  <span
                    className={cn(
                      'block text-13 font-medium',
                      active ? 'text-primary-10' : 'text-gray-12',
                    )}
                  >
                    {choice.label}
                  </span>
                  <span className='block text-12 text-gray-10'>
                    {choice.hint}
                  </span>
                </button>
              )
            })}
          </div>
          {outlookAccount === 'work' ? (
            <div className='space-y-2 rounded-lg border border-orange-6 bg-orange-2 p-3'>
              <p className='flex items-start gap-2 text-13 text-gray-12'>
                <Icon
                  className='mt-0.5 size-4 shrink-0 text-orange-9'
                  name='lucide:triangle-alert'
                />
                {t`Your IT admin may need to approve EZOFIS once. Send them this message first, so Microsoft doesn't block you.`}
              </p>
              <AdminApprovalCopyButton />
            </div>
          ) : null}
        </div>
      ) : null}
      <div className='flex justify-end pt-1'>
        <Button
          disabled={isOutlook && !outlookAccount}
          icon='lucide:plug'
          label={t`Connect ${providerTitle}`}
          loading={isConnecting}
          size='sm'
          onClick={onConnect}
        />
      </div>
    </div>
  )
}
