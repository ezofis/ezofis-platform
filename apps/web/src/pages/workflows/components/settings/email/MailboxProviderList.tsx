import { useLingui } from '@lingui/react/macro'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'

export type MailboxProvider = 'gmail' | 'imap' | 'outlook'

/**
 * The ways to connect a mailbox, one full-width row each. The builder's Email step and the request page's Connect
 * button show the same list.
 */
export default function MailboxProviderList({
  onPick,
}: {
  onPick: (provider: MailboxProvider) => void
}) {
  const { t } = useLingui()
  const providers = [
    {
      hint: t`Google account`,
      icon: 'logos:google-gmail',
      id: 'gmail' as const,
      name: t`Gmail`,
    },
    {
      hint: t`Work, school or Outlook account`,
      icon: 'vscode-icons:file-type-outlook',
      id: 'outlook' as const,
      name: t`Microsoft 365`,
    },
    {
      hint: t`Any other mail server`,
      icon: 'lucide:server',
      id: 'imap' as const,
      name: t`Other (IMAP)`,
    },
  ]

  return (
    <>
      {providers.map((provider) => (
        <Button
          className='h-auto w-full justify-start gap-3 px-2.5 py-2'
          color='gray'
          key={provider.id}
          variant='ghost'
          onClick={() => onPick(provider.id)}
        >
          <span className='flex size-8 shrink-0 items-center justify-center rounded-md border border-gray-3 bg-surface'>
            <Icon className='size-4' name={provider.icon} />
          </span>
          <span className='flex min-w-0 flex-1 flex-col items-start'>
            <span className='text-13 font-medium text-gray-13'>
              {provider.name}
            </span>
            <span className='text-12 font-normal text-gray-10'>
              {provider.hint}
            </span>
          </span>
          <Icon className='size-4 text-gray-9' name='lucide:chevron-right' />
        </Button>
      ))}
    </>
  )
}
