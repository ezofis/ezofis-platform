import { useLingui } from '@lingui/react/macro'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import Divider from '@/components/base/Divider'
import showToast from '@/components/base/toast/showToast'
import { AnimateFadeIn, AnimateSlideUp } from '@/components/common/animations'
import {
  openApOAuthAuthorize,
  useApOAuthResult,
} from '@/pages/dashboard/workflows/accounts-payable/utils/oauthAuthorize'
import authUserStore from '@/stores/authUserStore'
import setupStore from '../../../../../stores/useSetupStore'
import { StepFooter, StepLayout } from '../components/StepLayout'
import ImapSettings from './components/ImapSettings'
import MailDeliverySettings from './components/MailDeliverySettings'
import ProviderSettings from './components/ProviderSettings'

/**
 * The setup connects Gmail / Outlook through EZOFIS only: the "Connect directly / Via WatchFox" choice is hidden. A
 * WatchFox mailbox is only for the one workflow it is connected to, while the EZOFIS mailbox becomes every Gmail /
 * Outlook workflow's default. WatchFox stays in the workflow's email node. Set to true to offer it here again.
 */
const OFFER_WATCHFOX_IN_SETUP = false

const StepOne = () => {
  const { t } = useLingui()
  const setStep = setupStore((state) => state.setStep)
  const emailSettings = setupStore((state) => state.emailSettings)
  const setEmailSettings = setupStore((state) => state.setEmailSettings)
  const session = authUserStore((state) => state.session)

  // Back from the Gmail / Outlook sign-in (same tab, see openApOAuthAuthorize). /auth already turned on
  // Gmail push for the new connection.
  useApOAuthResult('AP_EMAIL', (result) => {
    const current = setupStore.getState().emailSettings
    if (!result.succeeded || !result.connectorId) {
      setEmailSettings({ ...current, isConnected: false, isConnecting: false })
      showToast({
        autoClose: 6000,
        message: t`Unable to connect ${providerLabel} at the moment. You can get started with Quick Drop and connect ${providerLabel} later in settings.`,
        variant: 'info',
      })
      return
    }
    const connectedEmail =
      result.externalAccountEmail || session?.email || current.email || ''
    setEmailSettings({
      ...current,
      account: connectedEmail || result.connectorName || '',
      connectorId: result.connectorId,
      email: connectedEmail,
      isConnected: true,
      isConnecting: false,
    })
  })

  const handleConnect = async () => {
    setEmailSettings({
      ...emailSettings,
      isConnecting: true,
    })

    const { error } = await openApOAuthAuthorize(
      emailSettings.provider,
      'AP_EMAIL',
    )
    if (error) {
      console.error(error)
      // Not shown as an error: an info toast points to Quick Drop as another way to start.
      showToast({
        autoClose: 6000,
        message: t`Unable to connect ${providerLabel} at the moment. You can get started with Quick Drop and connect ${providerLabel} later in settings.`,
        variant: 'info',
      })
      setEmailSettings({
        ...emailSettings,
        isConnecting: false,
      })
    }
  }

  const isMailProvider =
    emailSettings.provider === 'gmail' || emailSettings.provider === 'outlook'
  const viaWatchFox =
    OFFER_WATCHFOX_IN_SETUP &&
    isMailProvider &&
    emailSettings.via === 'watchfox'

  const providerLabel = emailSettings.provider
    ? emailSettings.provider.charAt(0).toUpperCase() +
      emailSettings.provider.slice(1)
    : ''

  return (
    <StepLayout
      description={t`Pick how you'll import invoices to get started. You can change this later in settings.`}
      title={t`Let's set up your AP workflow`}
      footer={
        <StepFooter align='end'>
          {emailSettings.isConnected || viaWatchFox ? (
            <Button
              disabled={!emailSettings.isConnected}
              key='continue-button'
              label={t`Continue`}
              suffixIcon='tabler:arrow-right'
              onClick={() => setStep(1)}
            />
          ) : (
            <div className='flex items-center gap-3'>
              {emailSettings.isConnecting && (
                <Button
                  color='gray'
                  label={t`Cancel`}
                  variant='outline'
                  onClick={() =>
                    setEmailSettings({ ...emailSettings, isConnecting: false })
                  }
                />
              )}
              <Button
                disabled={!emailSettings.provider}
                icon='lucide:plug'
                key='connect-button'
                loading={emailSettings.isConnecting}
                label={
                  emailSettings.provider
                    ? t`Connect ${providerLabel}`
                    : t`Select an integration`
                }
                onClick={handleConnect}
              />
            </div>
          )}
        </StepFooter>
      }
    >
      <AnimateFadeIn delay={0.3}>
        <ProviderSettings />
      </AnimateFadeIn>

      {OFFER_WATCHFOX_IN_SETUP && isMailProvider && (
        <AnimateFadeIn delay={0.35}>
          <MailDeliverySettings />
        </AnimateFadeIn>
      )}

      {emailSettings.provider === 'Custom' && (
        <AnimateFadeIn delay={0.4}>
          <>
            <Divider />
            <ImapSettings />
          </>
        </AnimateFadeIn>
      )}

      {emailSettings.provider === 'DIRECT_UPLOAD' && (
        <AnimateSlideUp delay={0.4}>
          <Alert
            text={t`Quick Drop selected. You'll be able to upload your first invoices once your setup is complete.`}
            variant='green'
          />
        </AnimateSlideUp>
      )}

      {emailSettings.provider === 'gmail' &&
        !emailSettings.isConnected &&
        !viaWatchFox && (
          <AnimateSlideUp delay={0.4}>
            <Alert
              text={t`Gmail selected. Click Connect Gmail to link your account.`}
              variant='primary'
            />
          </AnimateSlideUp>
        )}

      {emailSettings.provider === 'outlook' &&
        !emailSettings.isConnected &&
        !viaWatchFox && (
          <AnimateSlideUp delay={0.4}>
            <Alert
              text={t`Outlook selected. Click Connect Outlook to link your account.`}
              variant='primary'
            />
          </AnimateSlideUp>
        )}

      {viaWatchFox && (
        <AnimateSlideUp delay={0.4}>
          <Alert
            variant={emailSettings.isConnected ? 'green' : 'primary'}
            text={
              emailSettings.isConnected
                ? t`WatchFox selected. You'll sign in to ${providerLabel} through WatchFox right after you activate the workflow.`
                : t`Pick at least one email type for WatchFox to forward.`
            }
          />
        </AnimateSlideUp>
      )}

      {emailSettings.isConnected &&
        !viaWatchFox &&
        emailSettings.provider !== 'DIRECT_UPLOAD' && (
          <AnimateSlideUp delay={0.4}>
            <Alert
              text={t`Invoice emails will be read from this inbox and sent for processing automatically.`}
              variant='green'
            />
          </AnimateSlideUp>
        )}
    </StepLayout>
  )
}

StepOne.displayName = 'StepOne'
export default StepOne
