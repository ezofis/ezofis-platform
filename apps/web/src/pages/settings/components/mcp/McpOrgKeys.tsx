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
import McpSection from './McpSection'
import useMcpLabels from './useMcpLabels'

/**
 * "12/9/2026, 4:39:20 PM" as the date over the time, each on one line, so a narrow date column is always two even
 * lines instead of breaking anywhere. A value without a comma (such as "—") stays as it is.
 */
const DateTwoLines = ({ value }: { value: string }) => {
  const cut = value.indexOf(', ')
  if (cut < 0) return <span className='whitespace-nowrap'>{value}</span>
  return (
    <>
      <span className='block whitespace-nowrap'>{value.slice(0, cut)}</span>
      <span className='block text-12 whitespace-nowrap text-gray-10'>
        {value.slice(cut + 2)}
      </span>
    </>
  )
}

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
    <McpSection
      description={t`Revoke anything you do not use. It stops working straight away.`}
      title={t`All MCP keys and connected apps`}
      flush
      actions={
        rows.length ? (
          <McpRevokeButton
            busy={busy}
            label={t`Revoke all`}
            question={t`Revoke every MCP key and disconnect every connected app in your organization? This cannot be undone.`}
            testId='mcp-revoke-all'
            onConfirm={() => revokeAll.mutate()}
          />
        ) : undefined
      }
    >
      {keys.isLoading ? (
        <Skeleton className='h-24' />
      ) : keys.isError ? (
        <div className='flex items-center gap-2 px-6 py-3 text-13 text-gray-11'>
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
        <p className='px-6 py-3 text-13 text-gray-10'>{t`Nobody in your organization has an MCP key or a connected app.`}</p>
      ) : (
        <div className='overflow-x-auto'>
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
                  <Td className='font-mono text-12 whitespace-nowrap'>
                    {k.hint}
                  </Td>
                  <Td>
                    <Badge
                      color={k.scope === 'mcp' ? 'orange' : 'blue'}
                      label={labels.scope(k.scope)}
                    />
                  </Td>
                  <Td>
                    <DateTwoLines value={labels.date(k.createdAt)} />
                  </Td>
                  <Td>
                    <DateTwoLines value={labels.date(k.lastUsedAt)} />
                  </Td>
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
    </McpSection>
  )
}
