import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useNodes, useReactFlow } from '@xyflow/react'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import type { AgentNodeDisplay } from '../../../utils/agentNode'
import useAgentNode from '../../agent/useAgentNode'
import PanelCard from '../../panel-shell/PanelCard'

/** Kept out of the translated text: the braces would be read as variables. */
const COMMENT_PLACEHOLDERS = '{{outcome}}, {{confidence}}, {{summary}}'

interface Props {
  /**
   * The AI agent step, which also has a shared tab, the quote screen, the tab
   * name and the card's fields. Other agent steps (the AP agent) only have
   * the card switch.
   */
  generic: boolean
  node: Node
}

/**
 * The User view settings as in the design: one card of switches (with the
 * tab name under them), then "What the card shows".
 */
export default function AgentUserViewCards({ generic, node }: Props) {
  return generic ? (
    <GenericAgentCards node={node} />
  ) : (
    <section className={CARD}>
      <ShowCardSwitch node={node} />
    </section>
  )
}

const CARD =
  'animate-in fade-in flex shrink-0 flex-col gap-3 rounded-xl border border-wf-line bg-surface p-4 text-wf-ink duration-200'

function GenericAgentCards({ node }: { node: Node }) {
  const { t } = useLingui()
  const { agent, summary, update } = useAgentNode(node)
  const display = agent.display || {}
  const options = (summary?.properties || [])
    .filter((p) => p.kind !== 'array' && p.kind !== 'object')
    .map((p) => ({ id: p.path, name: p.label }))

  const setDisplay = (patch: (next: AgentNodeDisplay) => void) =>
    update((prev) => {
      const next: AgentNodeDisplay = { ...prev.display }
      patch(next)
      return { ...prev, display: next }
    })
  const setText = (key: keyof AgentNodeDisplay, value: string | null) =>
    setDisplay((next) => {
      if (value) (next as Record<string, unknown>)[key] = value
      else delete next[key]
    })

  const cardFields: Array<{ key: keyof AgentNodeDisplay; label: string }> = [
    { key: 'scorePath', label: t`Score` },
    { key: 'summaryPath', label: t`Summary` },
    { key: 'insightPath', label: t`Insight` },
    { key: 'headlineAmountPath', label: t`Headline amount` },
    { key: 'projectPath', label: t`Project` },
    { key: 'partyPath', label: t`Party` },
  ]

  return (
    <>
      <section className={CARD}>
        <ShowCardSwitch node={node} />
        <SwitchRow
          checked={display.showWithNext === true}
          hint={t`One result tab for both agents. If the next one hasn't run yet, this one keeps its own tab.`}
          label={t`Share a tab with the next agent step`}
          onChange={(checked) =>
            setDisplay((next) => {
              if (checked) next.showWithNext = true
              else delete next.showWithNext
            })
          }
        />
        <SwitchRow
          checked={display.renderer === 'quote-form'}
          hint={t`Quotes 1 to 3 with editable lines and totals, over the form it fills.`}
          label={t`Show as a quote screen`}
          onChange={(checked) =>
            setDisplay((next) => {
              if (checked) next.renderer = 'quote-form'
              else delete next.renderer
            })
          }
        />
        <div className='flex flex-col gap-1.5 border-t border-wf-line pt-3'>
          <InputText
            label={t`Tab name`}
            placeholder={t`The step's name`}
            value={display.tabTitle || ''}
            onChange={(value) => setText('tabTitle', value)}
          />
        </div>
      </section>

      <PanelCard
        hint={t`Pick which of the agent's answers fill each part of the card. Keep it to what a person needs to decide quickly.`}
        icon='lucide:layout-list'
        title={t`What the card shows`}
      >
        <div className='grid grid-cols-2 gap-2.5'>
          {cardFields.map(({ key, label }) => {
            const current = (display[key] as string | null | undefined) || ''
            return (
              <div className='flex flex-col gap-1' key={key}>
                <span className='text-12 font-semibold text-wf-label'>
                  {label}
                </span>
                <InputSelect
                  aria-label={label}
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
                  onChange={(val) => setText(key, val ? String(val.id) : null)}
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
          onChange={(value) => setText('commentTemplate', value)}
        />
      </PanelCard>
    </>
  )
}

/** "Show the agent card on the request": the step's showInRequestPage. */
function ShowCardSwitch({ node }: { node: Node }) {
  const { t } = useLingui()
  const { setNodes } = useReactFlow()
  const live = useNodes().find((n) => n.id === node.id) || node
  const on = (live.data as Record<string, unknown>)?.showInRequestPage !== false
  return (
    <SwitchRow
      checked={on}
      hint={t`A card at the top: running, done, or needs a look.`}
      label={t`Show the agent card on the request`}
      onChange={(checked) =>
        setNodes((nodes) =>
          nodes.map((n) =>
            n.id === node.id
              ? { ...n, data: { ...n.data, showInRequestPage: checked } }
              : n,
          ),
        )
      }
    />
  )
}

function SwitchRow({
  checked,
  hint,
  label,
  onChange,
}: {
  checked: boolean
  hint: string
  label: string
  onChange: (checked: boolean) => void
}) {
  return (
    <div className='flex items-center gap-3'>
      <span className='flex min-w-0 flex-1 flex-col gap-0.5'>
        <span className='text-13 font-semibold text-wf-ink'>{label}</span>
        <span className='text-12 text-wf-body'>{hint}</span>
      </span>
      <InputSwitch aria-label={label} checked={checked} onChange={onChange} />
    </div>
  )
}
