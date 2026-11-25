import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import workflowsApiV6 from '@/api/v6/workflows'

// "Approval Signature" under the request form: one card per signed action,
// showing the sign, then stage, action, who acted and when (as in V5).

interface Props {
  instanceId?: number | string
  workflowId?: number | string
}

const formatDate = (value: string) => {
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  const day = String(d.getDate()).padStart(2, '0')
  const month = d.toLocaleString('en-US', { month: 'short' })
  const time = d.toLocaleString('en-US', {
    hour: '2-digit',
    hour12: true,
    minute: '2-digit',
  })
  return `${day}-${month}-${d.getFullYear()} ${time}`
}

const isNegative = (action: string) =>
  /reject|return|cancel|decline|deny/i.test(action)

const ApprovalSignatures = ({ instanceId, workflowId }: Props) => {
  const { t } = useLingui()
  const enabled = Boolean(workflowId && instanceId)
  const { data: signatures = [] } = useQuery({
    enabled,
    queryKey: ['action-signatures', String(workflowId), String(instanceId)],
    retry: false,
    queryFn: () => workflowsApiV6.getActionSignatures(workflowId!, instanceId!),
  })

  if (!enabled || signatures.length === 0) return null

  return (
    <section className='animate-in fade-in rounded-xl border border-gray-3 bg-surface-primary p-5 duration-300'>
      <h3 className='border-b border-gray-3 pb-3 text-15 font-semibold text-gray-13'>
        {t`Approval Signature`}
      </h3>
      <div className='flex flex-wrap gap-x-10 gap-y-6 pt-4'>
        {signatures.map((sig) => {
          const action = sig.action || ''
          return (
            <div
              className='flex w-56 flex-col items-center gap-0.5 text-center'
              key={sig.id}
            >
              <div className='flex h-24 w-full items-center justify-center'>
                <img
                  alt={t`Signature`}
                  className='max-h-24 max-w-full object-contain'
                  src={sig.imageDataUrl}
                />
              </div>
              {sig.stage && (
                <span className='mt-1 text-13 font-semibold text-gray-13'>
                  {sig.stage}
                </span>
              )}
              {action && (
                <span
                  className={`text-13 font-semibold ${
                    isNegative(action) ? 'text-red-9' : 'text-green-9'
                  }`}
                >
                  {action}
                </span>
              )}
              <span className='max-w-full truncate text-13 text-gray-12'>
                {sig.signedByEmail || sig.signedByName || ''}
              </span>
              <span className='text-12 text-gray-10'>
                {formatDate(sig.signedAtUtc)}
              </span>
            </div>
          )
        })}
      </div>
    </section>
  )
}

export default ApprovalSignatures
