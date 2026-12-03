import { useLingui } from '@lingui/react/macro'
import { useEffect, useRef, useState } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputPin from '@/components/base/inputs/InputPin'

const CODE_LENGTH = 6

type CodeEntryProps = {
  /** Optional link under the boxes, e.g. "Resend code". */
  extraAction?: React.ReactNode
  label: string
  /** Checks the code; returns an error message, or '' when it worked. */
  onCancel: () => void
  onSubmit: (code: string) => Promise<string>
}

/** Six code boxes that submit on their own once the last digit is in. */
const CodeEntry = ({
  extraAction,
  label,
  onCancel,
  onSubmit,
}: CodeEntryProps) => {
  const { t } = useLingui()
  const [code, setCode] = useState('')
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<null | string>(null)
  const submitted = useRef('')

  useEffect(() => {
    if (code.length !== CODE_LENGTH || submitted.current === code) return
    submitted.current = code
    setChecking(true)
    setError(null)
    void onSubmit(code).then((message) => {
      setChecking(false)
      if (message) {
        setError(message)
        setCode('')
        submitted.current = ''
      }
    })
  }, [code, onSubmit])

  return (
    <div className='flex flex-col items-center gap-3 py-1 text-center'>
      <div className='text-13 font-medium text-gray-13'>{label}</div>
      <div className='w-full max-w-[300px]'>
        <InputPin
          aria-label={t`6-digit code`}
          disabled={checking}
          error={Boolean(error)}
          length={CODE_LENGTH}
          value={code}
          autoFocus
          onChange={(v) => {
            setCode(v)
            // Clearing the boxes after a wrong code also calls onChange(''): keep that error showing.
            if (v) setError(null)
          }}
        />
      </div>
      <div className='-mt-1 flex min-h-5 items-center justify-center gap-1.5 text-12'>
        {checking ? (
          <>
            <Icon
              className='size-3.5 animate-spin text-gray-10'
              name='lucide:loader-circle'
            />
            <span className='text-gray-11'>{t`Checking the code…`}</span>
          </>
        ) : error ? (
          <span className='text-red-11'>{error}</span>
        ) : null}
      </div>
      <div className='flex items-center justify-center gap-2'>
        {extraAction}
        <Button
          color='gray'
          disabled={checking}
          label={t`Cancel`}
          size='sm'
          variant='outline'
          onClick={onCancel}
        />
      </div>
    </div>
  )
}

CodeEntry.displayName = 'CodeEntry'
export default CodeEntry
