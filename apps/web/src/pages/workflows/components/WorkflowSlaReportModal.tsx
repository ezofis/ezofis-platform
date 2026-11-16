import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import {
  getWorkflowSlaInstanceReport,
  getWorkflowSlaReport,
  type SlaReportMessage,
  type SlaReportRow,
} from '@/api/v6/workflowSla'
import Badge, { type BadgeColor } from '@/components/base/Badge'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputText from '@/components/base/inputs/InputText'
import Modal from '@/components/base/Modal'
import Skeleton from '@/components/base/Skeleton'
import Table from '@/components/base/table/Table'
import Tbody from '@/components/base/table/Tbody'
import Td from '@/components/base/table/Td'
import Th from '@/components/base/table/Th'
import Thead from '@/components/base/table/Thead'
import Tr from '@/components/base/table/Tr'
import Tab from '@/components/base/tabs/Tab'
import Tabs from '@/components/base/tabs/Tabs'
import showToast from '@/components/base/toast/showToast'
import cn from '@/utils/cn'
import { formatDatetime } from '@/utils/dayjs'

export type SlaTab = 'resolution' | 'response'

interface Props {
  opened: boolean
  workflowId: null | string
  /** The stage card to open first (one request's current stage). */
  focusStageId?: null | string
  /** The tab to start on when both SLAs are set. */
  initialTab?: SlaTab
  /** Show one request's SLA timeline instead of the whole workflow's. */
  instanceId?: null | string
  /** Shown under the title: the workflow name, or the request number. */
  workflowName?: string
  onClose: () => void
}

/** Date on the first line, time under it (e.g. 16-Nov-2026 / 11:30 AM). */
const DateCell = ({ value }: { value: null | string | undefined }) =>
  value ? (
    <div className='leading-5 whitespace-nowrap'>
      <div className='text-gray-12'>{formatDatetime(value, 'date')}</div>
      <div className='text-12 text-gray-10'>
        {formatDatetime(value, 'time')}
      </div>
    </div>
  ) : (
    <span className='text-gray-9'>-</span>
  )

/** What an SLA timer did: a round icon, the state, and when it happened. */
const TimerStatus = ({ row }: { row: SlaReportRow }) => {
  const { t } = useLingui()
  const map: Record<SlaReportRow['status'], [string, string, string]> = {
    cancelled: [
      t`Completed in time`,
      'lucide:check-check',
      'bg-gray-3 text-gray-11',
    ],
    failed: [t`Failed`, 'lucide:x', 'bg-red-3 text-red-11'],
    fired: [t`Triggered`, 'lucide:check', 'bg-green-3 text-green-11'],
    pending: [t`Running`, 'lucide:clock', 'bg-blue-3 text-blue-11'],
  }
  const [label, icon, circle] = map[row.status] ?? [
    row.status,
    'lucide:circle',
    'bg-gray-3 text-gray-11',
  ]
  return (
    <div className='flex items-start gap-2.5'>
      <span
        className={cn(
          'mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full',
          circle,
        )}
      >
        <Icon className='size-3.5' name={icon} />
      </span>
      <div className='leading-5 whitespace-nowrap'>
        <div className='font-medium text-gray-12'>{label}</div>
        {row.processedAtUtc ? (
          <div className='text-12 text-gray-10'>
            {formatDatetime(row.processedAtUtc, 'datetime')}
          </div>
        ) : null}
      </div>
    </div>
  )
}

/** One email / SMS: the address it went to, whether it was sent, and when. */
const MessageLine = ({ message }: { message: SlaReportMessage }) => {
  const { t } = useLingui()
  const isSms = message.channel.toLowerCase() === 'sms'
  const status: Record<SlaReportMessage['status'], [string, BadgeColor]> = {
    failed: [t`Failed`, 'red'],
    pending: [t`Sending`, 'blue'],
    sent: [t`Sent`, 'green'],
  }
  const [label, color] = status[message.status] ?? [message.status, 'gray']
  const when = message.sentAtUtc ?? message.createdAtUtc
  return (
    <div
      className='flex items-center gap-3 py-1'
      title={message.error ?? message.recipientName ?? undefined}
    >
      <span className='flex size-6 shrink-0 items-center justify-center rounded-full bg-gray-3 text-gray-11'>
        <Icon
          className='size-3.5'
          name={isSms ? 'lucide:message-square' : 'lucide:mail'}
        />
      </span>
      <span className='min-w-0 flex-1 truncate text-gray-12'>
        {message.address}
      </span>
      <Badge
        className='shrink-0 whitespace-nowrap'
        color={color}
        label={isSms ? t`SMS · ${label}` : t`Email · ${label}`}
      />
      <span className='w-[150px] shrink-0 text-right text-12 whitespace-nowrap text-gray-10'>
        {when ? formatDatetime(when, 'datetime') : '-'}
      </span>
    </div>
  )
}

