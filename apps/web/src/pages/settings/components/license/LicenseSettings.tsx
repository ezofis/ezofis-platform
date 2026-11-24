import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { getRepositorys } from '@/api/v6/folder/folder'
import { getLicenseSummary } from '@/api/v6/license'
import { getUsers } from '@/api/v6/user'
import workflowsApiV6, {
  createPublishedWorkflowBrowsePayload,
} from '@/api/v6/workflows'
import Button from '@/components/base/button/Button'
import showToast from '@/components/base/toast/showToast'
import AnimateSlideUp from '@/components/common/animations/AnimateSlideUp'
import { featureLabel, useCurrentLicense } from '@/features/license/api'
import ApplyLicenseKeyDialog from '@/features/license/ApplyLicenseKeyDialog'
import useSandboxStore from '@/features/sandbox/useSandboxStore'
import useRequestDemoStore from '@/layouts/app/stores/useRequestDemoStore'
import {
  type LicenseResourceCategory,
  licenseSummaryFallback,
} from '../../data/licenseMockData'
import useSettingsTopbarAction from '../../hooks/useSettingsTopbarAction'
import SettingsPageHeader from '../SettingsPageHeader'
import LicenseRecentResources from './LicenseRecentResources'
import LicenseStatsRow from './LicenseStatsRow'
import LicenseTrialBanner from './LicenseTrialBanner'

const extractRepositoriesData = (raw: unknown): any[] => {
  if (!raw) return []
  if (Array.isArray(raw)) return raw
  if (typeof raw === 'object' && raw !== null) {
    const record = raw as Record<string, unknown>
    if (Array.isArray(record.data)) return record.data
    if (Array.isArray(record.items)) return record.items
    if (Array.isArray(record.payload)) return record.payload
    if (Array.isArray(record.value)) return record.value
  }
  return []
}

const extractWorkflowsData = (raw: unknown): any[] => {
  if (!raw) return []

  const extractFromArr = (arr: any[]): any[] => {
    const list: any[] = []
    for (const item of arr) {
      if (item && Array.isArray(item.value)) {
        list.push(...item.value)
      } else if (item && typeof item === 'object') {
        list.push(item)
      }
    }
    return list
  }

  if (Array.isArray(raw)) {
    return extractFromArr(raw)
  }

  if (typeof raw === 'object' && raw !== null) {
    const record = raw as Record<string, unknown>
    if (Array.isArray(record.data)) {
      return extractFromArr(record.data)
    }
    if (Array.isArray(record.items)) {
      return extractFromArr(record.items)
    }
    if (Array.isArray(record.workflows)) {
      return extractFromArr(record.workflows)
    }
    if (Array.isArray(record.payload)) {
      return extractFromArr(record.payload)
    }
  }

  return []
}

