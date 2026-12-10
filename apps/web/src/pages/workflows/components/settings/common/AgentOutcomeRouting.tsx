import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useNodes } from '@xyflow/react'
import type { AgentNodeSettings } from '@/pages/workflows/utils/agentNode'
import Icon from '@/components/base/icon/Icon'
import InputSelect from '@/components/base/inputs/InputSelect'
import useAgentNode from '../../agent/useAgentNode'

export interface RuleOption {
  id: string
  name: string
}

interface ViewProps {
  agent: AgentNodeSettings
  /** Outcomes the agent version can produce. */
  outcomes: string[]
  /** Outgoing routes of this node; the id is the rule id saved in the workflow. */
  rules: RuleOption[]
  onFailedRule: (ruleId: string | undefined) => void
  onOutcomeRule: (outcome: string, ruleId: string | undefined) => void
}

export default function AgentOutcomeRouting({ node }: { node: Node }) {
  const { agent, outgoing, summary, update } = useAgentNode(node)
  const nodes = useNodes()
  const rules: RuleOption[] = outgoing.map((edge) => {
    const data = (edge.data || {}) as Record<string, unknown>
    const target = nodes.find((n) => n.id === edge.target)
    const action = String(data.action || data.proceedAction || '')
    const label = String(
      (target?.data as any)?.label ||
        (target?.data as any)?.name ||
        'Next Step',
    )
    return { id: edge.id, name: action ? `${action} → ${label}` : label }
  })
  return (
    <AgentOutcomeRoutingView
      agent={agent}
      outcomes={(summary?.outcomes || []).map((o) => o.outcome)}
      rules={rules}
      onFailedRule={(ruleId) =>
        update((prev) => ({
          ...prev,
          onFailed: { ...prev.onFailed, ruleId },
        }))
      }
      onOutcomeRule={(outcome, ruleId) =>
        update((prev) => {
          const next = { ...prev.outcomes }
          if (ruleId) next[outcome] = ruleId
          else delete next[outcome]
          return { ...prev, outcomes: next }
        })
      }
    />
  )
}

/** Outcome name -> route, plus the failure / review route. Presentational. */
export function AgentOutcomeRoutingView({
  agent,
  outcomes,
  rules,
  onFailedRule,
  onOutcomeRule,
}: ViewProps) {
  const { t } = useLingui()
  // Saved outcomes the agent no longer lists stay visible so they can be fixed.
  const names = Array.from(
    new Set([...outcomes, ...Object.keys(agent.outcomes || {})]),
  )
  const ruleIds = new Set(rules.map((r) => r.id))
  const valueFor = (id?: string): RuleOption | null => {
    if (!id) return null
    return rules.find((r) => r.id === id) || { id, name: t`Missing route` }
  }

  return (
    <div className='space-y-3 rounded-xl bg-surface p-3.5 shadow-sm'>
      <div className='flex items-start gap-2.5'>
        <Icon
          className='mt-0.5 h-4 w-4 stroke-[2] text-primary-10'
          name='lucide:route'
        />
        <div className='flex flex-col space-y-1'>
          <span className='text-13 font-medium text-gray-12'>
            {t`Outcome routes`}
          </span>
          <span className='text-11 leading-tight text-gray-9'>
            {t`Pick the route each agent result follows. Connect this step to the next steps on the canvas first.`}
          </span>
        </div>
      </div>

      {rules.length === 0 ? (
        <p
          className='rounded-lg bg-orange-2 px-3 py-2 text-12 text-orange-11'
          data-testid='agent-no-routes'
        >
          {t`This step has no outgoing routes yet. Connect it to the next step on the canvas.`}
        </p>
      ) : null}

      {names.length === 0 ? (
        <p className='text-12 text-gray-9 italic'>
          {t`Choose an agent to see its outcomes.`}
        </p>
      ) : (
        <div className='space-y-2'>
          {names.map((outcome) => {
            const ruleId = agent.outcomes?.[outcome]
            const broken = Boolean(ruleId) && !ruleIds.has(ruleId)
            return (
              <div
                className='grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] items-center gap-2'
                data-testid={`agent-outcome-${outcome}`}
                key={outcome}
              >
                <span className='truncate text-12 font-medium text-gray-12'>
                  {outcome}
                </span>
                <InputSelect
                  className={broken ? '[&_input]:border-red-7' : undefined}
                  options={rules}
                  placeholder={t`Select route...`}
                  rightSectionIcon='lucide:chevrons-up-down'
                  value={valueFor(ruleId)}
                  clearable
                  onChange={(val) =>
                    onOutcomeRule(outcome, val?.id ? String(val.id) : undefined)
                  }
                />
              </div>
            )
          })}
        </div>
      )}

      <div className='space-y-1.5 border-t border-gray-3 pt-3'>
        <div className='text-12 font-medium text-gray-12'>
          {agent.onFailed?.policy === 'route_to_review'
            ? t`Failure / review route`
            : agent.onFailed?.policy === 'retry'
              ? t`Route after retries are used up`
              : t`Failure route (optional)`}
        </div>
        <InputSelect
          options={rules}
          placeholder={t`Select route...`}
          rightSectionIcon='lucide:chevrons-up-down'
          value={valueFor(agent.onFailed?.ruleId)}
          clearable
          onChange={(val) => onFailedRule(val?.id ? String(val.id) : undefined)}
        />
        <p className='text-11 text-gray-9'>
          {t`Used when the run fails, or when a result has no route above.`}
        </p>
      </div>
    </div>
  )
}
