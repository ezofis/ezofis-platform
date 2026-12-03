import { useLingui } from '@lingui/react/macro'
import { useEffect, useMemo, useState } from 'react'
import type { Option } from '@/types/option'
import { testStorageConnection } from '@/api/connector'
import {
  getOnPremShare,
  getStorageTenantFolder,
  ON_PREM_SHARE_PROVIDER_CODE,
  type OnPremShareInput,
  saveOnPremShare,
  type ShareProtocol,
} from '@/api/v6/onPremShare'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import InputPassword from '@/components/base/inputs/password/InputPassword'
import cn from '@/utils/cn'

type CheckState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'ok' }
  | { kind: 'error'; message: string; title: string }

interface Props {
  connectorId: string | null
  isConnected: boolean
  onChanged: () => void
  /** After each test: the saved connector, and whether the share passed the check. */
  onChecked: (connectorId: string, account: string, connected: boolean) => void
}

const EXAMPLE_PATH: Record<ShareProtocol, string> = {
  ftp: 'ftp://files.company.com/finance/ap',
  nas: '\\\\nas01\\ap-invoices',
  sftp: 'sftp://files.company.com/finance/ap',
  smb: '\\\\fileserver01\\Finance\\AP',
}

const EMPTY: OnPremShareInput = {
  backup: false,
  domain: '',
  encrypt: true,
  impersonate: false,
  password: '',
  path: '',
  protocol: 'smb',
  username: '',
}

