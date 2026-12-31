import { useLingui } from '@lingui/react/macro'
import { useNodes } from '@xyflow/react'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import useWorkflowStore from '../../../stores/useWorkflowStore'
import { getStepKind } from '../../../utils/stepIssues'

/**
 * Start step, Email tab: the mailboxes that start requests in this workflow.
 * Each one is an Email step on the canvas with its own settings (which
 * emails, what goes into the form), so this lists them and opens them.
 */
export default function StartEmailCard() {
  const { t } = useLingui()
  const nodes = useNodes()
  const emailSteps = nodes.filter(
    (n) => getStepKind((n.data || {}) as Record<string, unknown>) === 'email',
  )

  if (!emailSteps.length)
    return (
      <div className='flex flex-col gap-2 rounded-lg border border-dashed border-gray-4 p-4'>
        <span className='text-13 font-medium text-gray-13'>
          {t`No mailbox starts this workflow yet`}
        </span>
        <span className='text-12 text-gray-10'>
          {t`To start requests from email, add an Email step (Gmail or Outlook) with + on the canvas and connect its mailbox. Its settings say which emails start a request and what goes into the form.`}
        </span>
      </div>
    )

  return (
    <div className='flex flex-col gap-2'>
      {emailSteps.map((n) => {
        const data = (n.data || {}) as Record<string, unknown>
        const account = String(
          data.externalAccountEmail ||
            data.account ||
            data.connectionLabel ||
            '',
        )
        const label = String(data.label || t`Email intake`)
        return (
          <div
            className='flex items-center gap-3 rounded-lg border border-gray-3 p-3 transition-colors hover:border-primary-6'
            key={n.id}
          >
            <Icon
              className='size-4 shrink-0 text-primary-9'
              name='lucide:mail'
            />
            <div className='flex min-w-0 flex-1 flex-col'>
              <span className='truncate text-13 font-medium text-gray-13'>
                {label}
              </span>
              <span className='truncate text-12 text-gray-10'>
                {account || t`No mailbox connected yet`}
              </span>
            </div>
            {account ? (
              <Badge color='green' label={t`Connected`} />
            ) : (
              <Badge color='orange' label={t`To fix`} />
            )}
            <Button
              color='gray'
              size='xs'
              variant='outline'
              onClick={() => useWorkflowStore.getState().selectNode(n)}
            >
              {t`Open`}
            </Button>
          </div>
        )
      })}
      <p className='text-12 text-gray-10'>
        {t`Open a mailbox to set which emails start a request and which parts of the email fill which form fields.`}
      </p>
    </div>
  )
}
