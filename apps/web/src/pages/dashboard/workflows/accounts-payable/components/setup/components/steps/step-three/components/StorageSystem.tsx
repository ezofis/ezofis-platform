import { useLingui } from '@lingui/react/macro'
import { useEffect, useState } from 'react'
// import AmazonLogo from '@/assets/brands/amazon.svg'
// import DropboxLogo from '@/assets/brands/dropbox.svg'
import GoogleDriveLogo from '@/assets/brands/googledrive.svg'
import OneDriveLogo from '@/assets/brands/onedrive.svg'
import StorageLogo from '@/assets/brands/storage.svg'
import {
  AnimateBounce,
  AnimateFadeIn,
  AnimateRotate,
  AnimateScale,
  AnimateSlideUp,
} from '@/components/common/animations'
import setupStore from '@/pages/dashboard/workflows/accounts-payable/stores/useSetupStore'
import { saveApSetupForSignIn } from '@/pages/dashboard/workflows/accounts-payable/utils/oauthAuthorize'
import {
  dmsStorageOptions,
  isCloudStorageOption,
} from '@/pages/dashboard/workflows/document-repository/folderSetupShared'
import FolderStorageConnectorPanel from '@/pages/settings/components/Folders/FolderStorageConnectorPanel'
import BrandCard from '../../components/BrandCard'
import SectionHeader from '../../components/SectionHeader'
import { OrDivider } from '../../components/StepLayout'
import SwitchIntegrationConfirm from '../../components/SwitchIntegrationConfirm'
import OnPremSharePanel from './OnPremSharePanel'

const includedStorageItem = {
  description:
    'Default storage option provided with your account for immediate access.',
  logo: StorageLogo,
  name: 'Use secure cloud storage',
  value: 'Included storage',
}

const cloudStorageProviders: Array<{
  description: string
  icon?: string
  logo?: string
  name: string
  value: string
}> = [
  {
    description: 'Store invoice documents in OneDrive.',
    logo: OneDriveLogo,
    name: 'OneDrive',
    value: 'OneDrive',
  },
  {
    description: 'Store invoice documents in Google Drive.',
    logo: GoogleDriveLogo,
    name: 'Google Drive',
    value: 'Google Drive',
  },
  {
    description: 'Store invoice documents in Google Cloud Storage.',
    icon: 'logos:google-cloud',
    name: 'GCP',
    value: 'GCP',
  },
]

/**
 * Local Storage (On-premise share) is built but not offered yet: hidden for new setups. A workspace that already
 * chose it still sees it. Set to true to offer it again.
 */
const SHOW_LOCAL_STORAGE = false

const onPremShareItem = {
  description:
    'Store invoice documents on your Windows share, NAS, SFTP or FTP server.',
  icon: 'lucide:server',
  name: 'On-premise share',
  value: 'On-premise share',
}

/** The folder wizard's storage option for an AP storage value (OneDrive / Google Drive / GCP). */
const PANEL_OPTION_ID_BY_VALUE: Record<string, string> = {
  'GCP': 'GCP',
  'Google Drive': 'Google Drive',
  'OneDrive': 'One Drive',
}

const getPanelOption = (value: string) => {
  const option = dmsStorageOptions.find(
    (item) => item.id === PANEL_OPTION_ID_BY_VALUE[value],
  )
  return option && isCloudStorageOption(option) ? option : null
}

const getStorageLabel = (value: string) => {
  if (value === includedStorageItem.value) return includedStorageItem.name
  if (value === onPremShareItem.value) return onPremShareItem.name
  return cloudStorageProviders.find((p) => p.value === value)?.name || value
}