/** "\\server\share\AP" → "server › share › AP": the base the repository folders go under. */
const basePathLabel = (path: string) =>
  path
    .replace(/^[a-z]+:\/\//i, '')
    .split(/[\\/]+/)
    .filter(Boolean)
    .join(' › ')

/** A setting with its label and hint on the left and the switch on the right. */
const SwitchRow = ({
  checked,
  description,
  label,
  onChange,
}: {
  checked: boolean
  description: string
  label: string
  onChange: (value: boolean) => void
}) => (
  <div className='flex items-start justify-between gap-3'>
    <div className='min-w-0'>
      <p className='text-13 font-medium text-gray-12'>{label}</p>
      <p className='text-12 text-gray-10'>{description}</p>
    </div>
    <InputSwitch
      aria-label={label}
      checked={checked}
      className='mt-0.5 shrink-0'
      onChange={onChange}
    />
  </div>
)

/**
 * On-premise share (Windows share, NAS, SFTP, FTP) for AP documents: share type + path, optional impersonation,
 * "Protect documents" and "Back up to cloud". Test connection saves the share as an ONPREM_SHARE connector and has
 * the API write, read back and delete a check file there.
 */
const OnPremSharePanel = ({
  connectorId,
  isConnected,
  onChanged,
  onChecked,
}: Props) => {
  const { t } = useLingui()
  const [form, setForm] = useState<OnPremShareInput>(EMPTY)
  const [hasStoredPassword, setHasStoredPassword] = useState(false)
  const [check, setCheck] = useState<CheckState>(
    isConnected ? { kind: 'ok' } : { kind: 'idle' },
  )
  const [tenantFolder, setTenantFolder] = useState<{
    root: string
    tenantFolder: string
  } | null>(null)

  // The real EZOFIS/<tenant> folders for the "saved like this" preview.
  useEffect(() => {
    let active = true
    getStorageTenantFolder().then((folder) => {
      if (active) setTenantFolder(folder)
    })
    return () => {
      active = false
    }
  }, [])

  // Coming back to this step: show the saved share.
  useEffect(() => {
    if (!connectorId) return
    let active = true
    getOnPremShare(connectorId).then((saved) => {
      if (!active || !saved) return
      const { hasPassword, ...input } = saved
      setForm(input)
      setHasStoredPassword(hasPassword)
    })
    return () => {
      active = false
    }
  }, [connectorId])

  const protocolOptions = useMemo<Option[]>(
    () => [
      {
        description: t`Folder on a Windows server`,
        id: 'smb',
        name: t`Windows share`,
      },
      { description: t`Synology, QNAP or similar`, id: 'nas', name: t`NAS` },
      {
        description: t`Secure file transfer server`,
        id: 'sftp',
        name: t`SFTP`,
      },
      { description: t`File transfer server`, id: 'ftp', name: t`FTP` },
    ],
    [t],
  )

  const update = (patch: Partial<OnPremShareInput>) => {
    setForm((current) => ({ ...current, ...patch }))
    if (check.kind !== 'checking') setCheck({ kind: 'idle' })
    onChanged()
  }

  const isSmb = form.protocol === 'smb'
  const base = basePathLabel(form.path)

  const runCheck = async () => {
    if (!form.path.trim()) {
      setCheck({
        kind: 'error',
        message: t`Enter the share path to continue.`,
        title: t`Share path is missing`,
      })
      return
    }
    if (
      form.impersonate &&
      (!form.username.trim() || (!form.password && !hasStoredPassword))
    ) {
      setCheck({
        kind: 'error',
        message: t`Enter a username and password, or turn off impersonation.`,
        title: t`Sign-in details are missing`,
      })
      return
    }

    setCheck({ kind: 'checking' })
    try {
      const saved = await saveOnPremShare(form, connectorId)
      const result = await testStorageConnection(
        ON_PREM_SHARE_PROVIDER_CODE,
        saved.id,
      )
      if (result.payload?.succeeded) {
        setCheck({ kind: 'ok' })
        if (form.password) setHasStoredPassword(true)
        onChecked(saved.id, form.path.trim(), true)
        return
      }
      // The connector is kept so a retry updates it instead of adding another one.
      onChecked(saved.id, form.path.trim(), false)
      setCheck({
        kind: 'error',
        message:
          result.payload?.error ||
          result.error ||
          t`The share could not be used.`,
        title: t`Could not connect`,
      })
    } catch (error) {
      setCheck({
        kind: 'error',
        message: (error as Error).message,
        title: t`Could not save the share`,
      })
    }
  }

  return (
    <div className='space-y-4 rounded-lg border border-gray-4 bg-surface p-4'>
      {/* Share type + path */}
      <div className='grid grid-cols-1 gap-3 sm:grid-cols-[200px_1fr]'>
        <InputSelect
          label={t`Share type`}
          options={protocolOptions}
          value={protocolOptions.find((o) => o.id === form.protocol) ?? null}
          onChange={(option) =>
            option && update({ protocol: option.id as ShareProtocol })
          }
        />
        <InputText
          label={t`Share path`}
          placeholder={EXAMPLE_PATH[form.protocol]}
          value={form.path}
          onChange={(path) => update({ path })}
        />
      </div>

      {/* Where an invoice lands */}
      <div className='rounded-md bg-gray-2 px-3 py-2.5'>
        <p className='text-12 text-gray-10'>
          {t`An invoice will be saved like this.`}
        </p>
        <div className='mt-2 flex flex-wrap items-center gap-1.5 text-12 text-gray-12'>
          <span className='rounded-md bg-primary-2 px-2 py-0.5 font-medium text-gray-12'>
            {base || t`Your share path`}
          </span>
          <Icon className='size-3 text-gray-8' name='lucide:chevron-right' />
          <span>{tenantFolder?.root ?? 'EZOFIS'}</span>
          <Icon className='size-3 text-gray-8' name='lucide:chevron-right' />
          <span>{tenantFolder?.tenantFolder ?? t`Your tenant`}</span>
          <Icon className='size-3 text-gray-8' name='lucide:chevron-right' />
          <span>{t`Accounts Payable`}</span>
          <Icon className='size-3 text-gray-8' name='lucide:chevron-right' />
          <span>2026</span>
          <Icon className='size-3 text-gray-8' name='lucide:chevron-right' />
          <span>{t`December`}</span>
          <Icon className='size-3 text-gray-8' name='lucide:chevron-right' />
          <span className='font-medium'>INV-10482.pdf</span>
        </div>
      </div>

      <div className='grid grid-cols-1 gap-4 md:grid-cols-2'>
        {/* Access */}
        <div className='space-y-3 rounded-md border border-gray-4 p-3'>
          <div>
            <h4 className='text-13 font-semibold text-gray-12'>{t`Access`}</h4>
            <p className='text-12 text-gray-10'>
              {t`Optional — only if the share needs a specific account.`}
            </p>
          </div>
          <InputSwitch
            checked={form.impersonate}
            label={t`Impersonate a user`}
            onChange={(impersonate) => update({ impersonate })}
          />
          {form.impersonate ? (
            <div className='space-y-2.5'>
              {isSmb ? (
                <InputText
                  label={t`Domain`}
                  placeholder='CORP'
                  value={form.domain}
                  optional
                  onChange={(domain) => update({ domain })}
                />
              ) : null}
              <InputText
                autoComplete='off'
                label={t`Username`}
                value={form.username}
                onChange={(username) => update({ username })}
              />
              <InputPassword
                autoComplete='new-password'
                label={t`Password`}
                showPlaceholder={hasStoredPassword && !form.password}
                value={form.password}
                onChange={(password) => update({ password })}
              />
              <p className='text-12 text-gray-10'>
                {t`This account needs read and write permission on the share.`}
              </p>
            </div>
          ) : (
            <p className='text-12 text-gray-10'>
              {isSmb || form.protocol === 'nas'
                ? t`Off: the share is opened as a guest.`
                : t`Off: the server is opened with an anonymous sign-in.`}
            </p>
          )}
        </div>

        {/* Protection */}
        <div className='space-y-3 rounded-md border border-gray-4 p-3'>
          <div>
            <h4 className='text-13 font-semibold text-gray-12'>{t`Protection`}</h4>
            <p className='text-12 text-gray-10'>
              {t`Choose how documents on the share are kept.`}
            </p>
          </div>
          <SwitchRow
            checked={form.encrypt}
            description={t`Files can only be viewed in the app.`}
            label={t`Protect documents`}
            onChange={(encrypt) => update({ encrypt })}
          />
          <SwitchRow
            checked={form.backup}
            description={t`Keep a copy if the share goes offline.`}
            label={t`Back up to cloud`}
            onChange={(backup) => update({ backup })}
          />
        </div>
      </div>

      {/* Check */}
      <div
        className={cn(
          'flex items-center justify-between gap-3 rounded-md border px-3 py-2.5',
          check.kind === 'ok' && 'border-green-6 bg-green-1',
          check.kind === 'error' && 'border-red-6 bg-red-1',
          (check.kind === 'idle' || check.kind === 'checking') &&
            'border-gray-4 bg-gray-2',
        )}
      >
        <div className='flex min-w-0 items-start gap-2'>
          <Icon
            className={cn(
              'mt-0.5 size-4 shrink-0',
              check.kind === 'ok' && 'text-green-11',
              check.kind === 'error' && 'text-red-11',
              (check.kind === 'idle' || check.kind === 'checking') &&
                'text-gray-9',
            )}
            name={
              check.kind === 'ok'
                ? 'lucide:circle-check'
                : check.kind === 'error'
                  ? 'lucide:triangle-alert'
                  : 'lucide:plug'
            }
          />
          <div className='min-w-0'>
            <p
              className={cn(
                'text-13 font-medium',
                check.kind === 'ok' && 'text-green-11',
                check.kind === 'error' && 'text-red-11',
                (check.kind === 'idle' || check.kind === 'checking') &&
                  'text-gray-12',
              )}
            >
              {check.kind === 'ok'
                ? t`Connected`
                : check.kind === 'error'
                  ? check.title
                  : check.kind === 'checking'
                    ? t`Checking the share…`
                    : t`Not checked yet`}
            </p>
            <p className='text-12 break-words text-gray-10'>
              {check.kind === 'ok'
                ? t`Invoices can be saved to this share.`
                : check.kind === 'error'
                  ? check.message
                  : t`Test the connection to use this share.`}
            </p>
          </div>
        </div>
        <Button
          className='shrink-0'
          label={check.kind === 'ok' ? t`Test again` : t`Test connection`}
          loading={check.kind === 'checking'}
          size='sm'
          variant={check.kind === 'ok' ? 'outline' : 'solid'}
          onClick={runCheck}
        />
      </div>
    </div>
  )
}

OnPremSharePanel.displayName = 'OnPremSharePanel'
export default OnPremSharePanel
