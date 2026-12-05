import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { mcpApi, mcpKeys, toMcpError } from '@/api/v6/mcp'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import Skeleton from '@/components/base/Skeleton'
import Table from '@/components/base/table/Table'
import Td from '@/components/base/table/Td'
import Th from '@/components/base/table/Th'
import showToast from '@/components/base/toast/showToast'
import McpRevokeButton from './McpRevokeButton'
import useMcpLabels from './useMcpLabels'

/** Every MCP key and connected app in the organization, with revoke and "Revoke all" (design 4.4). Tenant Admins only. */
export default function McpOrgKeys() {
  const { t } = useLingui()
  const labels = useMcpLabels()
  const client = useQueryClient()
  const keys = useQuery({
    queryFn: mcpApi.listOrgKeys,
    queryKey: mcpKeys.orgKeys,
    retry: false,
  })

  const failed = (e: unknown) => {
    const err = toMcpError(e)
    showToast({
      message: labels.error(
        err.code,
        err.serverMessage || t`It could not be revoked. Try again.`,
      ),
      variant: 'error',
    })
  }
  const done = (message: string) => {
    void client.invalidateQueries({ queryKey: mcpKeys.orgKeys })
    void client.invalidateQueries({ queryKey: mcpKeys.myKeys })
    showToast({ message, variant: 'success' })
  }

  const revoke = useMutation({
    mutationFn: (id: string) => mcpApi.revokeOrgKey(id),
    onError: failed,
    onSuccess: () => done(t`Revoked. It stops working within a minute.`),
  })
  const revokeAll = useMutation({
    mutationFn: () => mcpApi.revokeAllOrgKeys(),
    onError: failed,
    onSuccess: () =>
      done(
        t`All MCP keys and connected apps revoked. They stop working within a minute.`,
      ),
  })
  const busy = revoke.isPending || revokeAll.isPending
  const rows = keys.data ?? []

  return (
    <section
      aria-label={t`All MCP keys and connected apps`}
      className='space-y-2'
    >
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <h2 className='text-14 font-semibold text-gray-12'>{t`All MCP keys and connected apps`}</h2>
        {rows.length ? (
          <McpRevokeButton
            busy={busy}
            label={t`Revoke all`}
            question={t`Revoke every MCP key and disconnect every connected app in your organization? This cannot be undone.`}
            testId='mcp-revoke-all'
            onConfirm={() => revokeAll.mutate()}
          />
        ) : null}
      </div>
      {keys.isLoading ? (
        <Skeleton className='h-24' />
      ) : keys.isError ? (
        <div className='flex items-center gap-2 text-13 text-gray-11'>
          <span>{t`Could not load the keys and connected apps.`}</span>
          <Button
            color='gray'
            label={t`Try again`}
            size='xs'
            variant='outline'
            onClick={() => void keys.refetch()}
          />
        </div>
      ) : rows.length === 0 ? (
        <p className='text-13 text-gray-10'>{t`Nobody in your organization has an MCP key or a connected app.`}</p>
      ) : (
        <div className='overflow-x-auto rounded-xl border border-gray-4'>
          <Table data-testid='mcp-org-keys'>
            <thead>
              <tr>
                <Th>{t`Owner`}</Th>
                <Th>{t`Name`}</Th>
                <Th>{t`Key`}</Th>
                <Th>{t`Access`}</Th>
                <Th>{t`Created`}</Th>
                <Th>{t`Last used`}</Th>
                <Th>{t`Client`}</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {rows.map((k) => (
                <tr key={k.id}>
                  <Td>
                    <span className='block'>{k.ownerName}</span>
                    {k.ownerEmail && k.ownerEmail !== k.ownerName ? (
                      <span className='block text-12 text-gray-10'>
                        {k.ownerEmail}
                      </span>
                    ) : null}
                  </Td>
                  <Td>{k.name}</Td>
                  <Td className='font-mono text-12'>{k.hint}</Td>
                  <Td>
                    <Badge
                      color={k.scope === 'mcp' ? 'orange' : 'blue'}
                      label={labels.scope(k.scope)}
                    />
                  </Td>
                  <Td>{labels.date(k.createdAt)}</Td>
                  <Td>{labels.date(k.lastUsedAt)}</Td>
                  <Td>{k.client || '—'}</Td>
                  <Td className='text-right'>
                    <McpRevokeButton
                      busy={busy}
                      question={t`Revoke this access?`}
                      testId={`mcp-org-revoke-${k.id}`}
                      onConfirm={() => revoke.mutate(k.id)}
                    />
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
    </section>
  )
}
