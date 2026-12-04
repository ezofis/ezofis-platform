import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { oauthApi } from '@/api/v6/oauth'
import Table from '@/components/base/table/Table'
import Td from '@/components/base/table/Td'
import Th from '@/components/base/table/Th'
import showToast from '@/components/base/toast/showToast'
import McpRevokeButton from '@/pages/settings/components/mcp/McpRevokeButton'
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
    <section aria-label={t`Connected apps`} className='space-y-3'>
      <div>
        <h2 className='text-14 font-semibold text-gray-12'>{t`Connected apps`}</h2>
        <p className='text-12 text-gray-10'>
          {t`Coding assistants you connected by signing in. Disconnect any you do not use.`}
        </p>
      </div>
      {apps.data.length === 0 ? (
        <p className='text-13 text-gray-10'>{t`You have no connected apps.`}</p>
      ) : (
        <div className='overflow-x-auto rounded-xl border border-gray-4'>
          <Table data-testid='oauth-connected-apps'>
            <thead>
              <tr>
                <Th>{t`Name`}</Th>
                <Th>{t`Access`}</Th>
                <Th>{t`Created`}</Th>
                <Th>{t`Last used`}</Th>
                <Th>{t`Expires`}</Th>
                <Th />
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
                  <Td className='text-right'>
                    <McpRevokeButton
                      busy={disconnect.isPending}
                      question={t`Disconnect this app?`}
                      testId={`oauth-disconnect-${app.id}`}
                      onConfirm={() => disconnect.mutate(app.id)}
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
