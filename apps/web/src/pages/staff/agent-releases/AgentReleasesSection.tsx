import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import {
  type AgentReleaseRun,
  type AgentReleaseRunBody,
  type CurrentRelease,
  getAgentReleases,
  getAgentReleaseStatus,
  getAgentReleaseTenants,
  runAgentRelease,
} from '@/api/v6/agentReleases'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import Alert from '@/components/base/Alert'
import Badge, { type BadgeColor } from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import Card from '@/components/base/Card'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputNumber from '@/components/base/inputs/InputNumber'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSelectMultiple from '@/components/base/inputs/InputSelectMultiple'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import showToast from '@/components/base/toast/showToast'
import {
  clientOptions,
  failedTenantIds,
  idsOf,
  idsText,
  previousVersion,
  releaseErrorCode,
  type ReleaseTone,
  resultTone,
  startingDescription,
  type StatusRow,
  statusRows,
  tenantOptions as toTenantOptions,
} from './helpers'

const toneColor: Record<ReleaseTone, BadgeColor> = {
  danger: 'red',
  neutral: 'gray',
  success: 'green',
  warning: 'orange',
}

/**
 * Staff console: release an agent built and tested in the EZOFIS tenant to every client tenant (contracts/agent-builder/releases-api.md).
 * Preview first (nothing is written), then release; the result of every client is listed, failed clients can be re-run, and the status
 * table rolls one client back to the previous version. Each step that writes asks to be clicked twice (no dialogs).
 */
