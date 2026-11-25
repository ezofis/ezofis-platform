import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import IconSpinner from '@/components/base/icon/IconSpinner'
import {
  billingConfigQueryKey,
  getCheckoutStatus,
  licenseQueryKey,
} from '@/features/license/api'
import LicenseActivatedPopup from '@/features/license/LicenseActivatedPopup'
import useSandboxStore from '@/features/sandbox/useSandboxStore'
import '@/features/license/license.css'

/** Stop asking after about two minutes; the webhook still activates the plan later. */
const MAX_POLLS = 60

/**
 * /upgrade/success?session_id=…: Stripe sends the admin back here after paying for Starter. Asks the API until the
 * plan is active (the API issues the key, applies it and emails the certificate), then shows the activation popup.
 */
const CheckoutSuccessPage = () => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { session_id: sessionId } = useSearch({ strict: false }) as {
    session_id?: string
  }
  const load = useSandboxStore((s) => s.load)
  const setOpen = useSandboxStore((s) => s.setOpen)
  const [polls, setPolls] = useState(0)
  const [celebrated, setCelebrated] = useState(false)

  const status = useQuery({
    enabled: Boolean(sessionId),
    queryKey: ['license', 'checkout', sessionId],
    retry: 2,
    queryFn: () => getCheckoutStatus(sessionId!),
    refetchInterval: (q) => {
      const s = q.state.data?.state
      return (s === 'pending' || s === 'activating') && polls < MAX_POLLS
        ? 2000
        : false
    },
  })
  const state = status.data?.state

  useEffect(() => {
    if (status.dataUpdatedAt) setPolls((n) => n + 1)
  }, [status.dataUpdatedAt])

  useEffect(() => {
    if (state !== 'active') return
    // Paid now: the trial chip, lock and view-only mode go away; Create sandbox appears.
    void queryClient.invalidateQueries({ queryKey: licenseQueryKey })
    void queryClient.invalidateQueries({ queryKey: billingConfigQueryKey })
    setOpen({ viewOnly: false })
    void load()
  }, [state, queryClient, setOpen, load])

  const goHome = () => void navigate({ to: '/' })
  const waiting =
    !status.error &&
    (status.isLoading || state === 'pending' || state === 'activating') &&
    polls < MAX_POLLS

  let icon = 'lucide:circle-check'
  let title = t`Your Starter plan is active`
  let text = t`We emailed your license key and License Certificate. Your workspace, users and data stay as they are.`
  if (!sessionId) {
    icon = 'lucide:circle-help'
    title = t`No payment to check`
    text = t`Open the Upgrade page to choose a plan.`
  } else if (waiting) {
    title = t`Confirming your payment…`
    text = t`This usually takes a few seconds. Don't close this page.`
  } else if (status.error || state === 'failed') {
    icon = 'lucide:triangle-alert'
    title = t`We could not activate your plan yet`
    text =
      status.data?.message ??
      t`Your payment is safe. EZOFIS has been told and will activate the plan for you. Refresh this page to try again.`
  } else if (state === 'expired') {
    icon = 'lucide:circle-x'
    title = t`This payment was not completed`
    text = t`Nothing was charged. Go back to the Upgrade page to try again.`
  } else if (state !== 'active') {
    icon = 'lucide:clock-3'
    title = t`Still waiting for Stripe`
    text = t`Your payment is being processed. We'll activate the plan and email you as soon as Stripe confirms it.`
  }

  return (
    <div className='flex min-h-0 flex-1 flex-col'>
      <div className='lic-upgrade lic-page'>
        <div className='lic-scroll'>
          <main className='lic-body'>
            <div className='lic-keycard'>
              <div className='lic-keycard-head'>
                <span className='lic-keycard-ic'>
                  {waiting ? (
                    <IconSpinner className='size-4' />
                  ) : (
                    <Icon name={icon} />
                  )}
                </span>
                <div>
                  <b>{title}</b>
                  <span>{t`Starter plan · 10 users · $210 / month`}</span>
                </div>
              </div>
              <p className='lic-keycard-note'>{text}</p>
              {!waiting && (
                <div className='lic-keycard-acts'>
                  {state !== 'active' && (
                    <Button
                      label={t`Back to plans`}
                      size='md'
                      variant='outline'
                      onClick={() => void navigate({ to: '/upgrade' })}
                    />
                  )}
                  <Button
                    label={t`Go to workspace`}
                    size='md'
                    suffixIcon='lucide:arrow-right'
                    onClick={goHome}
                  />
                </div>
              )}
            </div>
          </main>
        </div>
      </div>
      <LicenseActivatedPopup
        result={
          state === 'active' && !celebrated && status.data?.license
            ? { license: status.data.license }
            : null
        }
        onContinue={() => {
          setCelebrated(true)
          goHome()
        }}
      />
    </div>
  )
}

CheckoutSuccessPage.displayName = 'CheckoutSuccessPage'
export default CheckoutSuccessPage
