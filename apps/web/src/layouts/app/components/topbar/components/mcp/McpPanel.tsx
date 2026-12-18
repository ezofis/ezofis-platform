import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import {
  MCP_TOOLSETS,
  mcpApi,
  mcpKeys,
  type McpSettings,
  type McpStatus,
  toMcpError,
} from '@/api/v6/mcp'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import showToast from '@/components/base/toast/showToast'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import { PLAYGROUND_URL } from '@/components/playground/ApiPlayground'
import useSandboxStore from '@/features/sandbox/useSandboxStore'
import {
  fromSettings,
  toUpdate,
} from '@/pages/settings/components/mcp/mcpModel'
import useMcpLabels from '@/pages/settings/components/mcp/useMcpLabels'
import {
  type McpSettingsTab,
  openMcpSettings,
} from '@/pages/settings/helpers/openMcpSettings'
import authUserStore from '@/stores/authUserStore'
import cn from '@/utils/cn'
import { isAdminRole, isAnyPermissionVisible } from '@/utils/sessionPermissions'
import McpPanelConnect from './McpPanelConnect'
import { MCP_TOOLS } from './mcpTools'
import useMcpConnections from './useMcpConnections'

type McpRole = McpSettings['roles'][number]

/**
 * The top bar's "AI tools (MCP)" pop-up: connect an AI tool in three steps, see what is
 * connected, and what it can do. When MCP is off, an Admin can switch it on right here
 * (with the provider notice); everyone else is told to ask an Admin.
 */
