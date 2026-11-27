import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { FileText, FolderOpen, GitFork, Users } from 'lucide-react'
import type { LicenseSummaryResponse } from '@/api/v6/license'
import cn from '@/utils/cn'
import type { LicenseResourceCategory } from '../../data/licenseMockData'

type Props = {
  selectedCategory?: LicenseResourceCategory
  summary: LicenseSummaryResponse
  onSelectCategory?: (category: LicenseResourceCategory) => void
}

export default function LicenseStatsRow({
  selectedCategory,
  summary,
  onSelectCategory,
}: Props) {
  const { t } = useLingui()
  const storageUsedGb = (summary.storageUsedBytes / 1024 ** 3).toFixed(1)

  // Calculations for percent used & limits
  const usersPct = Math.min(
    100,
    Math.round((summary.usersCount / Math.max(1, summary.usersLimit)) * 100),
  )
  const workflowsPct = Math.min(
    100,
    Math.round(
      (summary.workflowsCount / Math.max(1, summary.workflowsLimit)) * 100,
    ),
  )
  const foldersPct = Math.min(
    100,
    Math.round(
      (summary.foldersCount / Math.max(1, summary.foldersLimit)) * 100,
    ),
  )
  const filesPct = Math.min(
    100,
    Math.round((summary.filesCount / Math.max(1, summary.filesLimit)) * 100),
  )

  return (
    <div className='grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4'>
      <StatCard
        badgeLabel={t`${usersPct}% limit`}
        category='users'
        footer={t`${summary.groupsCount ?? 0} user groups`}
        icon={<Users size={16} strokeWidth={2} />}
        isSelected={selectedCategory === 'users'}
        label={t`Users`}
        percent={usersPct}
        value={`${summary.usersCount} / ${summary.usersLimit}`}
        onClick={() => onSelectCategory?.('users')}
      />
      <StatCard
        badgeLabel={t`${workflowsPct}% limit`}
        category='workflows'
        footer={t`Automated processes`}
        icon={<GitFork size={16} strokeWidth={2} />}
        isSelected={selectedCategory === 'workflows'}
        label={t`Workflows`}
        percent={workflowsPct}
        value={`${summary.workflowsCount} / ${summary.workflowsLimit}`}
        onClick={() => onSelectCategory?.('workflows')}
      />
      <StatCard
        badgeLabel={t`${foldersPct}% limit`}
        category='folders'
        footer={t`Hierarchy structure`}
        icon={<FolderOpen size={16} strokeWidth={2} />}
        isSelected={selectedCategory === 'folders'}
        label={t`Folders`}
        percent={foldersPct}
        value={`${summary.foldersCount} / ${summary.foldersLimit}`}
        onClick={() => onSelectCategory?.('folders')}
      />
      <StatCard
        badgeLabel={t`${storageUsedGb} GB used`}
        category='files'
        footer={t`${filesPct}% file capacity`}
        icon={<FileText size={16} strokeWidth={2} />}
        isSelected={selectedCategory === 'files'}
        label={t`Files & Storage`}
        percent={filesPct}
        value={`${summary.filesCount.toLocaleString()} / ${summary.filesLimit.toLocaleString()}`}
        onClick={() => onSelectCategory?.('files')}
      />
    </div>
  )
}

function getProgressColorClass(percent: number) {
  if (percent > 85) return 'bg-red-9'
  if (percent > 60) return 'bg-orange-9'
  return 'bg-primary-9'
}

function StatCard({
  badgeLabel,
  category,
  footer,
  icon,
  isSelected,
  label,
  percent,
  value,
  onClick,
}: {
  badgeLabel: string
  category: LicenseResourceCategory
  footer: string
  icon: ReactNode
  isSelected?: boolean
  label: string
  percent: number
  value: string
  onClick?: () => void
}) {
  const barColor = getProgressColorClass(percent)

  return (
    <button
      aria-pressed={isSelected}
      type='button'
      className={cn(
        'group flex cursor-pointer flex-col gap-2.5 rounded-xl border px-3.5 py-3 text-left transition-colors duration-150',
        isSelected
          ? 'border-primary-9 bg-primary-1/60'
          : 'border-gray-3 bg-surface hover:border-primary-6 hover:bg-primary-1/30',
      )}
      onClick={onClick}
    >
      <div className='flex items-center gap-3'>
        <span
          className={cn(
            'flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors duration-150',
            isSelected
              ? 'bg-primary-9 text-white'
              : 'bg-primary-3 text-primary-10 group-hover:bg-primary-9 group-hover:text-white',
          )}
        >
          {icon}
        </span>
        <div className='min-w-0 flex-1'>
          <div className='flex items-baseline justify-between gap-2'>
            <span className='text-18 leading-tight font-semibold text-text-primary'>
              {value}
            </span>
            <span className='shrink-0 text-12 font-medium whitespace-nowrap text-text-muted'>
              {badgeLabel}
            </span>
          </div>
          <div className='text-12 text-text-secondary'>{label}</div>
        </div>
      </div>
      <div>
        <div className='h-1 w-full overflow-hidden rounded-full bg-gray-3'>
          <div
            style={{ width: `${Math.max(4, percent)}%` }}
            className={cn(
              'h-full rounded-full transition-all duration-500 ease-out',
              barColor,
            )}
          />
        </div>
        <div className='mt-1.5 text-12 text-text-muted'>{footer}</div>
      </div>
    </button>
  )
}
