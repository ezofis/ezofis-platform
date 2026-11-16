import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import type { AgentNodeDisplay } from '../../../utils/agentNode'
import useAgentNode from '../../agent/useAgentNode'

/** Kept out of the translated text: the braces would be read as variables. */
const COMMENT_PLACEHOLDERS = '{{outcome}}, {{confidence}}, {{summary}}'

const PATH_FIELDS: Array<{ key: keyof AgentNodeDisplay; label: string }> = [
  { key: 'summaryPath', label: 'Summary' },
  { key: 'insightPath', label: 'Insight' },
  { key: 'headlineAmountPath', label: 'Headline amount' },
  { key: 'scorePath', label: 'Score' },
  { key: 'projectPath', label: 'Project' },
  { key: 'partyPath', label: 'Party' },
]

/** Request-page fields of an Agent node: tab title, display paths, comment. */
export default function AgentRequestPageFields({ node }: { node: Node }) {
  const { t } = useLingui()
  const { agent, summary, update } = useAgentNode(node)
  const display = agent.display || {}
  const options = (summary?.properties || [])
    .filter((p) => p.kind !== 'array' && p.kind !== 'object')
    .map((p) => ({ id: p.path, name: p.label }))

  const set = (key: keyof AgentNodeDisplay, value: string | null) =>
    update((prev) => {
      const next: AgentNodeDisplay = { ...prev.display }
      if (value) next[key] = value
      else delete next[key]
      return { ...prev, display: next }
    })

  return (
    <div className='space-y-3 rounded-xl bg-surface p-4 shadow-sm'>
      <InputText
        description={t`Name of the result tab on the request page.`}
        label={t`Tab title`}
        value={display.tabTitle || ''}
        onChange={(value) => set('tabTitle', value)}
      />
      <InputSwitch
        checked={display.showWithNext === true}
        description={t`Shows this result as a section inside the tab of the next Agent step, so the request has one result tab. If the next step has no result yet, this step keeps its own tab.`}
        label={t`Show together with the next Agent step`}
        onChange={(checked) =>
          update((prev) => {
            const next: AgentNodeDisplay = { ...prev.display }
            if (checked) next.showWithNext = true
            else delete next.showWithNext
            return { ...prev, display: next }
          })
        }
      />
      <InputSwitch
        checked={display.renderer === 'quote-form'}
        description={t`Shows the result as the quote screen (Quote 1, 2 and 3, editable line items, totals, remarks) over the form this step fills in, instead of the plain result view. Only for a step that maps its result into a form.`}
        label={t`Show as a quote screen`}
        onChange={(checked) =>
          update((prev) => {
            const next: AgentNodeDisplay = { ...prev.display }
            if (checked) next.renderer = 'quote-form'
            else delete next.renderer
            return { ...prev, display: next }
          })
        }
      />
      <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
        {PATH_FIELDS.map(({ key, label }) => {
          const current = (display[key] as string | null | undefined) || ''
          return (
            <div className='space-y-1.5' key={key}>
              <div className='text-12 font-medium text-gray-12'>{label}</div>
              <InputSelect
                options={options}
                placeholder={t`From the agent default`}
                rightSectionIcon='lucide:chevrons-up-down'
                clearable
                searchable
                value={
                  current
                    ? (options.find((o) => o.id === current) ?? {
                        id: current,
                        name: current,
                      })
                    : null
                }
                onChange={(val) => set(key, val ? String(val.id) : null)}
              />
            </div>
          )
        })}
      </div>
      <InputTextarea
        description={`${t`Placeholders`}: ${COMMENT_PLACEHOLDERS}`}
        label={t`Comment template`}
        rows={2}
        value={display.commentTemplate || ''}
        onChange={(value) => set('commentTemplate', value)}
      />
    </div>
  )
}