export default function McpPanel({
  status,
  onClose,
}: {
  status: McpStatus
  onClose: () => void
}) {
  const { t } = useLingui()
  const isAdmin = isAdminRole(authUserStore((s) => s.session?.role))
  const sessionPermissions = authUserStore((s) => s.session?.permissionKeys)
  // The API Playground shows for Admins, and for roles that have it on Settings > Roles & Permissions.
  const canPlayground =
    isAdmin || isAnyPermissionVisible(['api-playground'], sessionPermissions)
  const connections = useMcpConnections(status)
  const settings = useQuery({
    enabled: isAdmin,
    queryFn: mcpApi.getSettings,
    queryKey: mcpKeys.settings,
    retry: false,
  })
  const roleName = authUserStore((s) => s.session?.role)
  const myRole = findRole(settings.data, roleName)
  const sandbox = status.environment === 'sandbox'
  const where = sandbox ? t`Sandbox` : t`App`
  // Whether MCP is on for the organization and this person may use it.
  const enabled = status.organizationEnabled && status.canUse

  const goSettings = (to: McpSettingsTab) => {
    onClose()
    openMcpSettings(to)
  }

  const header = (
    <div className='space-y-1 border-b border-gray-4 px-4 pt-3 pb-3'>
      <div className='flex items-center gap-2'>
        <AiBrandIcon className='size-4' />
        <h2 className='mr-auto flex items-center gap-2 text-14 leading-5 font-semibold text-gray-12'>
          {t`Connect an AI tool to EZOFIS`}
          <Badge
            color='gray'
            label={sandbox ? t`Sandbox` : t`Live`}
            className={
              sandbox
                ? 'bg-secondary-3 text-secondary-11'
                : 'bg-primary-3 text-primary-11'
            }
          />
        </h2>
        {isAdmin ? null : (
          <Badge
            className='rounded-full'
            color={enabled ? 'green' : 'orange'}
            label={enabled ? t`Enabled` : t`Needs to be enabled`}
          />
        )}
        <IconButton
          ariaLabel={t`MCP settings`}
          color='gray'
          icon='lucide:settings'
          size='sm'
          tooltip={t`MCP settings`}
          variant='ghost'
          onClick={() => goSettings(isAdmin ? 'setup' : 'connect')}
        />
        <IconButton
          ariaLabel={t`Close`}
          color='gray'
          icon='lucide:x'
          size='sm'
          variant='ghost'
          onClick={onClose}
        />
      </div>
      <p className='text-12 text-gray-11'>
        {t`Pick the assistant you use. It can then build agents, workflows, folders, reports and dashboards for you.`}
      </p>
    </div>
  )

  // The summary line of the team's design: toolsets (Admins), tools and keys.
  const toolsetsOn = settings.data?.toolsetsAllowed.length
  const toolsetTotal = MCP_TOOLSETS.length
  const usedCount = connections.used.length
  const keyCount = connections.list.filter((c) => c.kind === 'key').length
  const summary = !status.organizationEnabled
    ? t`MCP is off · every key is refused`
    : [
        toolsetsOn === undefined
          ? null
          : t`${toolsetsOn} of ${toolsetTotal} toolsets on`,
        t`${keyCount} active keys`,
        t`${usedCount} connected`,
      ]
        .filter(Boolean)
        .join(' · ')

  const footer = (
    <div className='flex flex-wrap items-center justify-between gap-2 rounded-b-lg border-t border-gray-3 bg-gray-1 px-4 py-2.5 text-12 text-gray-11'>
      <span>{summary}</span>
      <button
        className='inline-flex items-center gap-1 font-medium text-primary-11 transition-colors hover:text-primary-12 hover:underline active:scale-[0.98]'
        type='button'
        onClick={() => goSettings(isAdmin ? 'setup' : 'connect')}
      >
        <Icon className='size-3.5' name='lucide:settings' />
        {t`Open MCP settings`}
        <Icon className='size-3.5' name='lucide:arrow-right' />
      </button>
    </div>
  )

  // At the bottom of the scrolling part: the API Playground site, in a new tab.
  const developers = canPlayground ? (
    <div className='mt-4 border-t border-gray-4 pt-4 pr-3'>
      <p className='mb-2 text-13 leading-5 font-semibold text-gray-12'>
        {t`For developers`}
      </p>
      <a
        className='group flex w-full items-center gap-3 rounded-lg border border-primary-5 bg-primary-2 p-3 transition-colors hover:border-primary-9 active:scale-[0.99]'
        data-testid='mcp-topbar-try-playground'
        href={PLAYGROUND_URL}
        rel='noopener noreferrer'
        target='_blank'
      >
        <span className='flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary-9 text-white'>
          <Icon className='size-4' name='lucide:code' />
        </span>
        <span className='min-w-0 flex-1 space-y-0.5'>
          <span className='block text-13 leading-5 font-semibold text-gray-12'>{t`API Playground`}</span>
          <span className='block text-12 leading-4 text-gray-11'>
            {t`Try EZOFIS REST requests live with a key, then use the matching MCP tool.`}
          </span>
        </span>
        <span className='inline-flex shrink-0 items-center gap-1.5 rounded-md bg-primary-9 px-3 py-1.5 text-12 font-medium text-white transition-colors group-hover:bg-primary-10'>
          {t`Try Playground`}
          <Icon className='size-3.5' name='lucide:external-link' />
        </span>
      </a>
    </div>
  ) : null

  let body: React.ReactNode
  if (!status.organizationEnabled) {
    body = isAdmin ? (
      <div className='space-y-4'>
        <OrgSwitch myRole={myRole} where={where} settings={settings.data} />
        <ToolTiles locked />
      </div>
    ) : (
      <Blocked
        icon='lucide:lock'
        text={t`An Admin turns it on in Settings › MCP, for Sandbox and Live separately.`}
        title={t`MCP is off for this ${where}`}
      />
    )
  } else if (!status.keysAllowed) {
    body = <PlanBlocked />
  } else if (!status.canUse) {
    body = (
      <Blocked
        icon='lucide:user-lock'
        text={t`MCP is on, but your role does not have "MCP" access yet. An Admin turns it on in Settings › Roles & Permissions.`}
        title={t`Your role can't use MCP yet`}
      >
        {isAdmin && myRole && settings.data ? (
          <AllowMyRole role={myRole} settings={settings.data} />
        ) : null}
      </Blocked>
    )
  } else {
    body = (
      <McpPanelConnect
        connections={connections}
        status={status}
        admin={
          isAdmin ? (
            <OrgSwitch myRole={myRole} where={where} settings={settings.data} />
          ) : null
        }
        onManageKeys={() => goSettings('connect')}
      />
    )
  }

  return (
    <div
      aria-label={t`AI tools (MCP)`}
      className='flex flex-col'
      data-testid='mcp-topbar-panel'
      role='dialog'
    >
      {header}
      <div className='ez-scrollbar min-h-0 flex-1 [scrollbar-gutter:stable] overflow-y-auto py-2.5 pr-px pl-4'>
        {body}
        {developers}
      </div>
      {footer}
    </div>
  )
}

/** The signed-in person's role in the MCP role list, matched by name. */
const findRole = (
  settings: McpSettings | undefined,
  roleName?: null | string,
) =>
  roleName
    ? settings?.roles.find(
        (r) => r.name.toLowerCase() === roleName.toLowerCase(),
      )
    : undefined

const withRole = (ids: string[], role: McpRole | undefined) =>
  role && !ids.includes(role.id) ? [...ids, role.id] : ids

