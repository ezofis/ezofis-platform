import type { ReactNode } from 'react'
import Td from '@/components/base/table/Td'
import Th from '@/components/base/table/Th'

/*
 * The row-action column of the MCP tables (Revoke). It is as narrow as its button and pinned to the right edge, so the
 * button always ends 24px from the card edge, in line with a "Revoke all" in the card header, and stays in view when a
 * wide table scrolls sideways.
 */

export function McpActionTd({ children }: { children: ReactNode }) {
  return (
    <Td className='sticky right-0 w-px whitespace-nowrap'>
      <div className='flex justify-end'>{children}</div>
    </Td>
  )
}

export function McpActionTh() {
  return <Th className='sticky right-0 w-px' />
}
