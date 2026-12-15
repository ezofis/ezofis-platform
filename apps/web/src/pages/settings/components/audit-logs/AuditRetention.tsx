import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { Option } from '@/types/option'
import {
  type AuditEnvironment,
  type AuditRetentionRule,
  requestArchivedLogs,
} from '@/api/v6/auditLogs'
import Button from '@/components/base/button/Button'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import Modal from '@/components/base/Modal'
import Table from '@/components/base/table/Table'
import showToast from '@/components/base/toast/showToast'
import { formatDatetime } from '@/utils/dayjs'

/** Shown for "Older (archived)": logs past the live period are in the archive and are restored by Ezofis support. */
export function ArchiveRequestPanel({
  environment,
  liveMonths,
}: {
  environment: AuditEnvironment
  liveMonths: number
}) {
  const { t } = useLingui()
  const latest = new Date()
  latest.setUTCDate(1)
  latest.setUTCMonth(latest.getUTCMonth() - liveMonths - 1)
  // The archived months, newest first (up to 7 years back).
  const months: Option[] = Array.from({ length: 84 }, (_, i) => {
    const d = new Date(
      Date.UTC(latest.getUTCFullYear(), latest.getUTCMonth() - i, 1),
    )
    const value = d.toISOString().slice(0, 7)
    return { id: value, name: formatDatetime(d, 'MMMM YYYY'), value }
  })
  const [month, setMonth] = useState<Option | null>(months[0])
  const [reason, setReason] = useState('')
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState(false)

  const send = async () => {
    setSending(true)
    try {
      await requestArchivedLogs({
        environment,
        month: String(month?.value),
        reason: reason.trim() || undefined,
      })
      setSent(true)
    } catch {
      showToast({
        message: t`The request could not be sent. Try again.`,
        variant: 'error',
      })
    } finally {
      setSending(false)
    }
  }

  return (
    <div className='mx-auto mt-6 flex w-full max-w-[520px] flex-col gap-4 rounded-[10px] border border-gray-3 p-5'>
      <div className='flex items-start gap-3'>
        <span className='grid h-9 w-9 shrink-0 place-items-center rounded-full bg-primary-3 text-primary-11'>
          <Icon icon='lucide:archive' width={18} />
        </span>
        <div>
          <h3 className='text-14 font-semibold text-gray-13'>{t`Request archived logs`}</h3>
          <p className='text-13 text-gray-10'>
            {t`Logs older than ${liveMonths} months are kept in a locked archive. Ask Ezofis support to make a month available again.`}
          </p>
        </div>
      </div>
      {sent ? (
        <div className='rounded-lg border border-green-5 bg-green-2 px-3 py-2 text-13 text-green-11'>
          {t`Request sent. Ezofis support will contact you.`}
        </div>
      ) : (
        <>
          <InputSelect
            label={t`Month`}
            options={months}
            value={month}
            onChange={setMonth}
          />
          <InputTextarea
            label={t`Reason (optional)`}
            maxLength={1000}
            minRows={3}
            placeholder={t`For example: yearly audit`}
            value={reason}
            onChange={setReason}
          />
          <div className='flex justify-end'>
            <Button
              color='primary'
              disabled={!month}
              label={t`Send request`}
              loading={sending}
              size='md'
              variant='solid'
              onClick={send}
            />
          </div>
        </>
      )}
    </div>
  )
}

/** Read-only view of the log database's audit.retention. */
export function RetentionDialog({
  opened,
  retention,
  onClose,
}: {
  opened: boolean
  retention: AuditRetentionRule[]
  onClose: () => void
}) {
  const { t } = useLingui()
  const tableLabel: Record<string, string> = {
    agent_run_steps: t`AI agent steps`,
    agent_runs: t`AI agent runs`,
    events: t`Activity`,
  }
  return (
    <Modal opened={opened} width={560} onClose={onClose}>
      <div className='flex flex-col gap-4 p-5'>
        <div className='flex items-start justify-between gap-3'>
          <div>
            <h3 className='text-15 font-semibold text-gray-13'>{t`Retention`}</h3>
            <p className='text-13 text-gray-10'>
              {t`How long logs stay here, and how long they are kept in the locked archive after that.`}
            </p>
          </div>
          <Button
            aria-label={t`Close`}
            color='gray'
            icon='lucide:x'
            size='sm'
            variant='ghost'
            onClick={onClose}
          />
        </div>
        <Table>
          <thead>
            <tr className='text-left text-12 text-gray-10'>
              <th className='py-1.5 pr-3 font-medium'>{t`Logs`}</th>
              <th className='py-1.5 pr-3 font-medium'>{t`Where`}</th>
              <th className='py-1.5 pr-3 font-medium'>{t`Kept here`}</th>
              <th className='py-1.5 font-medium'>{t`Archive`}</th>
            </tr>
          </thead>
          <tbody>
            {retention.map((r) => {
              const months = r.liveMonths
              const years = r.archiveYears
              return (
                <tr
                  className='border-t border-gray-3'
                  key={`${r.table}-${r.environment}`}
                >
                  <td className='py-2 pr-3 font-medium text-gray-13'>
                    {tableLabel[r.table] ?? r.table}
                  </td>
                  <td className='py-2 pr-3 text-gray-12'>
                    {r.environment === 'sandbox' ? t`Sandbox` : t`App`}
                  </td>
                  <td className='py-2 pr-3 text-gray-12'>{t`${months} months`}</td>
                  <td className='py-2 text-gray-12'>
                    {r.archive && r.archiveYears
                      ? t`${years} years, locked`
                      : t`Not archived`}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </Table>
        <p className='text-12 text-gray-9'>
          {t`To change these periods, contact Ezofis support.`}
        </p>
      </div>
    </Modal>
  )
}