/** MCP is on but the Admin's own role lacks "Use MCP": add it in one click. */
function AllowMyRole({
  role,
  settings,
}: {
  role: McpRole
  settings: McpSettings
}) {
  const { t } = useLingui()
  const labels = useMcpLabels()
  const client = useQueryClient()
  const save = useMutation({
    mutationFn: () => {
      const form = fromSettings(settings)
      return mcpApi.updateSettings(
        toUpdate(settings, { ...form, roleIds: withRole(form.roleIds, role) }),
      )
    },
    onError: (e) => {
      const err = toMcpError(e)
      showToast({
        message: labels.error(
          err.code,
          err.serverMessage ||
            t`That did not work. Nothing was saved. Try again.`,
        ),
        variant: 'error',
      })
    },
    onSuccess: (next) => {
      client.setQueryData(mcpKeys.settings, next)
      void client.invalidateQueries({ queryKey: mcpKeys.status })
      const roleName = role.name
      showToast({
        message: t`${roleName} can now use MCP.`,
        variant: 'success',
      })
    },
  })
  const roleName = role.name
  return (
    <Button
      className='w-full'
      icon='lucide:user-check'
      label={t`Let my role (${roleName}) use MCP`}
      loading={save.isPending}
      size='sm'
      onClick={() => save.mutate()}
    />
  )
}

function Blocked({
  children,
  icon,
  text,
  title,
}: {
  children?: React.ReactNode
  icon: string
  text: string
  title: string
}) {
  return (
    <div className='flex flex-col items-center gap-2 py-4 text-center'>
      <span className='flex size-11 items-center justify-center rounded-full bg-gray-2 text-gray-10 ring-1 ring-gray-3'>
        <Icon className='size-5' name={icon} />
      </span>
      <p className='text-13 font-semibold text-gray-12'>{title}</p>
      <p className='max-w-xs text-12 text-gray-11'>{text}</p>
      {children ? <div className='mt-1 w-full'>{children}</div> : null}
    </div>
  )
}

/**
 * The team's "Allow MCP" switch, for Admins. Switching on needs the provider notice ticked
 * (the server checks it too); switching off asks first, because every key stops working.
 */
