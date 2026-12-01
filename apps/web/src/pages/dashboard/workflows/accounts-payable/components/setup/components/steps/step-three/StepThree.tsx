import { useLingui } from '@lingui/react/macro'
import { useEffect } from 'react'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import { AnimateFadeIn, AnimateSlideUp } from '@/components/common/animations'
import { clearApSetupSnapshot } from '@/pages/dashboard/workflows/accounts-payable/stores/apSetupOAuthSnapshot'
import setupStore from '@/pages/dashboard/workflows/accounts-payable/stores/useSetupStore'
import { StepFooter, StepLayout } from '../components/StepLayout'
import StorageSystem from './components/StorageSystem'

const StepThree = () => {
  const { t } = useLingui()
  const setStep = setupStore((state) => state.setStep)
  const storageSettings = setupStore((state) => state.storageSettings)

  // Back from a storage sign-in: the store already started from the saved wizard state, and the storage
  // panel reads the sign-in result. Clear the saved state so a later reload starts the setup normally.
  useEffect(() => {
    clearApSetupSnapshot()
  }, [])

  const isReady =
    storageSettings.system === 'Included storage' || storageSettings.isConnected

  return (
    <StepLayout
      description={t`Choose where to store your invoice documents. Data is securely encrypted and accessible 24/7.`}
      title={t`Select Storage`}
      footer={
        <StepFooter>
          <Button
            color='gray'
            icon='lucide:arrow-left'
            label={t`Back`}
            variant='outline'
            onClick={() => setStep(1)}
          />
          <Button
            disabled={!isReady}
            label={t`Continue`}
            suffixIcon='tabler:arrow-right'
            onClick={() => setStep(3)}
          />
        </StepFooter>
      }
    >
      <AnimateFadeIn delay={0.3}>
        <StorageSystem />
      </AnimateFadeIn>

      {storageSettings.system === 'Included storage' && (
        <AnimateSlideUp delay={0.4}>
          <Alert
            text={t`Storage selected. Documents will be saved here once you begin processing.`}
            variant='green'
          />
        </AnimateSlideUp>
      )}

      {storageSettings.isConnected &&
        storageSettings.system &&
        storageSettings.system !== 'Included storage' && (
          <AnimateSlideUp delay={0.4}>
            <Alert
              text={t`Your ${storageSettings.system} account is connected. Invoice documents will be saved here during processing.`}
              variant='green'
            />
          </AnimateSlideUp>
        )}
    </StepLayout>
  )
}

StepThree.displayName = 'StepThree'
export default StepThree
