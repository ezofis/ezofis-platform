import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { connectEmailIntakeMailbox } from '@/api/v6/emailIntake'
import {
  clearMailIntakeDone,
  type MailIntakeDone,
  saveMailIntakeDone,
} from '@/lib/mailIntakeReturn'
import MailboxConnectedDialog from './MailboxConnectedDialog'

/** Fired by "Try again"; the open mailbox panel answers by opening the connect guide. */
export const MAIL_INTAKE_RETRY_EVENT = 'ezofis:mail-intake-retry'

interface Props {
  /** The sign-in this tab just came back from (read once when the builder opens). */
  initial: MailIntakeDone
  /** Called once the result is final, so the builder can open the trigger node behind the popup. */
  onFinished: (done: MailIntakeDone) => void
}

/**
 * Back from a Gmail / Outlook sign-in: shows the result popup at once, before the workflow has loaded,
 * links the new connection to the workflow while it says "Connecting…", then lets the builder open the
 * node's settings behind it.
 */
export default function MailIntakeReturnFlow({ initial, onFinished }: Props) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const [result, setResult] = useState<MailIntakeDone | null>(initial)
  const started = useRef(false)

  useEffect(() => {
    if (started.current) return
    started.current = true

    const finish = (done: MailIntakeDone) => {
      // Kept for the Email watch card, so it opens on MailOwl and refreshes its mailbox list. Marked as shown,
      // so a page refresh doesn't open this popup again.
      saveMailIntakeDone({ ...done, shown: true })
      setResult(done)
      void queryClient.invalidateQueries({ queryKey: ['email-intake'] })
      onFinished(done)
    }

    if (!initial.linking || !initial.connectorId) {
      finish(initial)
      return
    }

    connectEmailIntakeMailbox(initial.connectorId, initial.workflowId)
      .then((linked) =>
        finish({
          ...initial,
          email: linked.mailbox.externalAccountEmail ?? undefined,
          linking: false,
          pushError: linked.pushEnabled ? null : linked.pushError,
          succeeded: true,
        }),
      )
      .catch((error: unknown) =>
        finish({
          ...initial,
          error:
            error instanceof Error
              ? error.message
              : t`Could not connect the mailbox.`,
          linking: false,
          succeeded: false,
        }),
      )
    // Runs once for the sign-in this page came back from.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <MailboxConnectedDialog
      result={result}
      onClose={() => {
        if (result?.linking) return
        clearMailIntakeDone()
        setResult(null)
      }}
      onTryAgain={() => {
        const provider = result?.provider
        clearMailIntakeDone()
        setResult(null)
        // Says which mailbox failed, so the open mailbox card reopens the guide on the same provider.
        window.dispatchEvent(
          new CustomEvent(MAIL_INTAKE_RETRY_EVENT, { detail: { provider } }),
        )
      }}
    />
  )
}
