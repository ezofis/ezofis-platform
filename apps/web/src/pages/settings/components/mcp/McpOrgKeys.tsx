import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { mcpApi, mcpKeys, toMcpError } from '@/api/v6/mcp'
import Button from '@/components/base/button/Button'
import Skeleton from '@/components/base/Skeleton'
import Table from '@/components/base/table/Table'
import Td from '@/components/base/table/Td'
import Th from '@/components/base/table/Th'
import showToast from '@/components/base/toast/showToast'
import { McpActionTd, McpActionTh } from './McpActionCell'
import McpRevokeButton from './McpRevokeButton'
import McpSection from './McpSection'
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
    <McpSection
      description={t`Revoke anything you do not use. It stops working straight away.`}
      title={t`All MCP keys and connected apps`}
      flush
      actions={
        // With one row, its own Revoke does the same; "Revoke all" only helps from two.
        rows.length > 1 ? (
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
        <div className='flex items-center gap-2 px-4 py-3 text-13 text-gray-11'>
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
        <p className='px-4 py-3 text-13 text-gray-10'>{t`Nobody in your organization has an MCP key or a connected app.`}</p>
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
                <McpActionTh />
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
                  <Td className='whitespace-nowrap'>{k.name}</Td>
                  <Td className='whitespace-nowrap'>{k.hint}</Td>
                  <Td className='whitespace-nowrap'>{labels.scope(k.scope)}</Td>
                  <Td className='whitespace-nowrap'>
                    {labels.date(k.createdAt)}
                  </Td>
                  <Td className='whitespace-nowrap'>
                    {labels.date(k.lastUsedAt)}
                  </Td>
                  <Td className='whitespace-nowrap'>{k.client || '—'}</Td>
                  <McpActionTd>
                    <McpRevokeButton
                      busy={busy}
                      question={t`Revoke this access?`}
                      testId={`mcp-org-revoke-${k.id}`}
                      onConfirm={() => revoke.mutate(k.id)}
                    />
                  </McpActionTd>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
    </McpSection>
  )
}