const AgentReleasesSection = () => {
  const { t } = useLingui()
  const client = useQueryClient()
  const [sourceSlug, setSourceSlug] = useState('ap-invoice-2')
  const [targetSlug, setTargetSlug] = useState('ap-invoice')
  const [name, setName] = useState('AP Invoice')
  // null = not touched yet: start from the released description once the release record has loaded.
  const [description, setDescription] = useState<null | string>(null)
  const [version, setVersion] = useState<number | string>('')
  const [onlyTenantIds, setOnlyTenantIds] = useState('')
  const [overwrite, setOverwrite] = useState(false)
  const [armed, setArmed] = useState<null | string>(null)
  const [run, setRun] = useState<AgentReleaseRun | null>(null)
  const [pickedSource, setPickedSource] = useState<null | string>(null)

  const info = useQuery({
    queryFn: getAgentReleases,
    queryKey: ['staff', 'agent-releases'],
    retry: false,
  })
  const tenants = useQuery({
    queryFn: getAgentReleaseTenants,
    queryKey: ['staff', 'agent-releases', 'tenants'],
    retry: false,
  })
  const status = useQuery({
    enabled: false,
    queryFn: getAgentReleaseStatus,
    queryKey: ['staff', 'agent-releases', 'status'],
    retry: false,
  })

  const releasedFailed = (failed: number) =>
    t`Released, but ${failed} clients failed`
  const releasedAll = (count: number) => t`Released to ${count} clients`
  const unknownText = (ids: string[]) => {
    const list = ids.join(', ')
    return t`Unknown tenant ids: ${list}`
  }
  const versionText = (n: null | number) => t`version ${n}`
  const rollBackText = (n: null | number) => t`Roll back to version ${n}`

  /** The API's error codes as sentences; anything else as the API says it. */
  const errorText = (e: AxiosError<{ error?: string }>) => {
    const code = releaseErrorCode(e?.response?.data)
    if (code === 'release_source_not_set')
      return t`No release source tenant is set (AgentBuilder__ReleaseSourceTenantId). Releases are off.`
    if (code === 'agent_builder_disabled')
      return t`Agent Builder is off on this server, so there is nothing to release.`
    if (code === 'agents_unavailable')
      return t`The agents service could not be reached. Try again in a minute.`
    return getV6ApiErrorMessage(
      e?.response?.data,
      t`Agent releases are not available here.`,
    )
  }

  const fail = (e: AxiosError<{ error?: string }>) =>
    showToast({
      message: getV6ApiErrorMessage(
        e.response?.data,
        t`The release could not run`,
      ),
      variant: 'error',
    })

  const release = useMutation({
    mutationFn: (body: AgentReleaseRunBody) => runAgentRelease(body),
    onError: fail,
    onSettled: () => setArmed(null),
    onSuccess: (data) => {
      setRun(data)
      if (data.apply) {
        client.invalidateQueries({ queryKey: ['staff', 'agent-releases'] })
        showToast({
          message: data.failed
            ? releasedFailed(data.failed)
            : releasedAll(data.tenants),
          variant: data.failed ? 'error' : 'success',
        })
      }
    },
  })

  const shownDescription =
    description ??
    startingDescription(info.data?.releases ?? [], targetSlug.trim())
  const body = (
    apply: boolean,
    over: Partial<AgentReleaseRunBody> = {},
  ): AgentReleaseRunBody => ({
    apply,
    description: shownDescription.trim() || undefined,
    name: name.trim() || undefined,
    overwriteTenantEdits: overwrite,
    sourceSlug: sourceSlug.trim(),
    targetSlug: targetSlug.trim(),
    version: typeof version === 'number' && version > 0 ? version : undefined,
    onlyTenantIds: onlyTenantIds.trim() || undefined,
    ...over,
  })

  /** A step that writes runs on the second click; the first one arms it. */
  const twice = (key: string, action: () => void) => {
    if (armed === key) action()
    else setArmed(key)
  }

  const rollBack = (row: StatusRow) => {
    const to = previousVersion(row)
    if (!to) return
    twice(`rollback:${row.tenantId}:${row.slug}`, () =>
      release.mutate(
        body(true, {
          sourceSlug: row.sourceSlug || sourceSlug,
          targetSlug: row.slug,
          version: to,
          onlyTenantIds: row.tenantId,
        }),
      ),
    )
  }

  if (info.isError) {
    return (
      <Alert
        text={errorText(info.error as AxiosError<{ error?: string }>)}
        variant='primary'
      />
    )
  }

  const off = info.isSuccess && !info.data.sourceTenantId
  const allTenants = tenants.data ?? []
  const words = { live: t`Live`, sandbox: t`Sandbox` }
  const clients = clientOptions(allTenants, words)
  const chosenIds = idsOf(onlyTenantIds)
  const chosen = clients.filter((o) => chosenIds.includes(o.id))
  const sourceName = allTenants.find((x) => x.isSource)?.name
  const tenantOptions = toTenantOptions(allTenants, words)
  const copyId = async () => {
    if (!pickedSource) return
    try {
      await navigator.clipboard.writeText(pickedSource)
      showToast({ message: t`Tenant id copied`, variant: 'success' })
    } catch {
      showToast({
        message: t`Could not copy; select the id below and copy it`,
        variant: 'error',
      })
    }
  }
  const ready = !off && sourceSlug.trim() !== '' && targetSlug.trim() !== ''
  const failed = failedTenantIds(run)

  return (
    <div className='space-y-4'>
      <Card title={t`Released agents`}>
        {off ? (
          <div className='space-y-3'>
            <Alert
              text={t`No release source tenant is set (AgentBuilder__ReleaseSourceTenantId). Releases are off.`}
              variant='primary'
            />
            <p className='text-12 text-gray-10'>
              {t`Pick the EZOFIS tenant where agents are built and tested, and copy its id for the setting AgentBuilder__ReleaseSourceTenantId on this server's API.`}
            </p>
            <div className='flex flex-wrap items-end gap-2'>
              <div className='min-w-72 flex-1'>
                <InputSelect
                  label={t`EZOFIS tenant`}
                  options={tenantOptions}
                  placeholder={t`Choose a tenant`}
                  value={
                    tenantOptions.find((o) => o.id === pickedSource) ?? null
                  }
                  onChange={(o) => setPickedSource(o ? String(o.id) : null)}
                />
              </div>
              <Button
                disabled={!pickedSource}
                label={t`Copy id`}
                variant='outline'
                onClick={copyId}
              />
            </div>
            {pickedSource && (
              <p className='font-mono text-12 text-gray-11 select-all'>
                {pickedSource}
              </p>
            )}
          </div>
        ) : info.data?.releases.length ? (
          <ul className='space-y-1 text-13'>
            {info.data.releases.map((r) => (
              <li key={r.target_slug}>
                <span className='font-medium'>{r.name}</span>{' '}
                <ReleaseLine release={r} />
              </li>
            ))}
          </ul>
        ) : (
          <p className='text-13 text-gray-10'>{t`Nothing released yet.`}</p>
        )}
        {!off && sourceName && <SourceLine name={sourceName} />}
      </Card>

      <Card title={t`Release an agent to every client`}>
        <p className='mb-4 text-12 text-gray-10'>
          {t`Copies the published version of an agent in the EZOFIS tenant into every client tenant with Agent Builder, one at a time. Clients see it as read-only. Preview first: it writes nothing.`}
        </p>
        <div className='grid gap-3 md:grid-cols-2'>
          <InputText
            description={t`The agent in the EZOFIS tenant`}
            label={t`Source agent`}
            value={sourceSlug}
            onChange={setSourceSlug}
          />
          <InputText
            description={t`The same in every client, for every version`}
            label={t`Agent id in clients`}
            value={targetSlug}
            onChange={setTargetSlug}
          />
          <InputText
            label={t`Name clients see`}
            value={name}
            onChange={setName}
          />
          <InputNumber
            allowDecimal={false}
            description={t`Empty = the published version. An earlier number rolls back.`}
            label={t`Version`}
            min={1}
            value={version}
            onChange={setVersion}
          />
          <div className='md:col-span-2'>
            <InputTextarea
              description={t`What clients read about this agent in their Agents list. Your own notes on the source agent are not shown to them.`}
              label={t`Description clients see`}
              maxLength={1000}
              rows={3}
              value={shownDescription}
              onChange={setDescription}
            />
          </div>
          <InputSelectMultiple
            description={t`Empty = every client with Agent Builder`}
            label={t`Only these clients`}
            options={clients}
            placeholder={t`Every client`}
            value={chosen}
            onChange={(v) => setOnlyTenantIds(idsText(v))}
          />
          <div className='flex items-end'>
            <InputCheckbox
              checked={overwrite}
              label={t`Replace changes made in a client after the last release`}
              onChange={setOverwrite}
            />
          </div>
        </div>
        <div className='mt-4 flex flex-wrap gap-2'>
          <Button
            disabled={!ready}
            label={t`Preview`}
            loading={release.isPending && armed === null}
            variant='outline'
            onClick={() => release.mutate(body(false))}
          />
          <Button
            disabled={!ready}
            loading={release.isPending && armed === 'release'}
            label={
              armed === 'release'
                ? onlyTenantIds.trim()
                  ? t`Click again to release to the listed clients`
                  : t`Click again to release to every client`
                : t`Release`
            }
            onClick={() => twice('release', () => release.mutate(body(true)))}
          />
          {failed && (
            <Button
              label={t`Use the failed clients`}
              variant='subtle'
              onClick={() => setOnlyTenantIds(failed)}
            />
          )}
        </div>
      </Card>

      {run && (
        <Card title={run.apply ? t`Release result` : t`Preview`}>
          <p className='mb-3 text-12 text-gray-10'>
            <RunLine run={run} />
          </p>
          {run.unknownTenantIds.length > 0 && (
            <Alert text={unknownText(run.unknownTenantIds)} variant='primary' />
          )}
          <ReleaseTable run={run} />
        </Card>
      )}

      <Card title={t`Status per client`}>
        <Button
          label={t`Load status`}
          loading={status.isFetching}
          variant='outline'
          onClick={() => status.refetch()}
        />
        {status.data && (
          <table className='mt-3 w-full text-left text-13'>
            <thead className='bg-gray-2 text-12 text-gray-10'>
              <tr>
                <th className='px-3 py-2 font-medium'>{t`Client`}</th>
                <th className='px-3 py-2 font-medium'>{t`Agent`}</th>
                <th className='px-3 py-2 font-medium'>{t`Release`}</th>
                <th className='px-3 py-2 font-medium'>{t`Client version`}</th>
                <th className='px-3 py-2 font-medium' />
              </tr>
            </thead>
            <tbody>
              {statusRows(status.data).map((row) => (
                <tr
                  className='border-t border-gray-3'
                  key={`${row.tenantId}:${row.slug}`}
                >
                  <td className='px-3 py-2'>{row.tenantName}</td>
                  {row.error ? (
                    <td className='px-3 py-2 text-red-11' colSpan={4}>
                      {row.error}
                    </td>
                  ) : row.slug ? (
                    <>
                      <td className='px-3 py-2'>{row.name}</td>
                      <td className='px-3 py-2'>
                        {row.releasedVersion
                          ? versionText(row.releasedVersion)
                          : '-'}
                      </td>
                      <td className='px-3 py-2'>
                        {row.publishedVersion ?? '-'}{' '}
                        {!row.matches && (
                          <Badge color='orange' label={t`changed`} />
                        )}
                      </td>
                      <td className='px-3 py-2 text-right'>
                        {previousVersion(row) && (
                          <Button
                            size='sm'
                            variant='subtle'
                            label={
                              armed === `rollback:${row.tenantId}:${row.slug}`
                                ? t`Click again to roll back`
                                : rollBackText(previousVersion(row))
                            }
                            onClick={() => rollBack(row)}
                          />
                        )}
                      </td>
                    </>
                  ) : (
                    <td className='px-3 py-2 text-gray-10' colSpan={4}>
                      {t`No released agents`}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  )
}

const SourceLine = ({ name }: { name: string }) => {
  const { t } = useLingui()
  return (
    <p className='mt-3 text-12 text-gray-10'>{t`Released from: ${name}`}</p>
  )
}

const ReleaseLine = ({ release }: { release: CurrentRelease }) => {
  const { t } = useLingui()
  const { source_slug: source, target_slug: target, version } = release
  return (
    <span className='text-gray-10'>
      {t`(${target} in clients, from ${source} version ${version})`}
    </span>
  )
}

const RunLine = ({ run }: { run: AgentReleaseRun }) => {
  const { t } = useLingui()
  const { tenants, version } = run
  const actions = Object.entries(run.actions)
    .map(([action, n]) => `${action}: ${n}`)
    .join(', ')
  return (
    <>
      {t`${tenants} clients`}
      {version ? ` · ${t`version ${version}`}` : ''}
      {' · '}
      {actions}
    </>
  )
}

const ReleaseTable = ({ run }: { run: AgentReleaseRun }) => {
  const { t } = useLingui()
  return (
    <table className='w-full text-left text-13'>
      <thead className='bg-gray-2 text-12 text-gray-10'>
        <tr>
          <th className='px-3 py-2 font-medium'>{t`Client`}</th>
          <th className='px-3 py-2 font-medium'>{t`What happens`}</th>
          <th className='px-3 py-2 font-medium'>{t`Client version`}</th>
          <th className='px-3 py-2 font-medium'>{t`Notes`}</th>
        </tr>
      </thead>
      <tbody>
        {run.results.map((r) => (
          <tr className='border-t border-gray-3' key={r.tenantId}>
            <td className='px-3 py-2'>{r.tenantName || r.tenantId}</td>
            <td className='px-3 py-2'>
              <Badge
                color={toneColor[resultTone(r)]}
                label={r.error ? t`failed` : (r.result?.action ?? '-')}
              />
              {r.result?.state && (
                <div className='mt-1 text-12 text-gray-10'>
                  {r.result.state}
                </div>
              )}
            </td>
            <td className='px-3 py-2'>{r.result?.published_version ?? '-'}</td>
            <td className='px-3 py-2 text-12 text-gray-11'>
              {[
                r.error,
                ...(r.result?.warnings ?? []),
                ...(r.result?.issues ?? []),
              ]
                .filter(Boolean)
                .join(' ')}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

AgentReleasesSection.displayName = 'AgentReleasesSection'
export default AgentReleasesSection
