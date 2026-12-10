import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import {
  MCP_TOOLSETS,
  mcpApi,
  mcpKeys,
  type McpSettingsUpdate,
  toMcpError,
} from '@/api/v6/mcp'
import Button from '@/components/base/button/Button'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import SettingSwitchRow from '@/components/base/inputs/SettingSwitchRow'
import Skeleton from '@/components/base/Skeleton'
import showToast from '@/components/base/toast/showToast'
import useIsViewOnly from '@/features/sandbox/useIsViewOnly'
import cn from '@/utils/cn'
import {
  canSave,
  fromSettings,
  isDirty,
  type McpSettingsForm,
  needsNotice,
  toggle,
  toUpdate,
} from './mcpModel'
import McpStepCard from './McpStepCard'
import useMcpLabels from './useMcpLabels'

/**
 * The organization part of Settings > MCP (design 4.4), as four steps: the switch
 * with the AI-provider notice, the roles that may use MCP, the toolsets allowed
 * with read-only mode, and Save. Tenant Admins only; the server checks it as well.
 */
export default function McpOrganizationSettings() {
  const { t } = useLingui()
  // Trial ended (view only): settings can be read, not saved.
  const viewOnly = useIsViewOnly()
  const labels = useMcpLabels()
  const client = useQueryClient()
  const settings = useQuery({
    queryFn: mcpApi.getSettings,
    queryKey: mcpKeys.settings,
    retry: false,
  })
  const [form, setForm] = useState<McpSettingsForm | null>(null)

  const data = settings.data
  useEffect(() => {
    if (data) setForm(fromSettings(data))
  }, [data])

  const save = useMutation({
    mutationFn: (body: McpSettingsUpdate) => mcpApi.updateSettings(body),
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
      // Switching off or narrowing access changes what the key list means.
      void client.invalidateQueries({ queryKey: mcpKeys.orgKeys })
      showToast({ message: t`MCP settings saved.`, variant: 'success' })
    },
  })

  if (settings.isLoading) return <Skeleton className='h-48' />
  if (settings.isError || !data || !form)
    return (
      <div className='flex items-center gap-2 text-13 text-gray-11'>
        <span>{t`Could not load the MCP settings.`}</span>
        <Button
          color='gray'
          label={t`Try again`}
          size='xs'
          variant='outline'
          onClick={() => void settings.refetch()}
        />
      </div>
    )

  const set = (patch: Partial<McpSettingsForm>) =>
    setForm((f) => (f ? { ...f, ...patch } : f))
  const busy = save.isPending
  const showTick = needsNotice(data, form)
  const ackBy = data.acknowledgedBy
  // Green once the notice has been accepted; orange while it still needs a tick.
  const accepted = Boolean(ackBy) && !showTick
  const ackAt = data.acknowledgedAt ? labels.date(data.acknowledgedAt) : ''

  // Roles and toolsets only matter once MCP is on, so they wait for step 1.
  // While MCP is off they show unticked; the saved choices come back when it
  // is switched on, and nothing is lost if the admin saves with it off.
  const locked = !form.enabled
  const total = MCP_TOOLSETS.length
  const picked = locked ? 0 : form.toolsets.length
  const allTools = picked === total
  const dirty = isDirty(data, form)

  return (
    <div className='space-y-3'>
      <p className='text-14 leading-5! font-semibold text-gray-12'>
        {t`Turn on MCP for your organization`}
        <span className='ml-2 text-12 font-normal text-gray-10'>
          {t`· 4 steps · for Tenant Admins`}
        </span>
      </p>

      {!data.platformEnabled ? (
        <p
          className='rounded-xl border border-gray-4 bg-gray-2 p-3 text-13 text-gray-11'
          data-testid='mcp-platform-off'
          role='note'
        >
          {t`MCP is not available on this EZOFIS environment yet. You can prepare the settings; keys work once EZOFIS switches it on.`}
        </p>
      ) : null}

      <McpStepCard
        description={t`When off, every MCP key in your organization is refused. Keys are kept, so switching on again restores them.`}
        done={form.enabled}
        step={1}
        title={t`Allow MCP for this organization`}
        headerAsLabel
        trailing={
          <InputSwitch
            checked={form.enabled}
            disabled={busy}
            onChange={(v) => set({ acknowledged: false, enabled: v })}
          />
        }
      >
        <div
          data-testid='mcp-notice'
          role='note'
          className={cn(
            'space-y-2 rounded-xl border p-3 text-13 transition-colors duration-300',
            accepted
              ? 'border-green-6 bg-green-2 text-green-11'
              : 'border-orange-4 bg-orange-2 text-orange-11',
          )}
        >
          <p className='font-semibold'>{t`Before you turn it on`}</p>
          <p>
            {t`When people use EZOFIS through a coding assistant, what they read and change in EZOFIS (documents, requests, form entries, comments, settings) is sent to that assistant's AI provider (for example Anthropic, OpenAI, GitHub) under the person's own agreement with that provider. EZOFIS does not control that provider. Only switch this on if your organization allows these tools.`}
          </p>
          {showTick ? (
            <div data-testid='mcp-notice-accept'>
              <InputCheckbox
                checked={form.acknowledged}
                disabled={busy}
                label={t`I have read this notice and my organization allows these tools.`}
                onChange={(v) => set({ acknowledged: v })}
              />
            </div>
          ) : null}
          {ackBy ? (
            <p className='text-12' data-testid='mcp-notice-accepted'>
              {t`Accepted by ${ackBy} on ${ackAt}.`}
            </p>
          ) : null}
        </div>
      </McpStepCard>

      <McpStepCard
        description={t`People in these roles can make MCP keys. What they can do with a key is still decided by their other permissions. No role has it until you tick it.`}
        disabled={locked}
        done={!locked && form.roleIds.length > 0}
        step={2}
        title={t`Who can connect`}
      >
        {data.roles.length ? (
          <div className='flex flex-wrap gap-2' data-testid='mcp-roles'>
            {data.roles.map((role) => {
              const on = !locked && form.roleIds.includes(role.id)
              return (
                <div
                  key={role.id}
                  className={cn(
                    'rounded-lg border px-3 py-2 transition-all duration-200 hover:border-primary-6 active:scale-[0.99]',
                    on
                      ? 'border-primary-6 bg-primary-2'
                      : 'border-gray-4 bg-surface',
                  )}
                >
                  <InputCheckbox
                    checked={on}
                    disabled={busy || locked}
                    label={role.name}
                    onChange={(v) =>
                      set({ roleIds: toggle(form.roleIds, role.id, v) })
                    }
                  />
                </div>
              )
            })}
          </div>
        ) : (
          <p className='text-13 text-gray-10'>{t`No roles found.`}</p>
        )}
      </McpStepCard>

      <McpStepCard
        description={t`Coding assistants can only use the toolsets ticked here, for everyone in your organization.`}
        disabled={locked}
        done={picked > 0}
        step={3}
        title={t`What assistants can use · ${picked} of ${total}`}
        trailing={
          <Button
            color='gray'
            disabled={busy || locked}
            label={allTools ? t`Clear all` : t`Select all`}
            size='xs'
            variant='outline'
            onClick={() => set({ toolsets: allTools ? [] : [...MCP_TOOLSETS] })}
          />
        }
      >
        {/* Each toolset is a hover row: -mx-2/px-2 keep the boxes on the same left edge, py-1 replaces the row gap. */}
        <div className='grid gap-x-2 md:grid-cols-3' data-testid='mcp-toolsets'>
          {MCP_TOOLSETS.map((name) => (
            <InputCheckbox
              checked={!locked && form.toolsets.includes(name)}
              disabled={busy || locked}
              key={name}
              label={labels.toolset[name]}
              className={cn(
                '-mx-2 rounded-md px-2 py-1 transition-all duration-200',
                !(busy || locked) && 'hover:bg-primary-3 active:scale-[0.99]',
              )}
              onChange={(v) =>
                set({ toolsets: toggle(form.toolsets, name, v) })
              }
            />
          ))}
        </div>
        <SettingSwitchRow
          checked={!locked && form.readOnlyKeys}
          disabled={busy || locked}
          help={t`Only read-only keys can be made, and existing read-and-write keys act as read-only.`}
          title={t`Read-only keys only`}
          onChange={(v) => set({ readOnlyKeys: v })}
        />
      </McpStepCard>

      <McpStepCard
        step={4}
        title={t`Save`}
        description={
          dirty
            ? t`You have changes. Nothing changes for anyone until you save.`
            : t`Nothing to save yet.`
        }
        trailing={
          <span className='flex flex-wrap gap-2'>
            <Button
              color='gray'
              disabled={!dirty || busy}
              label={t`Discard changes`}
              variant='outline'
              onClick={() => setForm(fromSettings(data))}
            />
            <Button
              data-testid='mcp-settings-save'
              disabled={viewOnly || !canSave(data, form)}
              label={t`Save`}
              loading={busy}
              onClick={() => save.mutate(toUpdate(data, form))}
            />
          </span>
        }
      />
    </div>
  )
}
