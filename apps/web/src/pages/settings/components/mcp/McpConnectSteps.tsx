import { useLingui } from '@lingui/react/macro'
import Button from '@/components/base/button/Button'
import copyText from './copyText'

/**
 * Connecting Claude by signing in to EZOFIS: no terminal and no key. Shown only
 * where browser sign-in is on.
 */
export default function McpConnectSteps({ url }: { url: string }) {
  const { t } = useLingui()
  const steps = [
    t`In Claude, open Settings, then Connectors.`,
    t`Choose Add custom connector. Name it EZOFIS and paste the server address.`,
    t`Choose Add, then Connect.`,
    t`Sign in to EZOFIS, choose read only or read and write, then Connect.`,
  ]

  return (
    <section
      aria-label={t`Connect Claude`}
      className='space-y-3'
      data-testid='mcp-connect-steps'
    >
      <h3 className='text-13 font-semibold text-gray-12'>{t`Connect Claude`}</h3>
      <p className='text-12 text-gray-10'>
        {t`You sign in with your EZOFIS account. No key or terminal is needed.`}
      </p>
      <div className='flex flex-wrap items-center gap-2 rounded-lg border border-gray-4 bg-gray-2 p-3'>
        <code
          className='min-w-0 flex-1 font-mono text-12 break-all text-gray-12'
          data-testid='mcp-connect-url'
        >
          {url}
        </code>
        <Button
          color='gray'
          label={t`Copy address`}
          size='xs'
          variant='outline'
          onClick={() =>
            void copyText(
              url,
              t`Copied.`,
              t`Copy did not work. Select the text and copy it.`,
            )
          }
        />
      </div>
      <ol className='list-decimal space-y-1 pl-5 text-12 text-gray-12'>
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <p className='text-12 text-gray-10'>
        {t`On Claude Team and Enterprise plans, an owner adds the connector once and members then choose Connect. Your organization must have MCP switched on.`}
      </p>
    </section>
  )
}
