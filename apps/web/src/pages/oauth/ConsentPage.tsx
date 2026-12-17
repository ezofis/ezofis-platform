import { Trans, useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { authorizeParams, oauthApi } from '@/api/v6/oauth'
import Button from '@/components/base/button/Button'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import Skeleton from '@/components/base/Skeleton'

const errorText = (e: unknown): string => {
  const data = (
    e as { response?: { data?: { error_description?: string } } } | null
  )?.response?.data
  return data?.error_description ?? ''
}

/** True when another page shows this one in a frame, which could trick a person into approving. */
const isFramed = () => window.self !== window.top

interface Props {
  /** The address query of the authorization request. */
  query: string
  redirect?: (url: string) => void
}

/**
 * "Connect an app to EZOFIS" (design 4.6). The app's name is what it chose for
 * itself, so the page also says where the browser goes back to.
 */
export default function ConsentPage({
  query,
  redirect = (url) => window.location.replace(url),
}: Props) {
  const { t } = useLingui()
  const params = authorizeParams(query)
  const framed = isFramed()
  const details = useQuery({
    enabled: !framed,
    gcTime: 0,
    queryKey: ['oauth-consent', query],
    retry: false,
    queryFn: () => oauthApi.details(params),
  })
  const [scopeId, setScopeId] = useState('mcp-read')
  const [acknowledged, setAcknowledged] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  const decide = async (decision: 'approve' | 'deny') => {
    setPending(true)
    setError('')
    try {
      redirect(
        await oauthApi.decide(params, {
          acknowledgeNotice: acknowledged,
          decision,
          grantedScope: data?.scopes.includes(scopeId)
            ? scopeId
            : data?.scopes[0],
        }),
      )
    } catch (e) {
      setError(errorText(e) || t`That did not work. Try again.`)
      setPending(false)
    }
  }

  const data = details.data
  const scopes = [
    { id: 'mcp-read', name: t`Read only (recommended)` },
    { id: 'mcp', name: t`Read and write` },
  ].filter((s) => data?.scopes.includes(s.id))
  const scope = scopes.find((s) => s.id === scopeId) ?? scopes[0]
  const appName = data?.clientName ?? ''
  // A Sandbox and its App can share one name, so the organization is shown with its environment.
  const environmentLabel =
    data?.environment === 'sandbox'
      ? t`Sandbox`
      : data?.environment === 'live'
        ? t`Live`
        : ''
  const organization = environmentLabel
    ? `${data?.organization ?? ''} (${environmentLabel})`
    : (data?.organization ?? '')
  const email = data?.email ?? ''
  const host = data?.redirectHost ?? ''
  const toolsets = data?.toolsets.join(', ') ?? ''

  return (
    <main className='flex min-h-dvh items-center justify-center bg-surface p-4'>
      <div
        className='w-full max-w-lg space-y-4 rounded-xl border border-gray-4 bg-surface p-6'
        data-testid='oauth-consent'
      >
        {framed ? (
          <p className='text-13 text-red-11' role='alert'>
            {t`Open this page in its own browser tab.`}
          </p>
        ) : details.isError ? (
          <p className='text-13 text-red-11' role='alert'>
            {errorText(details.error) ||
              t`This app cannot be connected. Start again from the app.`}
          </p>
        ) : !data ? (
          <Skeleton className='h-48' />
        ) : (
          <>
            <h1 className='text-16 font-semibold text-gray-12'>
              <Trans>Connect "{appName}" to EZOFIS?</Trans>
            </h1>
            <p className='text-13 text-gray-11'>
              <Trans>
                It will use EZOFIS as {email} in {organization}, with your
                permissions, for up to 30 days. For another organization, switch
                to it in EZOFIS first and start again.
              </Trans>
            </p>
            {data.redirectIsLocal ? (
              <p className='text-12 text-gray-10'>
                <Trans>
                  Continue if you just started this from an app on this computer
                  ({host}). EZOFIS does not check app names.
                </Trans>
              </p>
            ) : (
              <p className='text-13 text-orange-11'>
                <Trans>
                  The app chose its own name; EZOFIS has not checked it. You
                  will be sent to {host}. Only continue if you trust that
                  address and just started this yourself.
                </Trans>
              </p>
            )}
            <p className='text-12 text-gray-10'>
              <Trans>Toolsets your organization allows: {toolsets}</Trans>
            </p>
            {data.blocked ? (
              <p className='text-13 text-red-11' role='alert'>
                {data.blocked.message}
              </p>
            ) : scope ? (
              <>
                <InputSegmentedControl
                  label={t`Access`}
                  options={scopes}
                  value={scope}
                  onChange={(o) => setScopeId(String(o.id))}
                />
                <InputCheckbox
                  checked={acknowledged}
                  label={t`I understand that what I read and change through this app is sent to its AI provider, and that EZOFIS does not control that provider.`}
                  onChange={setAcknowledged}
                />
              </>
            ) : (
              <p className='text-13 text-red-11' role='alert'>
                {t`Your organization allows read-only use, and this app asked to make changes.`}
              </p>
            )}
            {error ? (
              <p className='text-12 text-red-11' role='alert'>
                {error}
              </p>
            ) : null}
            <div className='flex justify-end gap-2'>
              <Button
                color='gray'
                data-testid='oauth-deny'
                disabled={pending}
                label={t`Cancel`}
                variant='outline'
                onClick={() => void decide('deny')}
              />
              <Button
                data-testid='oauth-approve'
                disabled={pending || !acknowledged || !!data.blocked || !scope}
                label={t`Connect`}
                onClick={() => {
                  // The shown choice is what is granted.
                  if (scope) void decide('approve')
                }}
              />
            </div>
          </>
        )}
      </div>
    </main>
  )
}
