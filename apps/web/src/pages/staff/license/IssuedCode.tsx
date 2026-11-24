import { useLingui } from '@lingui/react/macro'
import { downloadLicenseFile, type KeyEmail } from '@/api/v6/licenseCenter'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import showToast from '@/components/base/toast/showToast'

type Props = {
  code: string
  /** Whether the code went out by email to the customer's admin. */
  email?: KeyEmail | null
  keyId: string
  onClose: () => void
}

/** Shows a new activation code once. Only its hash is stored, so it cannot be shown again. */
const IssuedCode = ({ code, email, keyId, onClose }: Props) => {
  const { t } = useLingui()
  return (
    <div className='space-y-4 p-5'>
      <h3 className='text-15 font-semibold text-gray-13'>{t`Key ${keyId} issued`}</h3>
      <div className='flex items-center justify-between gap-3 rounded-lg border border-gray-4 bg-gray-2 px-4 py-3'>
        <span
          className='font-mono text-17 font-semibold tracking-wider text-gray-13'
          data-testid='activation-code'
        >
          {code}
        </span>
        <Button
          icon='lucide:copy'
          label={t`Copy`}
          size='sm'
          variant='outline'
          onClick={() => {
            void navigator.clipboard?.writeText(code)
            showToast({
              message: t`Activation code copied`,
              variant: 'success',
            })
          }}
        />
      </div>
      {email?.sentTo ? (
        <Alert
          text={t`Emailed to ${email.sentTo} with the License Certificate (PDF) and the .lic file. The code is shown only once; if it is lost, use "New code" in key history.`}
          variant='green'
        />
      ) : (
        <Alert
          variant={email?.error ? 'red' : 'primary'}
          text={
            email?.error
              ? t`Not emailed: ${email.error}`
              : t`Send this code to the customer's admin now. It is shown only once; if it is lost, use "New code" in key history.`
          }
        />
      )}
      <div className='flex justify-end gap-2'>
        <Button
          label={t`Download .lic`}
          variant='outline'
          onClick={() => void downloadLicenseFile(keyId)}
        />
        <Button label={t`Done`} onClick={onClose} />
      </div>
    </div>
  )
}

IssuedCode.displayName = 'IssuedCode'
export default IssuedCode
