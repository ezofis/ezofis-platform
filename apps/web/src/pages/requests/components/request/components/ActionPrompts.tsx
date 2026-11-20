import { useLingui } from '@lingui/react/macro'
import { useEffect, useMemo, useRef, useState } from 'react'
import SignatureCanvas from 'react-signature-canvas'
import workflowsApiV6 from '@/api/v6/workflows'
import Button from '@/components/base/button/Button'
import InputPassword from '@/components/base/inputs/password/InputPassword'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import Modal from '@/components/base/Modal'

// What a connection (workflow builder → Connections & routing) asks for before
// its action runs. Same order as V5: Password → Remarks → Confirm → Signature.
export interface ActionPromptNeeds {
  confirm: boolean
  password: boolean
  remarks: boolean
  signature: boolean
}

export interface ActionPromptResult {
  remarks: string
  signatureDataUrl: string
}

type Step = keyof ActionPromptNeeds

const STEP_ORDER: Step[] = ['password', 'remarks', 'confirm', 'signature']

export const getActionPromptNeeds = (rule: any): ActionPromptNeeds => ({
  confirm: !!rule?.confirm,
  password: !!rule?.passwordAccess,
  remarks: !!rule?.remarks,
  signature: !!rule?.signature,
})

export const hasActionPrompts = (needs: ActionPromptNeeds) =>
  STEP_ORDER.some((step) => needs[step])

interface Props {
  action: string
  needs: ActionPromptNeeds
  opened: boolean
  onCancel: () => void
  onComplete: (result: ActionPromptResult) => void
}

const ActionPrompts = ({
  action,
  needs,
  opened,
  onCancel,
  onComplete,
}: Props) => {
  const { t } = useLingui()
  const steps = useMemo(() => STEP_ORDER.filter((step) => needs[step]), [needs])
  const [index, setIndex] = useState(0)
  const [password, setPassword] = useState('')
  const [remarks, setRemarks] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [signatureDataUrl, setSignatureDataUrl] = useState('')
  const padRef = useRef<SignatureCanvas | null>(null)

  useEffect(() => {
    if (!opened) return
    setIndex(0)
    setPassword('')
    setRemarks('')
    setError('')
    setSignatureDataUrl('')
  }, [opened])

  const step = steps[index]

  const next = (result?: Partial<ActionPromptResult>) => {
    setError('')
    const finalRemarks = result?.remarks ?? remarks
    const finalSignature = result?.signatureDataUrl ?? signatureDataUrl
    if (index + 1 < steps.length) {
      setIndex(index + 1)
      return
    }
    onComplete({
      remarks: finalRemarks.trim(),
      signatureDataUrl: finalSignature,
    })
  }

  const onContinue = async () => {
    if (step === 'password') {
      if (!password) {
        setError(t`Enter your password.`)
        return
      }
      setBusy(true)
      const { data, error: apiError } =
        await workflowsApiV6.verifyActionPassword(password)
      setBusy(false)
      if (apiError || !data?.valid) {
        setError(apiError || t`That password is not correct.`)
        return
      }
      next()
      return
    }
    if (step === 'remarks') {
      if (!remarks.trim()) {
        setError(t`Enter your remarks to continue.`)
        return
      }
      next({ remarks })
      return
    }
    if (step === 'signature') {
      const pad = padRef.current
      if (!pad || pad.isEmpty()) {
        setError(t`Draw your signature to continue.`)
        return
      }
      const url = pad.getCanvas().toDataURL('image/png')
      setSignatureDataUrl(url)
      next({ signatureDataUrl: url })
      return
    }
    next()
  }

  const titles: Record<Step, string> = {
    confirm: t`Confirm "${action}"`,
    password: t`Enter your password to ${action}`,
    remarks: t`Remarks for "${action}"`,
    signature: t`Sign to ${action}`,
  }

  return (
    <Modal opened={opened && !!step} width={480} onClose={onCancel}>
      <div className='flex flex-col gap-4 p-5'>
        <div className='flex items-center justify-between'>
          <h3 className='text-15 font-semibold text-gray-13'>
            {step ? titles[step] : ''}
          </h3>
          {steps.length > 1 && (
            <span className='text-12 text-gray-10'>
              {t`Step ${index + 1} of ${steps.length}`}
            </span>
          )}
        </div>

        {step === 'password' && (
          <InputPassword
            autoComplete='current-password'
            error={error}
            label={t`Password`}
            value={password}
            onChange={setPassword}
            onKeyDown={(e: any) => e.key === 'Enter' && void onContinue()}
          />
        )}
        {step === 'remarks' && (
          <InputTextarea
            error={error}
            label={t`Remarks`}
            minRows={4}
            placeholder={t`Why are you taking this action?`}
            value={remarks}
            autosize
            onChange={setRemarks}
          />
        )}
        {step === 'confirm' && (
          <p className='text-13 text-gray-12'>
            {t`Are you sure you want to ${action} this request?`}
          </p>
        )}
        {step === 'signature' && (
          <div className='flex flex-col gap-2'>
            <div className='rounded-lg border border-gray-4 bg-surface'>
              <SignatureCanvas
                ref={padRef}
                canvasProps={{ className: 'h-40 w-full rounded-lg' }}
                penColor='#1a1a1a'
              />
            </div>
            <div className='flex items-center justify-between'>
              <span className='text-12 text-red-9'>{error}</span>
              <Button
                label={t`Clear`}
                size='sm'
                variant='ghost'
                onClick={() => padRef.current?.clear()}
              />
            </div>
          </div>
        )}

        <div className='flex justify-end gap-2'>
          <Button label={t`Cancel`} variant='outline' onClick={onCancel} />
          <Button
            label={
              index + 1 < steps.length ? t`Continue` : t`Confirm and ${action}`
            }
            loading={busy}
            onClick={() => void onContinue()}
          />
        </div>
      </div>
    </Modal>
  )
}

export default ActionPrompts
