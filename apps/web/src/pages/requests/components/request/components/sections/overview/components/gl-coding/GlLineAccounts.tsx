import { useLingui } from '@lingui/react/macro'
import type { GlLine } from './glLines'

interface Props {
  lines: GlLine[]
}

/** The GL account of each invoice line. A line without one is for a person to code. */
export default function GlLineAccounts({ lines }: Props) {
  const { t } = useLingui()

  return (
    <div className='flex flex-col gap-3'>
      <h4 className='text-xs font-semibold text-[var(--gray-12)]'>
        {t`GL account per line`}
      </h4>
      <ul className='divide-y divide-[var(--gray-2)] rounded-xl border border-[var(--gray-2)] bg-[var(--gray-2)]/50 px-3.5 text-xs'>
        {lines.map((line, index) => {
          const lineNumber = line.line_no ?? index + 1
          return (
            <li
              className='flex items-start justify-between gap-4 py-2.5'
              key={lineNumber}
            >
              <div className='min-w-0'>
                <div className='font-medium text-[var(--gray-13)]'>
                  {line.description || t`Line ${lineNumber}`}
                </div>
                {line.gl_account && line.reason && (
                  <div className='mt-0.5 text-[var(--gray-11)]'>
                    {line.reason}
                  </div>
                )}
              </div>
              <div className='max-w-[50%] shrink-0 text-right'>
                {line.gl_account ? (
                  <>
                    <div className='font-semibold text-[var(--gray-13)]'>
                      {line.gl_account}
                    </div>
                    {line.gl_name && (
                      <div className='mt-0.5 text-[var(--gray-11)]'>
                        {line.gl_name}
                      </div>
                    )}
                  </>
                ) : (
                  <span className='font-medium text-[var(--gray-11)]'>
                    {t`No account found, choose one`}
                  </span>
                )}
              </div>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
