import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

type Props = {
  nodeName: string
  /** The old built-in agent's markdown result (from qualifyAgentResponse / quoteAgentResponse). */
  reply: string
}

/**
 * Shows the result a ticket got from the OLD built-in agent, for tickets that ran before the workflow
 * was switched to the generic Agent Builder flow (so they have no generic run to display). View only:
 * re-running the node produces a fresh generic result that replaces this.
 */
const AgentLegacyResult = ({ nodeName, reply }: Props) => {
  const { t } = useLingui()
  return (
    <div className='p-4' data-testid='agent-legacy-result'>
      <div className='bg-surface-2 mb-2 flex items-center gap-2 rounded-lg px-3 py-2 text-12 text-gray-11'>
        <Icon
          className='size-4 text-gray-10'
          icon='lucide:history'
          aria-hidden
        />
        {t`${nodeName}: result from the previous agent version (view only). Re-run to process this request with the current agents.`}
      </div>
      <div
        className='[&_a]:text-accent-11 [&_code]:bg-surface-2 [&_th]:bg-surface-2 text-13 leading-relaxed text-gray-12 [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:border-gray-4 [&_blockquote]:pl-3 [&_code]:rounded [&_code]:px-1 [&_h1]:mt-3 [&_h1]:mb-1 [&_h1]:text-14 [&_h1]:font-semibold [&_h2]:mt-3 [&_h2]:mb-1 [&_h2]:text-14 [&_h2]:font-semibold [&_h3]:mt-3 [&_h3]:mb-1 [&_h3]:text-13 [&_h3]:font-semibold [&_li]:my-0.5 [&_ol]:ml-5 [&_ol]:list-decimal [&_p]:my-1.5 [&_table]:my-2 [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:border-gray-3 [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-gray-3 [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_ul]:ml-5 [&_ul]:list-disc'
        data-testid='agent-legacy-markdown'
      >
        <ReactMarkdown remarkPlugins={[remarkGfm]}>{reply}</ReactMarkdown>
      </div>
    </div>
  )
}

export default AgentLegacyResult