const StorageSystem = () => {
  const { t } = useLingui()
  const storageSettings = setupStore((state) => state.storageSettings)
  const setStorageSettings = setupStore((state) => state.setStorageSettings)
  const selectedPanelOption = getPanelOption(storageSettings.system)
  const [pendingSwitch, setPendingSwitch] = useState<{
    name: string
    apply: () => void
  } | null>(null)
  const isOnPremSelected = storageSettings.system === onPremShareItem.value
  // The share panel opens on the first click of the card and folds away on the next.
  const [onPremOpen, setOnPremOpen] = useState(
    isOnPremSelected && !storageSettings.isConnected,
  )

  const animationVariants = [
    AnimateSlideUp,
    AnimateScale,
    AnimateBounce,
    AnimateRotate,
    AnimateFadeIn,
  ]

  useEffect(() => {
    if (
      !storageSettings.system ||
      storageSettings.system === 'Default Storage' ||
      storageSettings.system === 'Available Storage'
    ) {
      setStorageSettings({
        ...storageSettings,
        isConnected: true,
        system: 'Included storage',
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const requestSwitch = (
    nextValue: string,
    nextName: string,
    apply: () => void,
  ) => {
    if (storageSettings.system === nextValue) return

    const needsConfirm =
      storageSettings.isConnected &&
      storageSettings.system !== 'Included storage' &&
      storageSettings.system !== nextValue

    if (needsConfirm) {
      setPendingSwitch({ apply, name: nextName })
      return
    }

    apply()
  }

  return (
    <div className='space-y-6'>
      <SwitchIntegrationConfirm
        currentName={getStorageLabel(storageSettings.system)}
        nextName={pendingSwitch?.name}
        opened={Boolean(pendingSwitch)}
        onCancel={() => setPendingSwitch(null)}
        onConfirm={() => {
          pendingSwitch?.apply()
          setPendingSwitch(null)
        }}
      />

      {/* Default Storage Section */}
      <div>
        <AnimateSlideUp delay={0.1}>
          <SectionHeader
            description={t`Use built-in secure storage for invoice documents.`}
            title={t`Default Storage`}
          />
        </AnimateSlideUp>
        <AnimateSlideUp delay={0.15}>
          <BrandCard
            checked={storageSettings.system === includedStorageItem.value}
            description={includedStorageItem.description}
            logo={includedStorageItem.logo}
            name={includedStorageItem.name}
            value={includedStorageItem.value}
            connected={
              storageSettings.system === includedStorageItem.value &&
              storageSettings.isConnected
            }
            onClick={() =>
              requestSwitch(
                includedStorageItem.value,
                includedStorageItem.name,
                () => {
                  const current = setupStore.getState().storageSettings
                  setStorageSettings({
                    ...current,
                    account: '',
                    connectorId: '',
                    isConnected: true,
                    isConnecting: false,
                    system: includedStorageItem.value,
                  })
                },
              )
            }
          />
        </AnimateSlideUp>
      </div>

      <OrDivider />

      {/* Cloud Storage Section */}
      <div>
        <AnimateSlideUp delay={0.2}>
          <SectionHeader
            description={t`Connect your provider to securely store and manage invoice documents.`}
            title={t`Cloud Integrations`}
          />
        </AnimateSlideUp>
        <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
          {cloudStorageProviders.map((item, index) => {
            const AnimationComponent =
              animationVariants[index % animationVariants.length]
            const isSelected = storageSettings.system === item.value
            return (
              <AnimationComponent delay={0.25 + index * 0.08} key={item.value}>
                <BrandCard
                  checked={isSelected}
                  connected={isSelected && storageSettings.isConnected}
                  icon={item.icon}
                  logo={item.logo}
                  name={item.name}
                  value={item.value}
                  description={
                    isSelected && storageSettings.isConnected
                      ? storageSettings.account || 'Connected'
                      : item.description
                  }
                  onClick={() =>
                    requestSwitch(item.value, item.name, () => {
                      const current = setupStore.getState().storageSettings
                      setStorageSettings({
                        ...current,
                        account: '',
                        connectorId: '',
                        isConnected: false,
                        isConnecting: false,
                        system: item.value,
                      })
                    })
                  }
                />
              </AnimationComponent>
            )
          })}
        </div>
      </div>

      {(SHOW_LOCAL_STORAGE || isOnPremSelected) && <OrDivider />}

      {/* Local Storage Section */}
      {(SHOW_LOCAL_STORAGE || isOnPremSelected) && (
        <div>
          <AnimateSlideUp delay={0.3}>
            <SectionHeader
              description={t`Keep invoice documents on a share inside your network.`}
              title={t`Local Storage`}
            />
          </AnimateSlideUp>
          <AnimateSlideUp delay={0.35}>
            <BrandCard
              checked={isOnPremSelected}
              connected={isOnPremSelected && storageSettings.isConnected}
              icon={onPremShareItem.icon}
              name={t`On-premise share`}
              value={onPremShareItem.value}
              description={
                isOnPremSelected && storageSettings.isConnected
                  ? storageSettings.account || t`Connected`
                  : t`Store invoice documents on your Windows share, NAS, SFTP or FTP server.`
              }
              onClick={() => {
                if (isOnPremSelected) {
                  setOnPremOpen((open) => !open)
                  return
                }
                requestSwitch(
                  onPremShareItem.value,
                  onPremShareItem.name,
                  () => {
                    const current = setupStore.getState().storageSettings
                    setStorageSettings({
                      ...current,
                      account: '',
                      connectorId: '',
                      isConnected: false,
                      isConnecting: false,
                      system: onPremShareItem.value,
                    })
                    setOnPremOpen(true)
                  },
                )
              }}
            />
          </AnimateSlideUp>
          {isOnPremSelected && onPremOpen ? (
            <AnimateFadeIn className='mt-3'>
              <OnPremSharePanel
                connectorId={storageSettings.connectorId || null}
                isConnected={storageSettings.isConnected}
                onChanged={() => {
                  const current = setupStore.getState().storageSettings
                  if (current.isConnected)
                    setStorageSettings({ ...current, isConnected: false })
                }}
                onChecked={(connectorId, account, connected) => {
                  const current = setupStore.getState().storageSettings
                  setStorageSettings({
                    ...current,
                    account,
                    connectorId,
                    isConnected: connected,
                    isConnecting: false,
                  })
                }}
              />
            </AnimateFadeIn>
          ) : null}
        </div>
      )}

      {/* Same connect panel as the folder wizard: existing connections, reconnect, GCP bucket / key / EZOFIS account. */}
      {selectedPanelOption ? (
        <FolderStorageConnectorPanel
          connectorId={storageSettings.connectorId || null}
          connectorLabel={storageSettings.account || null}
          option={selectedPanelOption}
          required
          onBeforeSignIn={saveApSetupForSignIn}
          onConnectorChange={(connectorId, connectorLabel) => {
            const current = setupStore.getState().storageSettings
            setStorageSettings({
              ...current,
              account: connectorLabel || '',
              connectorId: connectorId || '',
              isConnected: Boolean(connectorId),
              isConnecting: false,
            })
          }}
        />
      ) : null}
    </div>
  )
}

StorageSystem.displayName = 'StorageSystem'
export default StorageSystem