export default function LicenseSettings({ onBack }: { onBack?: () => void }) {
  const { t } = useLingui()
  const openUpgrade = useSandboxStore((s) => s.openUpgrade)
  const [applyOpen, setApplyOpen] = useState(false)
  const { data: license } = useCurrentLicense()
  const [selectedCategory, setSelectedCategory] =
    useState<LicenseResourceCategory>('users')

  const { data: summary } = useQuery({
    queryKey: ['settings', 'license-summary'],
    queryFn: async () => {
      const response = await getLicenseSummary()
      return response.data ?? licenseSummaryFallback
    },
  })

  const { data: usersResponse } = useQuery({
    queryKey: ['settings', 'real-users-list'],
    queryFn: async () => {
      const response = await getUsers()
      return response.data ?? []
    },
  })

  const { data: repositoriesResponse } = useQuery({
    queryKey: ['settings', 'real-repositories-list'],
    queryFn: async () => {
      const response = await getRepositorys()
      return extractRepositoriesData(response.data)
    },
  })

  const { data: workflowsResponse } = useQuery({
    queryKey: ['settings', 'real-workflows-list'],
    queryFn: async () => {
      const response = await workflowsApiV6.getAllWorkflows(
        createPublishedWorkflowBrowsePayload({ itemsPerPage: 100 }),
      )
      return extractWorkflowsData(response.data)
    },
  })

  const resolvedSummary = useMemo(() => {
    const base = summary ?? licenseSummaryFallback
    const liveUsersCount =
      usersResponse && usersResponse.length > 0
        ? usersResponse.length
        : base.usersCount

    const liveFoldersCount =
      repositoriesResponse && repositoriesResponse.length > 0
        ? repositoriesResponse.length
        : base.foldersCount

    const liveFilesCount =
      repositoriesResponse && repositoriesResponse.length > 0
        ? repositoriesResponse.reduce((acc: number, repo: any) => {
            const count = Number(
              repo.documents ??
                repo.documentsCount ??
                repo.totalCount ??
                repo.fileCount ??
                0,
            )
            return acc + (Number.isFinite(count) ? count : 0)
          }, 0)
        : base.filesCount

    const liveWorkflowsCount =
      workflowsResponse && workflowsResponse.length > 0
        ? workflowsResponse.length
        : base.workflowsCount

    // Plan, seats and trial dates come from the License Module (api/license/current).
    const fromLicense = license
      ? (() => {
          const end = license.termEnd
            ? new Date(`${license.termEnd}T23:59:59Z`)
            : null
          const start = license.termStart
            ? new Date(`${license.termStart}T00:00:00Z`)
            : null
          const day = 86_400_000
          const length =
            start && end
              ? Math.max(1, Math.round((end.getTime() - start.getTime()) / day))
              : base.trialLengthDays
          const left = end
            ? Math.max(0, Math.ceil((end.getTime() - Date.now()) / day))
            : base.daysRemaining
          return {
            daysRemaining: left,
            planType: (license.isTrial
              ? 'trial'
              : 'production') as typeof base.planType,
            trialDay: Math.min(length, Math.max(1, length - left)),
            trialExpiryDate: license.termEnd ?? base.trialExpiryDate,
            trialLengthDays: length,
            trialStartDate: license.termStart ?? base.trialStartDate,
            usersLimit: license.maxUsers,
          }
        })()
      : {}

    return {
      ...base,
      ...fromLicense,
      filesCount: liveFilesCount,
      foldersCount: liveFoldersCount,
      usersCount: liveUsersCount,
      workflowsCount: liveWorkflowsCount,
    }
  }, [summary, license, usersResponse, repositoriesResponse, workflowsResponse])

  const isTrial =
    resolvedSummary.planType === 'trial' || !resolvedSummary.planType
  const daysRemaining = resolvedSummary.daysRemaining ?? 12

  const topbarAction = useMemo(() => {
    if (!isTrial) return null
    const actionColor: 'red' | 'primary' =
      daysRemaining <= 7 ? 'red' : 'primary'
    return {
      color: actionColor,
      icon: 'lucide:arrow-up',
      label: t`Upgrade`,
      onClick: openUpgrade,
    }
  }, [isTrial, daysRemaining, t, openUpgrade])
  useSettingsTopbarAction(topbarAction)

  const openDemoForm = useRequestDemoStore((s) => s.openDemoForm)

  const handleTalkToSales = () => {
    openDemoForm({
      category: 'support',
      focusDescription: true,
      priority: 'high',
    })
  }

  return (
    <div className='flex h-full min-h-0 flex-col overflow-hidden bg-surface'>
      <SettingsPageHeader
        description={t`Your plan, usage and upgrade options.`}
        title={t`License & Subscription`}
        actions={
          <Button
            icon='lucide:key-round'
            label={t`Apply license key`}
            size='md'
            variant='outline'
            onClick={() => setApplyOpen(true)}
          />
        }
        onBack={onBack}
      />

      <div className='ez-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain'>
        <div className='flex flex-col gap-4 px-4 py-4'>
          <AnimateSlideUp>
            <LicenseTrialBanner
              planName={license?.isPaid ? license.planName : undefined}
              summary={resolvedSummary}
            />
          </AnimateSlideUp>

          <AnimateSlideUp delay={0.08}>
            <LicenseStatsRow
              selectedCategory={selectedCategory}
              summary={resolvedSummary}
              onSelectCategory={setSelectedCategory}
            />
          </AnimateSlideUp>

          {license ? (
            <AnimateSlideUp delay={0.12}>
              <div className='rounded-xl border border-gray-3 bg-[var(--surface)] p-4'>
                <div className='flex flex-wrap items-center justify-between gap-2'>
                  <div>
                    <div className='text-15 font-semibold text-gray-13'>
                      {t`${license.planName} plan`}
                      <span className='ml-2 rounded-full bg-gray-3 px-2 py-0.5 text-11 font-medium text-gray-11'>
                        {license.status}
                      </span>
                    </div>
                    <div className='mt-0.5 text-12 text-gray-10'>
                      {license.termEnd
                        ? t`${license.maxUsers} named users · until ${new Date(license.termEnd).toLocaleDateString()}`
                        : t`${license.maxUsers} named users`}
                    </div>
                  </div>
                  <span className='font-mono text-11 text-gray-10'>
                    {t`Tenant ID`} {license.tenantId}
                  </span>
                </div>
                <div className='mt-3 text-12 font-medium text-gray-11'>{t`What's included`}</div>
                <ul className='mt-1.5 grid gap-1 text-13 text-gray-12 sm:grid-cols-2'>
                  <li>✓ {t`Folders, forms and workflows`}</li>
                  <li>✓ {t`AI document processing`}</li>
                  {license.canCreateSandbox && (
                    <li>✓ {t`Sandbox for testing changes`}</li>
                  )}
                  {license.features.map((f) => (
                    <li key={f.code}>✓ {featureLabel(f)}</li>
                  ))}
                </ul>
              </div>
            </AnimateSlideUp>
          ) : null}

          {isTrial ? (
            <AnimateSlideUp
              className='flex flex-wrap items-center justify-between gap-4 rounded-xl border border-primary-9/30 bg-gradient-to-r from-primary-11 via-primary-9 to-primary-10 p-5 shadow-[var(--shadow-md)] transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[var(--shadow-lg)]'
              delay={0.16}
            >
              <div>
                <span className='inline-flex items-center rounded-full border border-white/30 bg-white/15 px-2.5 py-1 text-[10px] font-bold tracking-wide text-white uppercase'>
                  {t`Keep everything`}
                </span>
                <div className='mt-2 text-15 font-semibold text-white'>
                  {t`Ready to continue? Choose your plan.`}
                </div>
                <div className='mt-1 max-w-[48ch] text-[12.5px] leading-relaxed text-white/90'>
                  {t`Your workflows, folders, users and requests stay exactly as they are. Starter, Business or Enterprise, no payment needed now.`}
                </div>
              </div>
              <div className='flex flex-wrap items-center gap-2.5'>
                <Button
                  className='border-white/40 bg-white/15 text-white hover:bg-white/25'
                  icon='lucide:headset'
                  label={t`Talk to Sales`}
                  size='md'
                  variant='outline'
                  onClick={handleTalkToSales}
                />
                <Button
                  className='bg-white font-semibold text-primary-11 hover:bg-white/90'
                  icon='lucide:arrow-up'
                  label={t`Upgrade`}
                  size='md'
                  variant='solid'
                  onClick={openUpgrade}
                />
              </div>
            </AnimateSlideUp>
          ) : null}

          <AnimateSlideUp delay={0.24}>
            <LicenseRecentResources
              repositoriesData={repositoriesResponse}
              selectedCategory={selectedCategory}
              summary={resolvedSummary}
              usersData={usersResponse}
              workflowsData={workflowsResponse}
              onSelectCategory={setSelectedCategory}
            />
          </AnimateSlideUp>
        </div>
      </div>
      <ApplyLicenseKeyDialog
        opened={applyOpen}
        onApplied={() =>
          showToast({ message: t`Your license is active.`, variant: 'success' })
        }
        onClose={() => setApplyOpen(false)}
      />
    </div>
  )
}
