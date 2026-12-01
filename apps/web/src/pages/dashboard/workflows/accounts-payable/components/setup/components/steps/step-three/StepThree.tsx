import { useLingui } from '@lingui/react/macro'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import showToast from '@/components/base/toast/showToast'
import { AnimateFadeIn, AnimateSlideUp } from '@/components/common/animations'
import setupStore from '@/pages/dashboard/workflows/accounts-payable/stores/useSetupStore'
import {
  openApOAuthAuthorize,
  useApOAuthResult,
} from '@/pages/dashboard/workflows/accounts-payable/utils/oauthAuthorize'
import authUserStore from '@/stores/authUserStore'
import { StepFooter, StepLayout } from '../components/StepLayout'
import StorageSystem from './components/StorageSystem'

const StepThree = () => {
  const { t } = useLingui()
  const setStep = setupStore((state) => state.setStep)
  const storageSettings = setupStore((state) => state.storageSettings)
  const setStorageSettings = setupStore((state) => state.setStorageSettings)
  const session = authUserStore((state) => state.session)

  // Back from the OneDrive / Google Drive / GCP sign-in (same tab, see openApOAuthAuthorize).
  useApOAuthResult('AP_STORAGE', (result) => {
    const current = setupStore.getState().storageSettings
    if (!result.succeeded || !result.connectorId) {
      setStorageSettings({
        ...current,
        isConnected: false,
        isConnecting: false,
      })
      showToast({
        message:
          result.error ||
          t`We couldn't connect ${current.system}. Please try again.`,
        variant: 'error',
      })
      return
    }
    setStorageSettings({
      ...current,
      account:
        result.externalAccountEmail ||
        result.connectorName ||
        session?.email ||
        '',
      connectorId: result.connectorId,
      isConnected: true,
      isConnecting: false,
    })
  })

  const handleConnect = async () => {
    setStorageSettings({
      ...storageSettings,
      isConnecting: true,
    })

    const { error } = await openApOAuthAuthorize(
      storageSettings.system,
      'AP_STORAGE',
    )
    if (error) {
      console.error(error)
      showToast({
        message: t`We couldn't start the ${storageSettings.system} sign-in. Please try again.`,
        variant: 'error',
      })
      setStorageSettings({
        ...storageSettings,
        isConnecting: false,
      })
    }
  }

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
          {storageSettings.system &&
          storageSettings.system !== 'Included storage' &&
          !storageSettings.isConnected ? (
            <div className='flex items-center gap-3'>
              {storageSettings.isConnecting && (
                <Button
                  color='gray'
                  label={t`Cancel`}
                  variant='outline'
                  onClick={() =>
                    setStorageSettings({
                      ...storageSettings,
                      isConnecting: false,
                    })
                  }
                />
              )}
              <Button
                icon='lucide:plug'
                label={t`Connect ${storageSettings.system}`}
                loading={storageSettings.isConnecting}
                onClick={handleConnect}
              />
            </div>
          ) : (
            <Button
              label={t`Continue`}
              suffixIcon='tabler:arrow-right'
              disabled={
                !(
                  storageSettings.system === 'Included storage' ||
                  storageSettings.isConnected
                )
              }
              onClick={() => setStep(3)}
            />
          )}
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
