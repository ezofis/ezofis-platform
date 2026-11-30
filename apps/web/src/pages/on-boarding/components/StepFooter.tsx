import type { NavigateOptions } from '@tanstack/react-router'
import { useNavigate } from '@tanstack/react-router'
import Button from '@/components/base/button/Button'
import { resolveAuthPath, useIsWhiteLabel } from '@/utils/whiteLabel'
import onBoardingStore, { FIRST_STEP } from '../stores/onBoardingStore'

interface Props {
  disabled?: boolean
  loading?: boolean
  onNext?: () => Promise<void> | void
}

const StepFooter = ({ disabled, loading, onNext }: Props) => {
  const navigate = useNavigate()
  const step = onBoardingStore((state) => state.step)
  const isWhiteLabel = useIsWhiteLabel()
  const storeBack = onBoardingStore((state) => state.back)
  // From the first question, Back returns to the Complete setup page, where every detail can be changed.
  const back = () =>
    step === FIRST_STEP
      ? navigate({
          to: resolveAuthPath(
            '/account-creation',
            isWhiteLabel,
          ) as NavigateOptions['to'],
        })
      : storeBack()
  const next = onBoardingStore((state) => state.next)
  const totalSteps = onBoardingStore((state) => state.totalSteps)

  const handleNext = async () => {
    if (onNext) {
      await onNext()
      return
    }
    next()
  }

  return (
    <div className='flex items-center justify-end gap-2'>
      {step > 0 && (
        <Button
          color='gray'
          icon='lucide:arrow-left'
          label='Back'
          variant='outline'
          onClick={back}
        />
      )}
      <div className='flex-1' />

      {step < totalSteps && (
        <Button
          color='gray'
          label='Skip'
          variant='ghost'
          onClick={handleNext}
        />
      )}
      <Button
        disabled={disabled}
        label={step === totalSteps ? "Let's go" : 'Continue'}
        loading={loading}
        suffixIcon='lucide:arrow-right'
        onClick={handleNext}
      />
    </div>
  )
}

StepFooter.displayName = 'StepFooter'
export default StepFooter
