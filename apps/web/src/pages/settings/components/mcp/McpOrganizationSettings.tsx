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
import SettingSwitchRow from '@/components/base/inputs/SettingSwitchRow'
import Skeleton from '@/components/base/Skeleton'
import showToast from '@/components/base/toast/showToast'
import {
  canSave,
  fromSettings,
  isDirty,
  type McpSettingsForm,
  needsNotice,
  toggle,
  toUpdate,
} from './mcpModel'
import useMcpLabels from './useMcpLabels'

/**
 * The organization part of Settings > MCP (design 4.4): the switch with the
 * AI-provider notice, the roles that may use MCP, the toolsets allowed and
 * read-only mode. Tenant Admins only; the server checks it as well.
 */
export default function McpOrganizationSettings() {
  const { t } = useLingui()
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
  const ackAt = data.acknowledgedAt ? labels.date(data.acknowledgedAt) : ''

  return (
    <div className='space-y-5'>
      <section aria-label={t`Organization`} className='space-y-3'>
        <h2 className='text-14 font-semibold text-gray-12'>{t`Organization`}</h2>
        {!data.platformEnabled ? (
          <p
            className='rounded-xl border border-gray-4 bg-gray-2 p-3 text-13 text-gray-11'
            data-testid='mcp-platform-off'
            role='note'
          >
            {t`MCP is not available on this EZOFIS environment yet. You can prepare the settings; keys work once EZOFIS switches it on.`}
          </p>
        ) : null}
        <SettingSwitchRow
          checked={form.enabled}
          disabled={busy}
          help={t`When off, every MCP key in your organization is refused. Keys are kept, so switching on again restores them.`}
          title={t`Allow MCP for this organization`}
          onChange={(v) => set({ acknowledged: false, enabled: v })}
        />
        <div
          className='space-y-2 rounded-xl border border-orange-4 bg-orange-2 p-3 text-13 text-orange-11'
          data-testid='mcp-notice'
          role='note'
        >
          <p>
            {t`When people use EZOFIS through a coding assistant, what they read and change in EZOFIS (documents, requests, form entries, comments, settings) is sent to that assistant's AI provider (for example Anthropic, OpenAI, GitHub) under the person's own agreement with that provider. EZOFIS does not control that provider. Only switch this on if your organization allows these tools.`}
          </p>
          {ackBy ? (
            <p className='text-12' data-testid='mcp-notice-accepted'>
              {t`Accepted by ${ackBy} on ${ackAt}.`}
            </p>
          ) : null}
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
        </div>
      </section>

      <section aria-label={t`Who can use it`} className='space-y-2'>
        <h2 className='text-14 font-semibold text-gray-12'>{t`Who can use it`}</h2>
        <p className='text-12 text-gray-10'>
          {t`People in these roles can make MCP keys. What they can do with a key is still decided by their other permissions. No role has it until you tick it.`}
        </p>
        {data.roles.length ? (
          <div className='grid gap-2 md:grid-cols-2' data-testid='mcp-roles'>
            {data.roles.map((role) => (
              <InputCheckbox
                checked={form.roleIds.includes(role.id)}
                disabled={busy}
                key={role.id}
                label={role.name}
                onChange={(v) =>
                  set({ roleIds: toggle(form.roleIds, role.id, v) })
                }
              />
            ))}
          </div>
        ) : (
          <p className='text-13 text-gray-10'>{t`No roles found.`}</p>
        )}
      </section>

      <section aria-label={t`Toolsets available`} className='space-y-2'>
        <h2 className='text-14 font-semibold text-gray-12'>{t`Toolsets available`}</h2>
        <p className='text-12 text-gray-10'>
          {t`Coding assistants can only use the toolsets ticked here, for everyone in your organization.`}
        </p>
        <div className='grid gap-2 md:grid-cols-3' data-testid='mcp-toolsets'>
          {MCP_TOOLSETS.map((name) => (
            <InputCheckbox
              checked={form.toolsets.includes(name)}
              disabled={busy}
              key={name}
              label={labels.toolset[name]}
              onChange={(v) =>
                set({ toolsets: toggle(form.toolsets, name, v) })
              }
            />
          ))}
        </div>
      </section>

      <section aria-label={t`Read-only`} className='space-y-2'>
        <SettingSwitchRow
          checked={form.readOnlyKeys}
          disabled={busy}
          help={t`Only read-only keys can be made, and existing read-and-write keys act as read-only.`}
          title={t`Read-only keys only`}
          onChange={(v) => set({ readOnlyKeys: v })}
        />
      </section>

      <div className='flex flex-wrap gap-2'>
        <Button
          data-testid='mcp-settings-save'
          disabled={!canSave(data, form)}
          label={t`Save`}
          loading={busy}
          onClick={() => save.mutate(toUpdate(data, form))}
        />
        <Button
          color='gray'
          disabled={!isDirty(data, form) || busy}
          label={t`Discard changes`}
          variant='outline'
          onClick={() => setForm(fromSettings(data))}
        />
      </div>
    </div>
  )
}
