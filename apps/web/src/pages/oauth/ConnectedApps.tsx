import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { oauthApi } from '@/api/v6/oauth'
import Table from '@/components/base/table/Table'
import Td from '@/components/base/table/Td'
import Th from '@/components/base/table/Th'
import showToast from '@/components/base/toast/showToast'
import {
  McpActionTd,
  McpActionTh,
} from '@/pages/settings/components/mcp/McpActionCell'
import McpRevokeButton from '@/pages/settings/components/mcp/McpRevokeButton'
import McpSection from '@/pages/settings/components/mcp/McpSection'
import useMcpLabels from '@/pages/settings/components/mcp/useMcpLabels'

const KEY = ['oauth-connections']

/** The person's apps connected by browser sign-in. Shows nothing while OAuth is off. */
export default function ConnectedApps() {
  const { t } = useLingui()
  const labels = useMcpLabels()
  const client = useQueryClient()
  const apps = useQuery({
    queryFn: oauthApi.listConnections,
    queryKey: KEY,
    retry: false,
  })
  const disconnect = useMutation({
    mutationFn: oauthApi.disconnect,
    onError: () =>
      showToast({
        message: t`The app could not be disconnected. Try again.`,
        variant: 'error',
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: KEY })
      showToast({
        message: t`App disconnected. It stops working within a minute.`,
        variant: 'success',
      })
    },
  })

  if (!apps.data) return null

  return (
    <McpSection
      description={t`Coding assistants you connected by signing in. Disconnect any you do not use.`}
      title={t`Connected apps`}
      flush
    >
      {apps.data.length === 0 ? (
        <p className='px-4 py-3 text-13 text-gray-10'>{t`You have no connected apps.`}</p>
      ) : (
        <div className='overflow-x-auto'>
          <Table data-testid='oauth-connected-apps'>
            <thead>
              <tr>
                <Th>{t`Name`}</Th>
                <Th>{t`Access`}</Th>
                <Th>{t`Created`}</Th>
                <Th>{t`Last used`}</Th>
                <Th>{t`Expires`}</Th>
                <McpActionTh />
              </tr>
            </thead>
            <tbody>
              {apps.data.map((app) => (
                <tr key={app.id}>
                  <Td>{app.name}</Td>
                  <Td>
                    {labels.scope(app.scope === 'mcp' ? 'mcp' : 'mcp-read')}
                  </Td>
                  <Td>{labels.date(app.createdAt)}</Td>
                  <Td>{labels.date(app.lastUsedAt)}</Td>
                  <Td>{labels.date(app.expiresAt)}</Td>
                  <McpActionTd>
                    <McpRevokeButton
                      busy={disconnect.isPending}
                      question={t`Disconnect this app?`}
                      testId={`oauth-disconnect-${app.id}`}
                      onConfirm={() => disconnect.mutate(app.id)}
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
