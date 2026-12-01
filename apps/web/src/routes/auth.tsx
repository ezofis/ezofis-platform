import { createFileRoute } from '@tanstack/react-router'
import { motion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import connectorApi from '@/api/connector'
import {
  AnimateFadeIn,
  AnimateScale,
  AnimateSlideUp,
} from '@/components/common/animations'
import {
  clearConnectorOAuthReturn,
  type ConnectorOAuthReturn,
  finishSignInTab,
  peekConnectorOAuthReturn,
  peekSignInTab,
  saveConnectorOAuthResult,
} from '@/lib/connectorOAuthReturn'
import {
  EMAIL_INTAKE_RETURN,
  saveMailIntakeDone,
  takeMailIntakePending,
} from '@/lib/mailIntakeReturn'
import { describeStorageCheckError } from '@/lib/storageCheckReason'

const Sparkles = () => {
  const sparkles = [
    { angle: 0, delay: 0.2, distance: 40, id: 1, scale: 0.8 },
    { angle: 45, delay: 0.3, distance: 35, id: 2, scale: 0.6 },
    { angle: 90, delay: 0.1, distance: 45, id: 3, scale: 0.9 },
    { angle: 135, delay: 0.4, distance: 38, id: 4, scale: 0.7 },
    { angle: 180, delay: 0.2, distance: 42, id: 5, scale: 0.8 },
    { angle: 225, delay: 0.3, distance: 36, id: 6, scale: 0.6 },
    { angle: 270, delay: 0.1, distance: 44, id: 7, scale: 0.9 },
    { angle: 315, delay: 0.4, distance: 39, id: 8, scale: 0.7 },
  ]

  return (
    <div className='pointer-events-none absolute inset-0 flex items-center justify-center'>
      {sparkles.map((sparkle) => (
        <motion.div
          className='absolute'
          initial={{ opacity: 0, scale: 0, x: 0, y: 0 }}
          key={sparkle.id}
          animate={{
            opacity: [0, 1, 0],
            scale: [0, sparkle.scale, 0],
            x: Math.cos(sparkle.angle * (Math.PI / 180)) * sparkle.distance,
            y: Math.sin(sparkle.angle * (Math.PI / 180)) * sparkle.distance,
          }}
          transition={{
            delay: sparkle.delay,
            duration: 0.8,
            ease: 'easeOut',
            repeat: Infinity,
            repeatDelay: 1.5,
          }}
        >
          <svg
            className='text-yellow-8'
            fill='orange'
            height='12'
            viewBox='0 0 24 24'
            width='12'
          >
            <path d='M12 0L14.59 9.41L24 12L14.59 14.59L12 24L9.41 14.59L0 12L9.41 9.41L12 0Z' />
          </svg>
        </motion.div>
      ))}
    </div>
  )
}

type AuthSearch = {
  connector?: string
  connectorId?: string
  connectorOAuth?: string
  error?: string
  grant?: string
  provider?: string
  /** New-tab sign-in (see prepareSignInTab): its id, put in the return URL by the page that started it. */
  signInTab?: string
}

export const Route = createFileRoute('/auth')({
  component: AuthPage,
  validateSearch: (search: Record<string, unknown>): AuthSearch => ({
    connector:
      typeof search.connector === 'string' ? search.connector : undefined,
    connectorId:
      typeof search.connectorId === 'string' ? search.connectorId : undefined,
    connectorOAuth:
      typeof search.connectorOAuth === 'string'
        ? search.connectorOAuth
        : undefined,
    error: typeof search.error === 'string' ? search.error : undefined,
    grant: typeof search.grant === 'string' ? search.grant : undefined,
    provider: typeof search.provider === 'string' ? search.provider : undefined,
    signInTab:
      typeof search.signInTab === 'string' ? search.signInTab : undefined,
  }),
})

function AuthPage() {
  const {
    connector,
    connectorId,
    connectorOAuth,
    error,
    grant,
    provider,
    signInTab,
  } = Route.useSearch()

  const hasCompleted = useRef(false)
  // Email watch sign-in: this page only passes through, so it shows nothing (the workflow page has the popup).
  const [isEmailWatchReturn] = useState(
    () =>
      !window.opener &&
      peekConnectorOAuthReturn()?.connectorType === EMAIL_INTAKE_RETURN,
  )
  // warning: GCP sign-in worked, but EZOFIS could not use the bucket (one message, not success then error).
  const [status, setStatus] = useState<
    'loading' | 'success' | 'warning' | 'error'
  >(() => {
    if (connectorOAuth === 'success' && connectorId) return 'loading'
    if (grant === 'success') return 'success'
    return 'error'
  })
  const [connectedEmail, setConnectedEmail] = useState('')
  const [bucketIssue, setBucketIssue] = useState<{
    bucket?: string
    issue: 'access' | 'not-found' | 'other'
    raw: string
  } | null>(null)
  // True while this tab goes back to the folder wizard it came from.
  const [returning, setReturning] = useState(false)
  const [errorMessage, setErrorMessage] = useState(
    error ||
      (connectorOAuth === 'error' ? 'Authorization was denied or failed.' : ''),
  )

  useEffect(() => {
    if (hasCompleted.current) return

    // Sign-in opened in a new tab by the folder panel / AP setup: hand the result to that page, then close.
    const tabSignIn = peekSignInTab(signInTab)
    // Sign-in started from the folder wizard in this same tab: go back there instead of closing.
    const returnInfo: ConnectorOAuthReturn | null =
      tabSignIn || window.opener ? null : peekConnectorOAuthReturn()
    // The bucket a GCP sign-in was made for (either way), for the bucket check below.
    const signInBucket = tabSignIn ? tabSignIn.bucket : returnInfo?.bucket

    const returnToWizard = (result: {
      connectorId?: string
      connectorName?: string
      error?: string
      externalAccountEmail?: string
      storageCheckError?: string
      succeeded: boolean
    }) => {
      if (tabSignIn && signInTab) {
        hasCompleted.current = true
        finishSignInTab(signInTab, result)
        const warning =
          result.succeeded && result.storageCheckError !== undefined
        setStatus(warning ? 'warning' : result.succeeded ? 'success' : 'error')
        if (result.error) setErrorMessage(result.error)
        // The page that started it shows the result; this tab closes itself where the browser allows it.
        const timer = setTimeout(
          () => window.close(),
          warning ? 4000 : result.succeeded ? 1500 : 2500,
        )
        return () => clearTimeout(timer)
      }
      if (!returnInfo) return false
      hasCompleted.current = true
      saveConnectorOAuthResult({
        ...result,
        bucket: returnInfo.bucket,
        connectorType: returnInfo.connectorType,
      })
      clearConnectorOAuthReturn()
      // Email watch shows the result in its own popup on the workflow page, so go back at once.
      if (returnInfo.connectorType === EMAIL_INTAKE_RETURN) {
        window.location.replace(returnInfo.returnTo)
        return () => {}
      }
      const warning = result.succeeded && result.storageCheckError !== undefined
      setStatus(warning ? 'warning' : result.succeeded ? 'success' : 'error')
      if (result.error) setErrorMessage(result.error)
      setReturning(true)
      const timer = setTimeout(
        () => window.location.replace(returnInfo.returnTo),
        warning ? 3500 : result.succeeded ? 900 : 1800,
      )
      return () => clearTimeout(timer)
    }

    // Sign-in started from a workflow's Email watch (MailOwl).
    const fromEmailWatch = returnInfo?.connectorType === EMAIL_INTAKE_RETURN

    const notifyAndClose = (payload: {
      connector?: string
      connectorId?: string
      email?: string
      externalAccountEmail?: string
      provider?: string
      pushEnabled?: boolean
      pushExpirationUtc?: string
      pushTopicName?: string
    }) => {
      hasCompleted.current = true
      setStatus('success')

      if (window.opener) {
        window.opener.postMessage(
          {
            ...payload,
            type: 'CONNECTION_SUCCESS',
          },
          window.location.origin,
        )
      }

      const timer = setTimeout(() => {
        window.close()
      }, 1200)

      return () => clearTimeout(timer)
    }

    // Email watch (MailOwl): do nothing here. Hand the new connection to the workflow page, which links
    // it and shows "Connecting…" then the result in its own popup, and go back at once.
    if (fromEmailWatch) {
      const pending = takeMailIntakePending()
      if (connectorOAuth === 'success' && connectorId) {
        if (pending)
          saveMailIntakeDone({
            ...pending,
            connectorId,
            linking: true,
            succeeded: false,
          })
        returnToWizard({ connectorId, succeeded: true })
      } else {
        const message = error || 'Authorization was denied or failed.'
        if (pending)
          saveMailIntakeDone({ ...pending, error: message, succeeded: false })
        returnToWizard({ error: message, succeeded: false })
      }
      return
    }

    // Legacy ezcloudauth callback: ?grant=success&connector=...&provider=...
    if (grant === 'success') {
      return notifyAndClose({ connector, provider })
    }

    // New connector OAuth callback:
    // ?connectorOAuth=success&connectorId=...&provider=GMAIL
    if (connectorOAuth === 'success' && connectorId) {
      let cancelled = false

      const loadConnector = async () => {
        const response = await connectorApi.getConnectorById(connectorId)
        if (cancelled) return

        if (response.error || !response.payload) {
          if (
            returnToWizard({
              error: response.error || 'Failed to fetch connector details.',
              succeeded: false,
            })
          )
            return
          hasCompleted.current = true
          setStatus('error')
          setErrorMessage(
            response.error || 'Failed to fetch connector details.',
          )
          return
        }

        const details = response.payload
        const email = details.externalAccountEmail || ''
        setConnectedEmail(email)

        const normalizedProvider = String(
          details.providerCode || provider || '',
        ).toUpperCase()

        let pushEnabled = false
        let pushExpirationUtc: string | undefined
        let pushTopicName: string | undefined

        // Enable Gmail push automatically if connecting Gmail
        if (normalizedProvider === 'GMAIL') {
          const pushRes = await connectorApi.enableGmailPush(connectorId)
          if (cancelled) return
          if (!pushRes.error && pushRes.payload) {
            pushEnabled = true
            pushExpirationUtc = pushRes.payload.expirationUtc
            pushTopicName = pushRes.payload.topicName
          } else if (pushRes.error) {
            console.warn('Gmail push enable warning:', pushRes.error)
          }
        }

        // GCP from the folder wizard: signing in is only half of it. Check EZOFIS can write to the bucket before
        // saying "connected", so the page shows one honest result.
        let storageCheckError: string | undefined
        if ((returnInfo || tabSignIn) && normalizedProvider === 'GCP') {
          const check = await connectorApi.testStorageConnection(
            'GCP',
            details.id,
          )
          if (cancelled) return
          if (check.error || !check.payload?.succeeded) {
            storageCheckError =
              check.payload?.error || check.error || 'Unknown error'
            setBucketIssue({
              bucket: signInBucket,
              ...describeStorageCheckError(storageCheckError),
            })
          }
        }

        if (
          returnToWizard({
            connectorId: details.id,
            connectorName: details.name || connectorId,
            externalAccountEmail: email,
            storageCheckError,
            succeeded: true,
          })
        )
          return

        notifyAndClose({
          connector: details.name || connectorId,
          connectorId: details.id,
          email,
          externalAccountEmail: email,
          provider: details.providerCode || provider,
          pushEnabled,
          pushExpirationUtc,
          pushTopicName,
        })
      }

      void loadConnector()
      return () => {
        cancelled = true
      }
    }

    if (
      returnToWizard({
        error: error || 'Authorization was denied or failed.',
        succeeded: false,
      })
    )
      return

    hasCompleted.current = true
    setStatus('error')
    if (connectorOAuth === 'error' && error) {
      setErrorMessage(error)
    }
  }, [
    connector,
    connectorId,
    connectorOAuth,
    error,
    grant,
    provider,
    signInTab,
  ])

  if (isEmailWatchReturn) return <div className='h-screen w-full bg-gray-1' />

  return (
    <div className='flex h-screen w-full flex-col items-center justify-center gap-4 bg-gray-1'>
      {status === 'loading' ? (
        <>
          <AnimateScale delay={0.1}>
            <div className='flex h-16 w-16 items-center justify-center rounded-full bg-gray-2 text-primary-9'>
              <div className='h-8 w-8 animate-spin rounded-full border-2 border-primary-9 border-t-transparent' />
            </div>
          </AnimateScale>
          <AnimateSlideUp delay={0.2}>
            <h1 className='text-xl font-semibold text-gray-12'>
              Completing connection...
            </h1>
          </AnimateSlideUp>
          <AnimateFadeIn delay={0.3}>
            <p className='text-gray-11'>Fetching your connected account.</p>
          </AnimateFadeIn>
        </>
      ) : status === 'warning' ? (
        <>
          <AnimateScale delay={0.1}>
            <div className='flex h-16 w-16 items-center justify-center rounded-full bg-orange-3 text-orange-11'>
              <svg
                fill='none'
                height='30'
                stroke='currentColor'
                strokeLinecap='round'
                strokeLinejoin='round'
                strokeWidth='2'
                viewBox='0 0 24 24'
                width='30'
                xmlns='http://www.w3.org/2000/svg'
              >
                <path d='M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z' />
                <line x1='12' x2='12' y1='9' y2='13' />
                <line x1='12' x2='12.01' y1='17' y2='17' />
              </svg>
            </div>
          </AnimateScale>
          <AnimateSlideUp delay={0.2}>
            <h1 className='text-xl font-semibold text-gray-12'>
              {bucketIssue?.issue === 'not-found'
                ? 'Signed in, but the bucket was not found'
                : bucketIssue?.issue === 'access'
                  ? 'Signed in, but no access to the bucket'
                  : "Signed in, but the bucket can't be used"}
            </h1>
          </AnimateSlideUp>
          <AnimateFadeIn delay={0.3}>
            <div className='w-full max-w-md space-y-2 rounded-xl border border-gray-3 bg-white p-4 text-13'>
              <p className='flex items-center gap-2 text-gray-12'>
                <span className='text-green-9'>✓</span>
                {connectedEmail
                  ? `Signed in as ${connectedEmail}`
                  : 'Google sign-in worked'}
              </p>
              <p className='flex items-start gap-2 text-gray-12'>
                <span className='text-red-9'>✕</span>
                <span>
                  {bucketIssue?.issue === 'not-found'
                    ? `Bucket ${bucketIssue.bucket ? `"${bucketIssue.bucket}" ` : ''}doesn't exist. Check the name in Google Cloud Console.`
                    : bucketIssue?.issue === 'access'
                      ? `This account can't add files to ${bucketIssue.bucket ? `"${bucketIssue.bucket}"` : 'the bucket'}. Give it the Storage Object Admin role.`
                      : `EZOFIS couldn't save a test file to ${bucketIssue?.bucket ? `"${bucketIssue.bucket}"` : 'the bucket'}.`}
                </span>
              </p>
              {bucketIssue?.raw ? (
                <p
                  className='truncate text-12 text-gray-9'
                  title={bucketIssue.raw}
                >
                  {bucketIssue.raw}
                </p>
              ) : null}
            </div>
          </AnimateFadeIn>
          <p className='text-13 text-gray-10'>Taking you back...</p>
        </>
      ) : status === 'success' ? (
        <>
          <AnimateScale delay={0.1}>
            <div className='relative flex items-center justify-center'>
              <div className='relative z-10 flex h-16 w-16 items-center justify-center rounded-full bg-green-1 text-green-9 shadow-sm'>
                <svg
                  fill='none'
                  height='32'
                  stroke='currentColor'
                  strokeLinecap='round'
                  strokeLinejoin='round'
                  strokeWidth='3'
                  viewBox='0 0 24 24'
                  width='32'
                  xmlns='http://www.w3.org/2000/svg'
                >
                  <path d='M20 6 9 17l-5-5' />
                </svg>
              </div>
              <Sparkles />
            </div>
          </AnimateScale>
          <AnimateSlideUp delay={0.2}>
            <h1 className='text-xl font-semibold text-gray-12'>
              Connection Successful!
            </h1>
          </AnimateSlideUp>
          <AnimateFadeIn delay={0.3}>
            <p className='text-gray-11'>
              {returning
                ? connectedEmail
                  ? `Connected as ${connectedEmail}. Taking you back...`
                  : 'Taking you back...'
                : connectedEmail
                  ? `Connected as ${connectedEmail}. You can close this tab.`
                  : 'You can close this tab and go back to EZOFIS.'}
            </p>
          </AnimateFadeIn>
        </>
      ) : (
        <>
          <AnimateScale delay={0.1}>
            <div className='flex h-16 w-16 items-center justify-center rounded-full bg-red-1 text-red-9'>
              <svg
                fill='none'
                height='32'
                stroke='currentColor'
                strokeLinecap='round'
                strokeLinejoin='round'
                strokeWidth='2'
                viewBox='0 0 24 24'
                width='32'
                xmlns='http://www.w3.org/2000/svg'
              >
                <circle cx='12' cy='12' r='10' />
                <line x1='12' x2='12' y1='8' y2='12' />
                <line x1='12' x2='12.01' y1='16' y2='16' />
              </svg>
            </div>
          </AnimateScale>
          <AnimateSlideUp delay={0.2}>
            <h1 className='text-xl font-semibold text-gray-12'>
              Connection Failed
            </h1>
          </AnimateSlideUp>
          <AnimateFadeIn delay={0.3}>
            <p className='max-w-md text-center text-gray-11'>
              {errorMessage ||
                'Something went wrong while connecting. Please try again.'}
            </p>
          </AnimateFadeIn>
        </>
      )}
    </div>
  )
}
