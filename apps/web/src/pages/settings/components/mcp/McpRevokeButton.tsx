import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Button from '@/components/base/button/Button'

interface Props {
  /** Shown while asking, e.g. "Revoke this key? It stops working within a minute." */
  question: string
  busy?: boolean
  label?: string
  testId?: string
  onConfirm: () => void
}

/** A Revoke button that asks inline (no dialog) before it acts. */
export default function McpRevokeButton({
  busy,
  label,
  question,
  testId,
  onConfirm,
}: Props) {
  const { t } = useLingui()
  const [asking, setAsking] = useState(false)

  if (!asking)
    return (
      <Button
        color='red'
        data-testid={testId}
        disabled={busy}
        label={label ?? t`Revoke`}
        size='xs'
        variant='outline'
        onClick={() => setAsking(true)}
      />
    )

  return (
    <span className='inline-flex flex-wrap items-center justify-end gap-2 text-12 text-gray-11'>
      <span>{question}</span>
      <Button
        color='red'
        data-testid={testId ? `${testId}-confirm` : undefined}
        label={t`Yes, revoke`}
        loading={busy}
        size='xs'
        onClick={() => {
          setAsking(false)
          onConfirm()
        }}
      />
      <Button
        color='gray'
        label={t`Cancel`}
        size='xs'
        variant='ghost'
        onClick={() => setAsking(false)}
      />
    </span>
  )
}
