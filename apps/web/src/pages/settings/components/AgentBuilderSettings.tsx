import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import {
  type AgentBuilderSettingsPatch,
  agentSettingsApi,
  agentSettingsKey,
  type SettingValue,
  toSettingsError,
} from '@/api/v6/agentSettings'
import Button from '@/components/base/button/Button'
import InputNumber from '@/components/base/inputs/InputNumber'
import SettingSwitchRow from '@/components/base/inputs/SettingSwitchRow'
import Skeleton from '@/components/base/Skeleton'
import showToast from '@/components/base/toast/showToast'
import {
  type AgentSettingsForm as FormState,
  fromSettings,
  settingsPatch,
} from './agentBuilderSettingsModel'
import AgentOwnModels from './AgentOwnModels'
import SettingsPageHeader from './SettingsPageHeader'

interface Props {
  /** Administrators can connect the account's own AI models. */
  canManageModels?: boolean
  onBack: () => void
  /** Opens the existing roles screen (no separate role system for agents). */
  onOpenRoles?: () => void
}

/**
 * Settings → Agent Builder (design 3.5, contract settings-api.md): whether
 * agents need a passing evaluation before a change goes live, and the
 * account's pass rules. Everyone who can see agents can read the rules;
 * only people with `manage` can change them (`can_change` from the server).
 * Agents may ask for more than these values, never less.
 */
