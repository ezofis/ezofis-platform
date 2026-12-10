import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { MCP_TOOLSETS, mcpApi, mcpKeys } from '@/api/v6/mcp'
import Icon from '@/components/base/icon/Icon'
import Skeleton from '@/components/base/Skeleton'

/**
 * "At a glance" for Tenant Admins: what is saved for the organization right
 * now. It reads the same queries as the set-up and key lists, so it adds no
 * extra calls and never shows unsaved changes.
 */
export function McpGlance() {
  const { t } = useLingui()
  const settings = useQuery({
    queryFn: mcpApi.getSettings,
    queryKey: mcpKeys.settings,
    retry: false,
  })
  const keys = useQuery({
    queryFn: mcpApi.listOrgKeys,
    queryKey: mcpKeys.orgKeys,
    retry: false,
  })

  if (settings.isLoading) return <Skeleton className='h-40' />
  const data = settings.data
  if (!data) return null

  const allowed = data.toolsetsAllowed.length
  const total = MCP_TOOLSETS.length
  const roles = data.roles.filter((r) => r.allowed).map((r) => r.name)
  const rows: [string, string][] = [
    [t`MCP`, data.enabled ? t`On` : t`Off`],
    [t`Who can connect`, roles.length ? roles.join(', ') : '—'],
    [t`Toolsets`, t`${allowed} of ${total}`],
    [t`Access`, data.readOnlyKeys ? t`Read only` : t`Read and write`],
  ]
  if (keys.data) {
    const people = new Set(keys.data.map((k) => k.ownerEmail || k.ownerName))
    rows.push([t`Keys and apps`, String(keys.data.length)])
    rows.push([t`People connected`, String(people.size)])
  }

  return (
    <section
      aria-label={t`At a glance`}
      className='animate-in fade-in rounded-xl border border-gray-4 bg-surface p-4 shadow-sm duration-300'
      data-testid='mcp-glance'
    >
      <h2 className='mb-2 text-14 leading-5 font-semibold text-gray-12'>{t`At a glance`}</h2>
      <dl className='divide-y divide-gray-3 text-13'>
        {rows.map(([label, value]) => (
          <div className='flex justify-between gap-3 py-1.5' key={label}>
            <dt className='text-gray-10'>{label}</dt>
            <dd className='text-right font-medium text-gray-12'>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

/** A short list of tips beside the set-up (admins) or the connect steps (everyone). */
export function McpGoodToKnow({
  kind,
  signIn,
}: {
  kind: 'admin' | 'connect'
  /** Browser sign-in is on, so the "use sign-in" tip is true. */
  signIn?: boolean
}) {
  const { t } = useLingui()
  const tips =
    kind === 'admin'
      ? [
          t`Turning MCP off stops every connection at once. Keys are kept for when you turn it back on.`,
          t`Start with read only if you are unsure. You can allow changes later.`,
          t`Every call is logged. See it in Activity or Audit & Monitoring.`,
        ]
      : [
          ...(signIn
            ? [
                t`Use sign-in where you can. It needs no key and expires on its own.`,
              ]
            : []),
          t`Make one key per assistant or computer, so you can revoke one without breaking the others.`,
          t`Your assistant can only do what your EZOFIS role allows.`,
        ]

  return (
    <section
      aria-label={t`Good to know`}
      className='animate-in fade-in rounded-xl border border-primary-4 bg-primary-2 p-4 duration-300'
      data-testid='mcp-good-to-know'
    >
      <h2 className='mb-2 flex items-center gap-2 text-14 leading-5 font-semibold text-gray-12'>
        <Icon className='size-4 text-primary-11' name='lucide:lightbulb' />
        {t`Good to know`}
      </h2>
      <ul className='list-disc space-y-1.5 pl-6 text-12 text-gray-11'>
        {tips.map((tip) => (
          <li key={tip}>{tip}</li>
        ))}
      </ul>
    </section>
  )
}