function OrgSwitch({
  myRole,
  settings,
}: {
  myRole: McpRole | undefined
  settings: McpSettings | undefined
  where?: string
}) {
  const { t } = useLingui()
  const labels = useMcpLabels()
  const client = useQueryClient()
  const [ack, setAck] = useState(false)
  const [confirmOff, setConfirmOff] = useState(false)
  // The switch was flipped before the notice was ticked.
  const [needAck, setNeedAck] = useState(false)
  const save = useMutation({
    mutationFn: (enabled: boolean) => {
      if (!settings) throw new Error('settings not loaded')
      const form = fromSettings(settings)
      return mcpApi.updateSettings(
        toUpdate(settings, {
          ...form,
          acknowledged: enabled,
          enabled,
          // "Enable MCP and start": the Admin's own role may use it right away.
          roleIds: enabled ? withRole(form.roleIds, myRole) : form.roleIds,
        }),
      )
    },
    onError: (e) => {
      const err = toMcpError(e)
      showToast({
        message: labels.error(
          err.code,
          err.serverMessage ||
            t`That did not work. Nothing was saved. Try again.`,
        ),
        variant: 'error',
      })
    },
    onSuccess: (next) => {
      client.setQueryData(mcpKeys.settings, next)
      void client.invalidateQueries({ queryKey: mcpKeys.status })
      void client.invalidateQueries({ queryKey: mcpKeys.orgKeys })
      setConfirmOff(false)
      setAck(false)
      showToast({
        message: next.enabled ? t`MCP is on.` : t`MCP is off. Keys are kept.`,
        variant: 'success',
      })
    },
  })

  if (!settings) return null
  const on = settings.enabled
  const acceptedBy = settings.acknowledgedBy
  const acceptedAt = settings.acknowledgedAt
    ? labels.date(settings.acknowledgedAt)
    : ''

  if (on)
    return (
      <div className='space-y-3 rounded-lg border border-green-6 bg-green-2 p-4'>
        <div className='flex items-start gap-3'>
          <Icon
            className='mt-0.5 size-5 shrink-0 text-green-11'
            name='lucide:circle-check'
          />
          <div className='min-w-0 flex-1 space-y-1'>
            <p className='text-14 leading-5 font-semibold text-gray-12'>
              {t`Allow MCP for this organization`}
            </p>
            <p className='text-12 leading-5 text-green-11'>
              {t`On. AI tools can connect with keys from your organization.`}
            </p>
            {settings.acknowledgedBy ? (
              <p className='pt-1 text-12 leading-5 text-green-11'>
                {t`Accepted by ${acceptedBy} on ${acceptedAt}. Switch off any time: every MCP key is refused, keys are kept.`}
              </p>
            ) : null}
          </div>
          <InputSwitch
            aria-label={t`Allow MCP for this organization`}
            disabled={save.isPending}
            checked
            onChange={(v) => !v && setConfirmOff(true)}
          />
        </div>
        {confirmOff ? (
          <div className='flex flex-wrap items-center gap-2 border-t border-green-6 pt-2 text-12 text-gray-11'>
            <span className='min-w-0 flex-1'>
              {t`Turn MCP off? Every MCP key and signed-in tool stops working.`}
            </span>
            <Button
              color='gray'
              label={t`Cancel`}
              size='xs'
              variant='outline'
              onClick={() => setConfirmOff(false)}
            />
            <Button
              color='red'
              label={t`Turn off`}
              loading={save.isPending}
              size='xs'
              onClick={() => save.mutate(false)}
            />
          </div>
        ) : null}
      </div>
    )

  return (
    <div className='space-y-4 rounded-lg border border-orange-4 bg-orange-2 p-4'>
      <div className='flex items-start gap-3'>
        <Icon
          className='mt-0.5 size-5 shrink-0 text-orange-11'
          name='lucide:circle-alert'
        />
        <div className='min-w-0 flex-1 space-y-1'>
          <p className='text-14 leading-5 font-semibold text-gray-12'>
            {t`Allow MCP for this organization`}
          </p>
          <p className='text-12 leading-5 text-orange-11'>
            {t`Off. Every MCP key in your organization is refused until you allow it.`}
          </p>
        </div>
        <InputSwitch
          aria-label={t`Allow MCP for this organization`}
          checked={false}
          disabled={save.isPending}
          onChange={(v) => {
            if (!v) return
            if (ack) save.mutate(true)
            else setNeedAck(true)
          }}
        />
      </div>
      <div className='space-y-3 rounded-md border border-orange-4 bg-surface p-4'>
        <p className='text-13 leading-5 font-semibold text-gray-12'>{t`Before you turn it on`}</p>
        <p className='text-12 leading-5 text-gray-11'>
          {t`Your AI tool sends the EZOFIS data it reads or changes to its provider (for example Anthropic or OpenAI) under their terms, which EZOFIS does not control.`}
        </p>
        <div className='flex flex-wrap items-center justify-between gap-3'>
          <div
            className={cn(
              'rounded-md transition-colors',
              needAck && !ack && 'bg-red-2 p-1.5 ring-1 ring-red-6',
            )}
          >
            <InputCheckbox
              checked={ack}
              label={t`My organization allows these tools.`}
              onChange={(v) => {
                setAck(v)
                setNeedAck(false)
              }}
            />
            {needAck && !ack ? (
              <p className='mt-1 text-12 text-red-11' role='alert'>
                {t`Tick this first, then switch MCP on.`}
              </p>
            ) : null}
          </div>
          <Button
            className='ml-auto'
            disabled={!ack}
            icon='lucide:sparkles'
            label={t`Enable MCP and start`}
            loading={save.isPending}
            size='sm'
            variant='outline'
            onClick={() => save.mutate(true)}
          />
        </div>
      </div>
    </div>
  )
}

/** A Live App whose trial ended: keys, and so MCP, need a plan. */
function PlanBlocked() {
  const { t } = useLingui()
  const openUpgrade = useSandboxStore((s) => s.openUpgrade)
  return (
    <Blocked
      icon='lucide:lock'
      text={t`AI tools connect to your Sandbox now, and to your live App once it has a plan.`}
      title={t`Live connects once you buy a plan`}
    >
      <Button
        className='w-full'
        icon='lucide:zap'
        label={t`Upgrade`}
        size='sm'
        onClick={openUpgrade}
      />
    </Blocked>
  )
}

/** The tools, shown locked while MCP is off (the team's "Locked until MCP is on"). */
function ToolTiles({ locked }: { locked?: boolean }) {
  const { t } = useLingui()
  return (
    <div className='grid grid-cols-2 items-stretch gap-3 sm:grid-cols-3'>
      {MCP_TOOLS.map((tool) => (
        <div
          aria-disabled={locked}
          className='flex h-full flex-col justify-between gap-3 rounded-xl border border-gray-3 bg-surface p-3 opacity-60'
          key={tool.id}
        >
          <span className='flex items-center gap-2.5'>
            <span className='flex size-8 shrink-0 items-center justify-center rounded-lg border border-gray-3 bg-surface'>
              <Icon className='size-4' name={tool.icon} />
            </span>
            <span className='min-w-0 flex-1 text-13 leading-4 font-semibold text-gray-12'>
              {tool.short}
            </span>
          </span>
          <span className='text-12 leading-4 text-gray-10'>{t`Locked until MCP is on`}</span>
        </div>
      ))}
    </div>
  )
}