const ReportTable = ({
  rows: allRows,
  single = false,
  usesRequestTitle,
}: {
  rows: SlaReportRow[]
  /** One request's timeline: no request columns, oldest first. */
  single?: boolean
  usesRequestTitle: boolean
}) => {
  const { t } = useLingui()
  const rows = single ? [...allRows].reverse() : allRows
  if (rows.length === 0) {
    return (
      <div className='flex flex-col items-center gap-2 px-6 py-10 text-center text-13 text-gray-10'>
        <Icon className='size-7 text-gray-8' name='lucide:timer-off' />
        {t`No SLA activity yet. Requests appear here once their SLA starts.`}
      </div>
    )
  }

  return (
    <div className='overflow-x-auto'>
      <Table className='min-w-[1000px] table-fixed'>
        <colgroup>
          {single ? null : (
            <>
              <col className='w-[150px]' />
              <col className='w-[130px]' />
            </>
          )}
          <col className='w-[150px]' />
          <col className='w-[130px]' />
          <col className='w-[210px]' />
          <col />
        </colgroup>
        <Thead>
          <Tr>
            {single ? null : (
              <>
                <Th>{usesRequestTitle ? t`Request` : t`Request No`}</Th>
                <Th>{t`Created`}</Th>
              </>
            )}
            <Th>{t`SLA`}</Th>
            <Th>{t`Due At`}</Th>
            <Th>{t`Status`}</Th>
            <Th>{t`Notifications Sent`}</Th>
          </Tr>
        </Thead>
        <Tbody>
          {rows.map((row) => (
            <Tr key={row.timerId}>
              {single ? null : (
                <>
                  <Td className='align-top'>
                    <div className='truncate leading-5 font-semibold text-gray-12'>
                      {(usesRequestTitle && row.requestTitle) ||
                        row.requestNo ||
                        '-'}
                    </div>
                    {usesRequestTitle && row.requestTitle && row.requestNo ? (
                      <div className='text-12 text-gray-10'>
                        {row.requestNo}
                      </div>
                    ) : null}
                  </Td>
                  <Td className='align-top'>
                    <DateCell value={row.requestCreatedAtUtc} />
                  </Td>
                </>
              )}
              <Td className='align-top'>
                <div className='truncate leading-5 font-medium text-gray-12'>
                  {row.slaName}
                </div>
                {row.kind ? (
                  <div className='text-12 text-gray-10 capitalize'>
                    {row.kind}
                  </div>
                ) : null}
              </Td>
              <Td className='align-top'>
                <DateCell value={row.dueAtUtc} />
              </Td>
              <Td className='align-top'>
                <TimerStatus row={row} />
              </Td>
              <Td className='align-top'>
                {row.messages.length > 0 ? (
                  <div className='-my-1 flex flex-col'>
                    {row.messages.map((message, i) => (
                      <MessageLine
                        key={`${message.channel}-${message.address}-${i}`}
                        message={message}
                      />
                    ))}
                  </div>
                ) : (
                  <span className='leading-6 text-gray-10'>
                    {row.status === 'pending'
                      ? t`Not due yet`
                      : row.status === 'cancelled'
                        ? t`Not needed`
                        : '-'}
                  </span>
                )}
              </Td>
            </Tr>
          ))}
        </Tbody>
      </Table>
    </div>
  )
}

