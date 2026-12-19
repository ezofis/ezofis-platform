import { useLingui } from '@lingui/react/macro'
import cn from '@/utils/cn'
import type { ReceiptMatching } from './receiptMatching'
import useReceiptLabels from './useReceiptLabels'

interface Props {
  matching: ReceiptMatching
}

/** Billed and received quantity of each invoice line, and the receipts they come from. */
export default function ReceiptMatchReport({ matching }: Props) {
  const { t } = useLingui()
  const { lineLabel, resultLabel } = useReceiptLabels()
  const receipts = matching.receipts
    .map((r) => [r.receipt_number, r.receipt_date].filter(Boolean).join(' · '))
    .filter(Boolean)

  return (
    <div className='flex flex-col gap-4 text-xs'>
      <div className='flex flex-col gap-1 rounded-xl border border-[var(--gray-2)] bg-[var(--gray-2)]/50 p-3.5'>
        <span className='font-semibold text-[var(--gray-13)]'>
          {resultLabel(matching.status)}
        </span>
        {matching.reason && (
          <span className='text-[var(--gray-11)]'>{matching.reason}</span>
        )}
        {receipts.length > 0 && (
          <span className='text-[var(--gray-11)]'>
            {t`Goods receipts`}: {receipts.join(', ')}
          </span>
        )}
      </div>
      {matching.lines.length > 0 && (
        <div className='overflow-x-auto rounded-xl border border-[var(--gray-2)]'>
          <table className='w-full text-left'>
            <thead className='bg-[var(--gray-2)]/50 text-[var(--gray-11)]'>
              <tr>
                <th className='px-3.5 py-2 font-medium'>{t`Invoice line`}</th>
                <th className='px-3.5 py-2 text-right font-medium'>{t`Billed`}</th>
                <th className='px-3.5 py-2 text-right font-medium'>{t`Received`}</th>
                <th className='px-3.5 py-2 font-medium'>{t`Result`}</th>
              </tr>
            </thead>
            <tbody className='divide-y divide-[var(--gray-2)] text-[var(--gray-13)]'>
              {matching.lines.map((line, index) => {
                const lineNumber = line.line_no ?? index + 1
                const isGoods = line.status !== 'NOT_GOODS'
                const isShort = isGoods && line.status !== 'RECEIVED'
                return (
                  <tr key={lineNumber}>
                    <td className='px-3.5 py-2 font-medium'>
                      {line.description || t`Line ${lineNumber}`}
                    </td>
                    <td className='px-3.5 py-2 text-right tabular-nums'>
                      {line.billed ?? '-'}
                    </td>
                    <td className='px-3.5 py-2 text-right tabular-nums'>
                      {isGoods ? (line.received ?? '-') : '-'}
                    </td>
                    <td
                      className={cn(
                        'px-3.5 py-2',
                        isShort
                          ? 'font-semibold text-[var(--orange-9)]'
                          : 'text-[var(--gray-11)]',
                      )}
                    >
                      {lineLabel(line.status)}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
