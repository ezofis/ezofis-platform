import { useLingui } from '@lingui/react/macro'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import showToast from '@/components/base/toast/showToast'
import { AnimateFadeIn, AnimateSlideUp } from '@/components/common/animations'
import useSandboxStore from '@/features/sandbox/useSandboxStore'
import setupStore from '@/pages/dashboard/workflows/accounts-payable/stores/useSetupStore'
import {
  openApOAuthAuthorize,
  useApOAuthResult,
} from '@/pages/dashboard/workflows/accounts-payable/utils/oauthAuthorize'
import { LINE_ITEM_TEMPLATE_COLUMNS } from '@/pages/requests/components/request/components/newrequest/poFlow/utils/lineItemSchema'
import { SYSTEM_TEMPLATE_COLUMNS } from '@/pages/requests/components/request/components/newrequest/poFlow/utils/templateSchema'
import authUserStore from '@/stores/authUserStore'
import { StepFooter, StepLayout } from '../components/StepLayout'
import ErpSystem from './components/ErpSystem'

const OAUTH_ERP_SYSTEMS = ['QuickBooks'] as const

const StepTwo = () => {
  const { t } = useLingui()
  const setStep = setupStore((state) => state.setStep)
  const erpSettings = setupStore((state) => state.erpSettings)
  const setErpSettings = setupStore((state) => state.setErpSettings)
  const session = authUserStore((state) => state.session)
  // The customer may not have the PO master file at setup time: they can skip it and import it later from the PO master
  // entries page (an invoice upload then points them there). The App skips from the footer, the Sandbox from its own
  // "Skip for now" card next to demo data and upload, and can load the demo data later from New Request.
  const inSandbox = useSandboxStore(
    (state) => state.status?.environment === 'sandbox',
  )

  const isOAuthErp =
    erpSettings.system &&
    OAUTH_ERP_SYSTEMS.includes(
      erpSettings.system as (typeof OAUTH_ERP_SYSTEMS)[number],
    )

  // Back from the QuickBooks sign-in (same tab, see openApOAuthAuthorize).
  useApOAuthResult('AP_ERP', (result) => {
    const current = setupStore.getState().erpSettings
    if (!result.succeeded || !result.connectorId) {
      setErpSettings({ ...current, isConnected: false, isConnecting: false })
      showToast({
        message:
          result.error ||
          t`We couldn't connect ${current.system}. Please try again.`,
        variant: 'error',
      })
      return
    }
    setErpSettings({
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
    setErpSettings({
      ...erpSettings,
      isConnecting: true,
    })

    const { error } = await openApOAuthAuthorize(erpSettings.system, 'AP_ERP')
    if (error) {
      console.error(error)
      showToast({
        message: t`We couldn't start the ${erpSettings.system} sign-in. Please try again.`,
        variant: 'error',
      })
      setErpSettings({
        ...erpSettings,
        isConnecting: false,
      })
    }
  }

  const requiredHeaderColumns = SYSTEM_TEMPLATE_COLUMNS.filter(
    (c) => c.required,
  )
  const isHeaderMappingComplete =
    requiredHeaderColumns.length > 0 &&
    requiredHeaderColumns.every(
      (col) =>
        !!erpSettings.mapping?.[col.key] &&
        erpSettings.mapping[col.key] !== 'Skip to Import',
    )

  const hasLineItems =
    erpSettings.lineItemHeaders && erpSettings.lineItemHeaders.length > 0
  const requiredLineItemColumns = LINE_ITEM_TEMPLATE_COLUMNS.filter(
    (c) => c.required,
  )

  const isLineItemMappingComplete =
    !hasLineItems ||
    (requiredLineItemColumns.length > 0 &&
      requiredLineItemColumns.every(
        (col) =>
          !!erpSettings.lineItemMapping?.[col.key] &&
          erpSettings.lineItemMapping[col.key] !== 'Skip to Import',
      ))

  const isMappingComplete = isHeaderMappingComplete && isLineItemMappingComplete

  // Required fields that are not mapped yet: Continue stays off until they are, so say which ones.
  const isMapped = (value?: string) => !!value && value !== 'Skip to Import'
  const unmappedFields = [
    ...requiredHeaderColumns
      .filter((col) => !isMapped(erpSettings.mapping?.[col.key]))
      .map((col) => col.key.trim()),
    ...(hasLineItems
      ? requiredLineItemColumns
          .filter((col) => !isMapped(erpSettings.lineItemMapping?.[col.key]))
          .map((col) => {
            const field = col.key.trim()
            return t`${field} (line items)`
          })
      : []),
  ]
  const missingFields = unmappedFields.join(', ')

  const isPoMasterSkipped =
    Boolean(erpSettings.skipPoMaster) && !erpSettings.templateUploaded
  const canSkipPoMaster =
    !inSandbox &&
    !isOAuthErp &&
    !isPoMasterSkipped &&
    !erpSettings.isConnected &&
    !erpSettings.templateUploaded &&
    !erpSettings.isParsingTemplate
  // QuickBooks picked in the App: a clear way back to the PO master file (upload it, or skip and import it later).
  const canUseFileInstead = !inSandbox && Boolean(isOAuthErp)
  const useFileInstead = () => {
    setErpSettings({
      ...erpSettings,
      account: '',
      connectorId: '',
      importMethod: 'upload',
      isConnected: false,
      isConnecting: false,
      skipPoMaster: false,
      system: 'FILE_BASED_IMPORT',
      wantsFileBasedImport: true,
    })
  }
  const skipPoMaster = () => {
    setErpSettings({
      ...erpSettings,
      importMethod: 'upload',
      isConnected: false,
      isConnecting: false,
      skipPoMaster: true,
      system: 'FILE_BASED_IMPORT',
      wantsFileBasedImport: true,
    })
    setStep(2)
  }

  const canContinue =
    isPoMasterSkipped ||
    erpSettings.system === 'PREDEFINED' ||
    (erpSettings.system === 'FILE_BASED_IMPORT' &&
      erpSettings.templateUploaded &&
      isMappingComplete) ||
    (erpSettings.isConnected &&
      erpSettings.system !== 'FILE_BASED_IMPORT' &&
      erpSettings.system !== 'PREDEFINED')

  const showConnect = Boolean(isOAuthErp && !erpSettings.isConnected)

  const selectionAlert = (() => {
    if (erpSettings.system === 'PREDEFINED') {
      return {
        text: t`Demo data selected. This data will be used for invoice processing.`,
        variant: 'green' as const,
      }
    }
    if (isPoMasterSkipped && inSandbox) {
      return {
        text: t`PO master data skipped. The workflow is created without data. Add demo data or your own file later from New Request or the PO master data page.`,
        variant: 'primary' as const,
      }
    }
    if (isPoMasterSkipped) {
      return {
        text: t`PO master import skipped. You can import it later from the PO master data page. Invoices are matched to purchase orders once it is added.`,
        variant: 'primary' as const,
      }
    }
    if (
      erpSettings.system === 'FILE_BASED_IMPORT' &&
      !erpSettings.templateUploaded &&
      !erpSettings.isParsingTemplate
    ) {
      // In the App the hint under the upload area already says the file can be skipped.
      if (canSkipPoMaster) return null
      return {
        text: t`A PO master file is required to continue. Upload your CSV or Excel file above.`,
        variant: 'primary' as const,
      }
    }
    if (isOAuthErp && !erpSettings.isConnected) {
      return {
        text: t`${erpSettings.system} selected. Click Connect ${erpSettings.system} to link your account.`,
        variant: 'primary' as const,
      }
    }
    return null
  })()

  return (
    <StepLayout
      description={t`ERP data will be used to validate incoming invoices to match with PO information and supplier data.`}
      title={t`Connect your accounting software`}
      footer={
        <StepFooter>
          <Button
            color='gray'
            icon='lucide:arrow-left'
            label={t`Back`}
            variant='outline'
            onClick={() => setStep(0)}
          />
          {showConnect ? (
            <div className='flex items-center gap-3'>
              {erpSettings.isConnecting && (
                <Button
                  color='gray'
                  label={t`Cancel`}
                  variant='outline'
                  onClick={() =>
                    setErpSettings({ ...erpSettings, isConnecting: false })
                  }
                />
              )}
              {canUseFileInstead && (
                <Button
                  color='gray'
                  label={t`Use a PO master file instead`}
                  variant='ghost'
                  onClick={useFileInstead}
                />
              )}
              <Button
                icon='lucide:plug'
                label={t`Connect ${erpSettings.system}`}
                loading={erpSettings.isConnecting}
                onClick={handleConnect}
              />
            </div>
          ) : (
            <div className='flex items-center gap-3'>
              {canSkipPoMaster && (
                <Button
                  color='gray'
                  label={t`Skip for now`}
                  variant='ghost'
                  onClick={skipPoMaster}
                />
              )}
              {canUseFileInstead && (
                <Button
                  color='gray'
                  label={t`Use a PO master file instead`}
                  variant='ghost'
                  onClick={useFileInstead}
                />
              )}
              <Button
                disabled={!canContinue}
                label={t`Continue`}
                suffixIcon='tabler:arrow-right'
                onClick={() => setStep(2)}
              />
            </div>
          )}
        </StepFooter>
      }
    >
      <AnimateFadeIn delay={0.3}>
        <ErpSystem />
      </AnimateFadeIn>

      {selectionAlert && (
        <AnimateSlideUp delay={0.35}>
          <Alert text={selectionAlert.text} variant={selectionAlert.variant} />
        </AnimateSlideUp>
      )}

      {erpSettings.system === 'FILE_BASED_IMPORT' &&
        erpSettings.templateUploaded && (
          <AnimateSlideUp delay={0.4}>
            {isMappingComplete ? (
              <Alert
                text={t`Your PO master file uploaded successfully. You can proceed to the next step.`}
                variant='green'
              />
            ) : (
              <Alert
                text={t`Your PO master file is uploaded. To continue, map these required fields in Mapping Fields above: ${missingFields}.`}
                variant='primary'
              />
            )}
          </AnimateSlideUp>
        )}

      {erpSettings.isConnected &&
        isOAuthErp &&
        erpSettings.system !== 'FILE_BASED_IMPORT' && (
          <AnimateSlideUp delay={0.4}>
            <Alert
              text={t`Your QuickBooks account is connected. PO and supplier data will be used to match and validate invoices.`}
              variant='green'
            />
          </AnimateSlideUp>
        )}
    </StepLayout>
  )
}

StepTwo.displayName = 'StepTwo'
export default StepTwo