/** One stage's response SLA, as a card the user opens and closes. */
const StageCard = ({
  name,
  open,
  rows,
  single,
  usesRequestTitle,
  onToggle,
}: {
  name: string
  open: boolean
  rows: SlaReportRow[]
  single: boolean
  usesRequestTitle: boolean
  onToggle: () => void
}) => {
  const { t } = useLingui()
  const total = rows.length
  const triggered = rows.filter((r) => r.status === 'fired').length
  return (
    <div className='animate-in fade-in overflow-hidden rounded-lg border border-gray-4 bg-surface duration-200'>
      <button
        className='flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-gray-2 active:bg-gray-3'
        type='button'
        onClick={onToggle}
      >
        <Icon
          name='lucide:chevron-right'
          className={cn(
            'text-gray-10 transition-transform',
            open && 'rotate-90',
          )}
        />
        <span className='flex-1 font-semibold text-gray-12'>{name}</span>
        <span className='text-12 text-gray-10'>
          {single ? t`${total} SLA events` : t`${total} requests`}
          {triggered > 0 ? ` · ${t`${triggered} triggered`}` : ''}
        </span>
      </button>
      {open ? (
        <div className='border-t border-gray-4'>
          <ReportTable
            rows={rows}
            single={single}
            usesRequestTitle={usesRequestTitle}
          />
        </div>
      ) : null}
    </div>
  )
}

const fmt = (value: null | string | undefined) =>
  value ? formatDatetime(value, 'datetime') : ''

/** Everything a row shows, lower-cased, for the search box. */
const rowSearchText = (
  row: SlaReportRow,
  statusLabels: Record<SlaReportRow['status'], string>,
) =>
  [
    row.requestNo,
    row.requestTitle,
    fmt(row.requestCreatedAtUtc),
    row.slaName,
    row.kind,
    fmt(row.dueAtUtc),
    statusLabels[row.status] ?? row.status,
    fmt(row.processedAtUtc),
    ...row.messages.flatMap((m) => [
      m.address,
      m.recipientName,
      m.channel,
      m.status,
      fmt(m.sentAtUtc ?? m.createdAtUtc),
    ]),
  ]
    .filter(Boolean)
    .join(' \u0001 ')
    .toLowerCase()

type ExportHeaders = {
  created: string
  due: string
  notifications: string
  request: string
  sla: string
  status: string
  statusAt: string
}

/** One Excel row per SLA timer; each email / SMS on its own line in the last column. */
const exportRow = (
  row: SlaReportRow,
  usesRequestTitle: boolean,
  statusLabels: Record<SlaReportRow['status'], string>,
  headers: ExportHeaders,
) => ({
  [headers.created]: fmt(row.requestCreatedAtUtc),
  [headers.due]: fmt(row.dueAtUtc),
  [headers.notifications]: row.messages
    .map(
      (m) =>
        `${m.address} - ${m.channel.toLowerCase() === 'sms' ? 'SMS' : 'Email'} ${m.status} - ${fmt(m.sentAtUtc ?? m.createdAtUtc)}`,
    )
    .join('\n'),
  [headers.request]:
    (usesRequestTitle && row.requestTitle
      ? `${row.requestTitle}${row.requestNo ? ` (${row.requestNo})` : ''}`
      : row.requestNo) ?? '',
  [headers.sla]: row.kind ? `${row.slaName} (${row.kind})` : row.slaName,
  [headers.status]: statusLabels[row.status] ?? row.status,
  [headers.statusAt]: fmt(row.processedAtUtc),
})

/** Excel sheet names: at most 31 characters, none of : \ / ? * [ ], and unique. */
const sheetName = (name: string, used: Set<string>) => {
  const base =
    name
      .replace(/[:\\/?*[\]]/g, ' ')
      .trim()
      .slice(0, 31) || 'Sheet'
  let candidate = base
  for (let i = 2; used.has(candidate.toLowerCase()); i++) {
    const tail = ` (${i})`
    candidate = `${base.slice(0, 31 - tail.length)}${tail}`
  }
  used.add(candidate.toLowerCase())
  return candidate
}

