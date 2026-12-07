import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import { PreviewCard } from './SamplePreviews'

/**
 * AI agent part of the design with no backend yet: tool permissions. Sample data, shown only while the
 * preview switch is on; nothing here is saved or sent.
 */

/** "Tool permissions": what the agent may do without asking. */
export function ToolPermissionsPreview() {
  const { t } = useLingui()
  const rows = [
    {
      hint: t`Look things up in tables, forms and documents.`,
      id: 'read',
      label: t`Read data`,
    },
    {
      hint: t`Add or change rows in EZOFIS tables.`,
      id: 'write',
      label: t`Change table data`,
    },
    {
      hint: t`Call web services and connected apps.`,
      id: 'web',
      label: t`Call outside services`,
    },
    {
      hint: t`Send emails or messages on its own.`,
      id: 'send',
      label: t`Send messages`,
    },
  ]
  const [on, setOn] = useState<Record<string, boolean>>({
    read: true,
    send: false,
    web: true,
    write: false,
  })
  return (
    <PreviewCard
      description={t`What every agent in your company may do on its own.`}
      icon='lucide:shield'
      title={t`Tool permissions · All agents`}
    >
      <div className='flex flex-col divide-y divide-gray-3'>
        {rows.map((r) => (
          <div className='flex items-center gap-3 py-2' key={r.id}>
            <span className='flex min-w-0 flex-1 flex-col'>
              <span className='text-13 font-medium text-gray-13'>
                {r.label}
              </span>
              <span className='text-12 text-gray-10'>{r.hint}</span>
            </span>
            <InputSwitch
              aria-label={r.label}
              checked={on[r.id]}
              onChange={(v) => setOn((o) => ({ ...o, [r.id]: v }))}
            />
          </div>
        ))}
      </div>
    </PreviewCard>
  )
}
