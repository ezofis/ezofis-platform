import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import {
  connectEmailIntakeMailbox,
  disconnectEmailIntakeMailbox,
  listMyMailboxes,
} from '@/api/v6/emailIntake'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import Popover from '@/components/base/Popover'
import showToast from '@/components/base/toast/showToast'
import {
  clearMailIntakeDone,
  consumeMailIntakeCallback,
  MAIL_INTAKE_DONE_EVENT,
  peekAnyMailIntakeDone,
} from '@/lib/mailIntakeReturn'
import ImapConnectForm from '@/pages/workflows/components/settings/email/ImapConnectForm'
import MailboxProviderList from '@/pages/workflows/components/settings/email/MailboxProviderList'
import MailIntakeReturnFlow from '@/pages/workflows/components/settings/MailIntakeReturnFlow'
import {
  SIGN_IN_BLOCKED,
  startMailIntakeSignIn,
} from '@/pages/workflows/utils/mailIntakeSignIn'
import cn from '@/utils/cn'

/**
 * The request page's mail icon: the mailboxes this user connected to the workflow, with their count. Hovering or
 * clicking lists them; more can be added or removed. Shown only where the Email step allows it.
 */
export default function MyMailboxes({ workflowId }: { workflowId: string }) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [imap, setImap] = useState(false)
  // Back from the Google or Microsoft sign-in: link that mailbox and show the result.
  const [signInResult, setSignInResult] = useState(() => {
    consumeMailIntakeCallback()
    const done = peekAnyMailIntakeDone()
    if (done?.shown) {
      clearMailIntakeDone()
      return null
    }
    return done?.workflowId === workflowId ? done : null
  })

  // The same, for a sign-in that finished in its own window while this page stayed open.
  useEffect(() => {
    const onDone = () => {
      const done = peekAnyMailIntakeDone()
      if (done?.workflowId === workflowId) setSignInResult(done)
    }
    window.addEventListener(MAIL_INTAKE_DONE_EVENT, onDone)
    return () => window.removeEventListener(MAIL_INTAKE_DONE_EVENT, onDone)
  }, [workflowId])

  const queryKey = ['email-intake', 'mine', workflowId]
  const { data: mailboxes = [] } = useQuery({
    queryKey,
    queryFn: () => listMyMailboxes(workflowId),
  })
  const refresh = () => queryClient.invalidateQueries({ queryKey })
  const onError = (error: Error) =>
    showToast({ message: error.message, variant: 'error' })

  const link = useMutation({
    mutationFn: (connectorId: string) =>
      connectEmailIntakeMailbox(connectorId, workflowId),
    onError,
    onSuccess: () => {
      setImap(false)
      void refresh()
    },
  })
  const remove = useMutation({
    mutationFn: disconnectEmailIntakeMailbox,
    onError,
    onSettled: () => void refresh(),
  })

  const signIn = async (provider: 'gmail' | 'outlook') => {
    const error = await startMailIntakeSignIn(provider, workflowId, true)
    if (error)
      onError(
        new Error(
          error === SIGN_IN_BLOCKED
            ? t`Allow pop-ups for this site, then try again.`
            : t`We couldn't start the sign-in. Please try again.`,
        ),
      )
  }

  const count = mailboxes.length
  const label = count
    ? t`Connected mailboxes: ${count}`
    : t`Connect your mailbox`

  return (
    <>
      <Popover
        opened={open}
        position='bottom-end'
        // Wider for the IMAP form, so its fields sit two to a row without wrapping.
        width={imap ? 400 : 340}
        target={
          // The same size as the New button beside it.
          <Button
            aria-expanded={open}
            aria-label={label}
            color='gray'
            icon='lucide:mail'
            label={t`Connect`}
            size='lg'
            variant='outline'
            rightSection={
              count > 0 ? (
                <span className='flex size-5 items-center justify-center rounded-full bg-primary-9 text-11 font-semibold text-white'>
                  {count}
                </span>
              ) : undefined
            }
            // Hover has already opened it, so a click that toggled would close it again.
            onClick={() => setOpen(true)}
            onMouseEnter={() => setOpen(true)}
          />
        }
        onChange={setOpen}
      >
        {/* Scrolls rather than run off the screen when zoomed in. */}
        <div className='flex max-h-[calc(100vh-13rem)] flex-col overflow-y-auto'>
          {imap ? (
            // The form draws its own line under this.
            <p className='px-3 py-2.5 text-13 font-semibold text-gray-13'>
              {t`Connect with IMAP`}
            </p>
          ) : (
            <div className='border-b border-gray-3 px-4 py-3'>
              <p className='text-13 font-semibold text-gray-13'>
                {t`Your mailboxes`}
              </p>
              <p className='mt-0.5 text-12 text-gray-10'>
                {t`New emails that match the start rules start requests here.`}
              </p>
            </div>
          )}

          {count > 0 && !imap && (
            <div className='flex max-h-52 flex-col overflow-y-auto border-b border-gray-3 p-1.5'>
              {mailboxes.map((mailbox) => {
                const email = mailbox.externalAccountEmail || t`Mailbox`
                return (
                  <div
                    className='flex items-center gap-3 rounded-md px-2.5 py-2'
                    key={mailbox.id}
                  >
                    <span className='flex size-8 shrink-0 items-center justify-center rounded-md border border-gray-3'>
                      <Icon
                        className='size-4 text-gray-10'
                        name='lucide:at-sign'
                      />
                    </span>
                    <span className='flex min-w-0 flex-1 flex-col'>
                      <span className='truncate text-13 font-medium text-gray-13'>
                        {email}
                      </span>
                      <span
                        className={cn(
                          'text-12',
                          mailbox.lastError ? 'text-orange-11' : 'text-gray-10',
                        )}
                      >
                        {mailbox.lastError || t`Connected`}
                      </span>
                    </span>
                    <IconButton
                      ariaLabel={t`Remove ${email}`}
                      color='red'
                      icon='lucide:trash-2'
                      size='md'
                      variant='ghost'
                      onClick={() => remove.mutate(mailbox.id)}
                    />
                  </div>
                )
              })}
            </div>
          )}

          {imap ? (
            <ImapConnectForm
              forSelf
              onCancel={() => setImap(false)}
              onConnected={(mailbox) => link.mutate(mailbox.connectorId)}
            />
          ) : (
            <div className='flex flex-col p-1.5'>
              <p className='px-2.5 pt-1.5 pb-1 text-12 font-medium text-gray-10'>
                {count ? t`Add another mailbox` : t`Connect a mailbox`}
              </p>
              <MailboxProviderList
                onPick={(provider) =>
                  provider === 'imap' ? setImap(true) : void signIn(provider)
                }
              />
            </div>
          )}

          <p className='flex gap-2 border-t border-gray-3 px-4 py-2.5 text-12 text-gray-10'>
            <Icon className='mt-0.5 size-3.5 shrink-0' name='lucide:info' />
            {t`People who work on these requests can see the emails that start them.`}
          </p>
        </div>
      </Popover>
      {signInResult ? (
        <MailIntakeReturnFlow
          initial={signInResult}
          key={signInResult.at}
          onFinished={() => void refresh()}
        />
      ) : null}
    </>
  )
}