const fileSafe = (name: string) =>
  name.replace(/[<>:"/\\|?*]+/g, ' ').trim() || 'SLA'

const WorkflowSlaReportModal = ({
  focusStageId,
  initialTab,
  instanceId,
  opened,
  workflowId,
  workflowName,
  onClose,
}: Props) => {
  const { t } = useLingui()
  const { data, isError, isLoading } = useQuery({
    enabled: opened && Boolean(workflowId),
    queryKey: ['workflow-sla', 'report', workflowId, instanceId ?? null],
    staleTime: 30_000,
    queryFn: () =>
      instanceId
        ? getWorkflowSlaInstanceReport(workflowId!, instanceId)
        : getWorkflowSlaReport(workflowId!),
  })

  const showResponse = Boolean(data?.responseConfigured)
  const showResolution = Boolean(data?.resolutionConfigured)
  const both = showResponse && showResolution
  const [tab, setTab] = useState<SlaTab>('response')
  // Stage cards that are open: the first one starts open, the rest are opened by the user.
  const [openStages, setOpenStages] = useState<Set<string>>(new Set())

  useEffect(() => {
    if (!data) return
    setTab(
      initialTab && data.responseConfigured && data.resolutionConfigured
        ? initialTab
        : data.responseConfigured
          ? 'response'
          : 'resolution',
    )
    const focused = data.responseStages.find(
      (stage) => stage.stageId === focusStageId,
    )?.stageId
    const first = focused ?? data.responseStages[0]?.stageId
    setOpenStages(first !== undefined ? new Set([first]) : new Set())
  }, [data, focusStageId, initialTab])

  const active: SlaTab = both ? tab : showResponse ? 'response' : 'resolution'

  const toggleStage = (stageId: string) =>
    setOpenStages((prev) => {
      const next = new Set(prev)
      if (next.has(stageId)) next.delete(stageId)
      else next.add(stageId)
      return next
    })

  // Search: any column value of the current tab (request, dates, SLA, status, emails).
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const statusLabels: Record<SlaReportRow['status'], string> = {
    cancelled: t`Completed in time`,
    failed: t`Failed`,
    fired: t`Triggered`,
    pending: t`Running`,
  }
  const needle = query.trim().toLowerCase()
  const matches = (row: SlaReportRow) =>
    !needle || rowSearchText(row, statusLabels).includes(needle)
  const stages = (data?.responseStages ?? [])
    .map((stage) => ({ ...stage, rows: stage.rows.filter(matches) }))
    .filter((stage) => !needle || stage.rows.length > 0)
  const resolutionRows = (data?.resolution ?? []).filter(matches)

  const headers: ExportHeaders = {
    created: t`Created`,
    due: t`Due At`,
    notifications: t`Notifications Sent`,
    request: data?.usesRequestTitle ? t`Request` : t`Request No`,
    sla: t`SLA`,
    status: t`Status`,
    statusAt: t`Status At`,
  }
  const [exporting, setExporting] = useState(false)
  const exportExcel = async () => {
    if (!data) return
    setExporting(true)
    try {
      const XLSX = await import('xlsx')
      const book = XLSX.utils.book_new()
      const usedNames = new Set<string>()
      const addSheet = (rows: SlaReportRow[], name: string) => {
        // Column order as on screen (the row object's own key order is not kept).
        const columnOrder = [
          headers.request,
          headers.created,
          headers.sla,
          headers.due,
          headers.status,
          headers.statusAt,
          headers.notifications,
        ]
        const sheet = XLSX.utils.json_to_sheet(
          rows.map((row) =>
            exportRow(row, data.usesRequestTitle, statusLabels, headers),
          ),
          { header: columnOrder },
        )
        sheet['!cols'] = [18, 20, 20, 20, 18, 20, 60].map((wch) => ({ wch }))
        XLSX.utils.book_append_sheet(book, sheet, sheetName(name, usedNames))
      }
      const base = workflowName?.trim() || t`Workflow`
      if (active === 'response') {
        // One sheet per stage, named after the stage.
        if (stages.length === 0) addSheet([], base)
        for (const stage of stages) addSheet(stage.rows, stage.stageName)
      } else {
        // The resolution table: one sheet named after the workflow.
        addSheet(resolutionRows, base)
      }
      const suffix = active === 'response' ? t`Response SLA` : t`Resolution SLA`
      XLSX.writeFile(book, `${fileSafe(base)} - ${suffix}.xlsx`)
    } catch {
      showToast({
        message: t`Could not download the SLA report.`,
        variant: 'error',
      })
    } finally {
      setExporting(false)
    }
  }

  return (
    <Modal
      className='flex max-h-[90dvh] flex-col'
      opened={opened}
      width='calc(100vw - 64px)'
      onClose={onClose}
    >
      <div className='flex max-h-[90dvh] min-h-[320px] flex-col'>
        <div className='flex items-center gap-3 border-b border-gray-4 px-6 py-4'>
          <Icon className='size-5 text-accent-primary' name='lucide:timer' />
          <div className='min-w-0 flex-1'>
            <div className='text-15 font-semibold text-gray-12'>
              {both || !data
                ? t`SLA`
                : active === 'response'
                  ? t`Response SLA`
                  : t`Resolution SLA`}
            </div>
            {workflowName ? (
              <div className='truncate text-12 text-gray-10'>
                {workflowName}
              </div>
            ) : null}
          </div>
          {searchOpen ? (
            <div className='animate-in fade-in slide-in-from-right-2 w-[260px] duration-200'>
              <InputText
                placeholder={t`Search this tab...`}
                rightSectionPointerEvents='auto'
                value={query}
                autoFocus
                leftSection={
                  <Icon className='size-4 text-gray-9' name='lucide:search' />
                }
                rightSection={
                  <IconButton
                    aria-label={t`Close search`}
                    color='gray'
                    icon='lucide:x'
                    size='xs'
                    variant='ghost'
                    onClick={() => {
                      setQuery('')
                      setSearchOpen(false)
                    }}
                  />
                }
                onChange={setQuery}
                onKeyDown={(e: React.KeyboardEvent) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation()
                    setQuery('')
                    setSearchOpen(false)
                  }
                }}
              />
            </div>
          ) : (
            <IconButton
              aria-label={t`Search`}
              color='gray'
              disabled={!data}
              icon='lucide:search'
              tooltip={t`Search`}
              variant='ghost'
              onClick={() => setSearchOpen(true)}
            />
          )}
          <IconButton
            aria-label={t`Download Excel`}
            color='gray'
            disabled={!data || exporting}
            icon={exporting ? 'lucide:loader-circle' : 'lucide:download'}
            tooltip={t`Download Excel`}
            variant='ghost'
            onClick={() => void exportExcel()}
          />
          <IconButton
            aria-label={t`Close`}
            color='gray'
            icon='lucide:x'
            variant='ghost'
            onClick={onClose}
          />
        </div>

        {both ? (
          <div className='border-b border-gray-4 px-6'>
            <Tabs
              color='primary'
              value={tab}
              onChange={(v) => setTab((v as SlaTab) || 'response')}
            >
              <Tab
                icon='lucide:clock'
                label={t`Response SLA`}
                value='response'
              />
              <Tab
                icon='lucide:check-circle'
                label={t`Resolution SLA`}
                value='resolution'
              />
            </Tabs>
          </div>
        ) : null}

        <div className='min-h-0 flex-1 overflow-y-auto p-6'>
          {isLoading ? (
            <div className='flex flex-col gap-3'>
              <Skeleton className='h-12 w-full' />
              <Skeleton className='h-40 w-full' />
              <Skeleton className='h-12 w-full' />
            </div>
          ) : isError || !data ? (
            <div className='py-10 text-center text-13 text-red-11'>
              {t`Could not load the SLA details. Please try again.`}
            </div>
          ) : needle &&
            (active === 'response'
              ? stages.length === 0
              : resolutionRows.length === 0) ? (
            <div className='flex flex-col items-center gap-2 py-10 text-center text-13 text-gray-10'>
              <Icon className='size-7 text-gray-8' name='lucide:search-x' />
              {t`Nothing matches "${query}".`}
            </div>
          ) : active === 'response' ? (
            stages.length > 0 ? (
              <div className='flex flex-col gap-3'>
                {stages.map((stage) => (
                  <StageCard
                    key={stage.stageId}
                    name={stage.stageName}
                    // While searching, every stage with a match is open.
                    open={Boolean(needle) || openStages.has(stage.stageId)}
                    rows={stage.rows}
                    single={Boolean(instanceId)}
                    usesRequestTitle={data.usesRequestTitle}
                    onToggle={() => toggleStage(stage.stageId)}
                  />
                ))}
              </div>
            ) : (
              <ReportTable rows={[]} usesRequestTitle={data.usesRequestTitle} />
            )
          ) : (
            <div className='overflow-hidden rounded-lg border border-gray-4'>
              <ReportTable
                rows={resolutionRows}
                single={Boolean(instanceId)}
                usesRequestTitle={data.usesRequestTitle}
              />
            </div>
          )}
        </div>
      </div>
    </Modal>
  )
}

export default WorkflowSlaReportModal