export default function AgentBuilderSettings({
  canManageModels,
  onBack,
  onOpenRoles,
}: Props) {
  const { t } = useLingui()
  const client = useQueryClient()
  const settings = useQuery({
    queryFn: agentSettingsApi.get,
    queryKey: agentSettingsKey,
    retry: false,
  })
  const [form, setForm] = useState<FormState | null>(null)
  const [issues, setIssues] = useState<Record<string, string>>({})

  const data = settings.data
  useEffect(() => {
    if (data) setForm(fromSettings(data))
  }, [data])

  const save = useMutation({
    mutationFn: (patch: AgentBuilderSettingsPatch) =>
      agentSettingsApi.update(patch),
    onError: (e) => {
      const err = toSettingsError(e)
      setIssues(Object.fromEntries(err.issues.map((i) => [i.path, i.message])))
      showToast({
        message:
          err.code === 'forbidden'
            ? t`Only an administrator can change these settings.`
            : err.code === 'invalid'
              ? t`Some values are not valid. Nothing was saved.`
              : t`That did not work. Nothing was saved. Try again.`,
        variant: 'error',
      })
    },
    onSuccess: (next) => {
      setIssues({})
      client.setQueryData(agentSettingsKey, next)
      showToast({
        message: t`Agent Builder settings saved.`,
        variant: 'success',
      })
    },
  })

  const readOnly = !data?.canChange
  const withoutGate = data?.gate.agentsWithoutGate ?? 0
  const changedText = (count: number) =>
    count === 1 ? t`changed 1 setting` : t`changed ${count} settings`
  const patch = data && form ? settingsPatch(data, form) : {}
  const dirty = Object.keys(patch).length > 0
  const set = (key: keyof FormState, value: boolean | number | string) =>
    setForm((f) => (f ? { ...f, [key]: value } : f))

  const sourceText = (s: SettingValue) =>
    s.source === 'tenant' ? t`Set for your account` : t`EZOFIS default`

  return (
    <div className='flex h-full min-h-0 flex-col overflow-hidden'>
      <SettingsPageHeader title={t`Agent Builder`} onBack={onBack} />
      <main
        className='ez-scrollbar min-h-0 flex-1 overflow-y-auto bg-[var(--surface)] px-4 py-4'
        data-testid='agent-builder-settings'
      >
        <div className='mx-auto max-w-3xl space-y-5'>
          <div>
            <h1 className='text-16 font-semibold text-gray-12'>{t`Agent Builder`}</h1>
            <p className='text-13 text-gray-10'>
              {t`The rules every agent must meet before a change goes live. An agent may ask for more than these values, never less.`}
            </p>
          </div>

          {settings.isLoading ? (
            <Skeleton className='h-48' />
          ) : settings.isError || !data || !form ? (
            <div className='flex items-center gap-2 text-13 text-gray-11'>
              <span>{t`Could not load the Agent Builder settings.`}</span>
              <Button
                color='gray'
                label={t`Try again`}
                size='xs'
                variant='outline'
                onClick={() => void settings.refetch()}
              />
            </div>
          ) : (
            <>
              {readOnly ? (
                <div
                  className='rounded-xl border border-primary-4 bg-primary-2 p-3 text-13 text-primary-11'
                  data-testid='agent-settings-read-only'
                  role='note'
                >
                  {t`You can see these rules but not change them. Ask an administrator to change them.`}
                </div>
              ) : null}

              <section aria-label={t`Publishing`} className='space-y-3'>
                <h2 className='text-14 font-semibold text-gray-12'>{t`Publishing`}</h2>
                <SettingSwitchRow
                  checked={form.gateEnabled}
                  disabled={readOnly || save.isPending}
                  error={issues.gate_enabled}
                  help={t`A change goes live only after its evaluation passes the rules below. When off, saving a change makes it live at once.`}
                  title={t`Check before publishing`}
                  onChange={(v) => set('gateEnabled', v)}
                />
                {data.gate.agentsWithoutGate > 0 ? (
                  <p
                    className='rounded-lg border border-orange-4 bg-orange-2 p-2 text-12 text-orange-11'
                    data-testid='agent-settings-without-gate'
                    role='note'
                  >
                    {t`${withoutGate} agents save changes straight to live without an evaluation. Turn "Check before publishing" on to check them too.`}
                  </p>
                ) : null}
                {!data.gate.newAgents ? (
                  <p className='text-12 text-gray-10'>
                    {t`New agents also save straight to live, because checking was switched off for your account.`}
                  </p>
                ) : null}
              </section>

              <section aria-label={t`Pass rules`} className='space-y-3'>
                <h2 className='text-14 font-semibold text-gray-12'>{t`Pass rules`}</h2>
                <div className='grid gap-3 md:grid-cols-3'>
                  <InputNumber
                    decimalScale={1}
                    description={sourceText(data.thresholds.correctDecisions)}
                    disabled={readOnly || save.isPending}
                    error={issues.correct_decisions}
                    label={t`Correct decisions`}
                    suffix='%'
                    value={form.correctDecisions}
                    allowDecimal
                    onChange={(v) => set('correctDecisions', v)}
                  />
                  <InputNumber
                    decimalScale={1}
                    description={sourceText(data.thresholds.importantCases)}
                    disabled={readOnly || save.isPending}
                    error={issues.important_cases}
                    label={t`Important cases right`}
                    suffix='%'
                    value={form.importantCases}
                    allowDecimal
                    onChange={(v) => set('importantCases', v)}
                  />
                  <InputNumber
                    allowDecimal={false}
                    description={sourceText(data.thresholds.minCases)}
                    disabled={readOnly || save.isPending}
                    error={issues.min_cases}
                    label={t`Test cases for a first version`}
                    value={form.minCases}
                    onChange={(v) => set('minCases', v)}
                  />
                </div>
                <p className='text-12 text-gray-10'>
                  {t`Correct decisions: the share of test cases the agent gets right. Important cases: the share of cases marked important that must be right. A first version needs at least this many test cases.`}
                </p>
              </section>

              {!readOnly ? (
                <div className='flex flex-wrap gap-2'>
                  <Button
                    data-testid='agent-settings-save'
                    disabled={!dirty}
                    label={t`Save`}
                    loading={save.isPending}
                    onClick={() => save.mutate(patch)}
                  />
                  <Button
                    color='gray'
                    disabled={!dirty || save.isPending}
                    label={t`Discard changes`}
                    variant='outline'
                    onClick={() => {
                      setIssues({})
                      setForm(fromSettings(data))
                    }}
                  />
                  <Button
                    color='gray'
                    data-testid='agent-settings-defaults'
                    disabled={save.isPending}
                    label={t`Use the EZOFIS pass rules`}
                    variant='ghost'
                    onClick={() =>
                      save.mutate({
                        correct_decisions: null,
                        important_cases: null,
                        min_cases: null,
                      })
                    }
                  />
                </div>
              ) : null}

              {canManageModels ? <AgentOwnModels /> : null}

              {onOpenRoles ? (
                <p className='text-13 text-gray-11'>
                  {t`Who may build, publish and manage agents is set per role.`}{' '}
                  <button
                    className='font-medium text-primary-11 hover:underline'
                    type='button'
                    onClick={onOpenRoles}
                  >
                    {t`Open Roles & Permissions`}
                  </button>
                </p>
              ) : null}

              {data.recentChanges.length ? (
                <section aria-label={t`Recent changes`} className='space-y-2'>
                  <h2 className='text-14 font-semibold text-gray-12'>{t`Recent changes`}</h2>
                  <ul
                    className='divide-y divide-gray-3 rounded-xl border border-gray-4 text-12 text-gray-11'
                    data-testid='agent-settings-changes'
                  >
                    {data.recentChanges.map((c) => (
                      <li className='p-2' key={`${c.at}-${c.actor}`}>
                        {c.actor || t`Someone`} ·{' '}
                        {c.at ? new Date(c.at).toLocaleString() : ''} ·{' '}
                        {changedText(c.changes.length)}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </>
          )}
        </div>
      </main>
    </div>
  )
}
