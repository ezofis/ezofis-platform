import { Trans, useLingui } from '@lingui/react/macro'
import { type Node, useEdges, useNodes, useReactFlow } from '@xyflow/react'
import Button from '@/components/base/button/Button'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import showToast from '@/components/base/toast/showToast'
import { readAgentNode } from '@/pages/workflows/utils/agentNode'
import {
  readRouteButtonRules,
  setHiddenButtons,
} from '@/pages/workflows/utils/routeButtons'
import { getStepKind } from '../../../utils/stepIssues'
import PanelCard from '../../panel-shell/PanelCard'

/** "NEEDS_OCR" as a person would write it: "Needs OCR". */
const readable = (result: string) => {
  const text = result.replace(/_+/g, ' ').trim().toLowerCase()
  return (text.charAt(0).toUpperCase() + text.slice(1)).replace(/ocr/i, 'OCR')
}

/**
 * "Review by how the request arrived": for each route into this step, which of
 * the step's action buttons the person sees. Saved as
 * `data.routeButtonRules`; routes and buttons themselves are not changed.
 */
export default function RouteReviewCard({ node }: { node: Node }) {
  const { t } = useLingui()
  const nodes = useNodes()
  const edges = useEdges()
  const { setNodes } = useReactFlow()

  const saved = readRouteButtonRules(node.data.routeButtonRules)
  const labelOf = (data: unknown) => {
    const rule = (data || {}) as { action?: string; proceedAction?: string }
    return String(rule.action || rule.proceedAction || 'Submit')
  }

  const buttons = edges
    .filter((e) => e.source === node.id && nodes.some((n) => n.id === e.target))
    .map((e) => ({ id: e.id, label: labelOf(e.data) }))
  const sources = nodes
    .filter((n) => n.id !== node.id)
    .map((source) => ({
      routes: edges.filter(
        (e) => e.source === source.id && e.target === node.id,
      ),
      source,
    }))
    .filter((group) => group.routes.length > 0)

  // With one button there is nothing to choose between.
  if (buttons.length < 2 || !sources.length) return null

  const save = (routeId: string, hidden: string[]) =>
    setNodes((all) =>
      all.map((n) =>
        n.id === node.id
          ? {
              ...n,
              data: {
                ...n.data,
                routeButtonRules: setHiddenButtons(saved, routeId, hidden),
              },
            }
          : n,
      ),
    )

  const showAll = () =>
    setNodes((all) =>
      all.map((n) =>
        n.id === node.id
          ? { ...n, data: { ...n.data, routeButtonRules: [] } }
          : n,
      ),
    )

  /** When this route is taken, as one plain sentence. */
  const sentence = (source: Node, routeId: string, label: string) => {
    const name = String(source.data.label || source.data.name || '')
    const who = <span className='font-semibold text-gray-13'>{name}</span>
    const what = <span className='font-semibold text-gray-13'>{label}</span>
    const agent = readAgentNode(source.data)
    if (!agent) {
      return getStepKind(source.data) === 'human' ? (
        <Trans>
          When {who} clicks {what}
        </Trans>
      ) : (
        <Trans>
          When {who} ends with {what}
        </Trans>
      )
    }
    const results = Object.entries(agent.outcomes || {})
      .filter(([, id]) => id === routeId)
      .map(([outcome]) => readable(outcome))
      .join(` ${t`or`} `)
    const found = <span className='font-semibold text-gray-13'>{results}</span>
    const onFailure = agent.onFailed?.ruleId === routeId
    if (results && onFailure) {
      return (
        <Trans>
          When {who} finds {found}, or cannot finish
        </Trans>
      )
    }
    if (results) {
      return (
        <Trans>
          When {who} finds {found}
        </Trans>
      )
    }
    if (onFailure) return <Trans>When {who} cannot finish</Trans>
    return (
      <Trans>
        When {who} ends with {what}
      </Trans>
    )
  }

  return (
    <PanelCard
      description={t`Choose the buttons the reviewer sees in each case.`}
      fixId='routeReview'
      title={t`Review by how the request arrived`}
      action={
        saved.length > 0 ? (
          <Button color='gray' size='sm' variant='ghost' onClick={showAll}>
            {t`Show all`}
          </Button>
        ) : null
      }
    >
      <div className='divide-y divide-gray-3 rounded-xl border border-gray-4'>
        {sources.flatMap(({ routes, source }) =>
          routes.map((route) => {
            const stored =
              saved.find((r) => r.routeId === route.id)?.hiddenButtonIds ?? []
            // As on the request page: hiding every button hides none.
            const hidden = buttons.every((b) => stored.includes(b.id))
              ? []
              : stored.filter((id) => buttons.some((b) => b.id === id))
            return (
              <div
                className='space-y-3 px-4 py-3.5 transition-colors first:rounded-t-xl last:rounded-b-xl hover:bg-gray-1'
                data-testid={`route-review-${route.id}`}
                key={route.id}
              >
                <p className='text-13 text-gray-11'>
                  {sentence(source, route.id, labelOf(route.data))}
                </p>
                <div className='flex flex-wrap items-center gap-x-6 gap-y-2.5'>
                  <span className='text-12 text-gray-9'>{t`Show`}</span>
                  {buttons.map((button) => (
                    <InputCheckbox
                      checked={!hidden.includes(button.id)}
                      key={button.id}
                      label={button.label}
                      onChange={(checked) => {
                        if (checked) {
                          save(
                            route.id,
                            hidden.filter((id) => id !== button.id),
                          )
                        } else if (hidden.length === buttons.length - 1) {
                          showToast({
                            message: t`Keep at least one button for this case.`,
                            variant: 'info',
                          })
                        } else {
                          save(route.id, [...hidden, button.id])
                        }
                      }}
                    />
                  ))}
                </div>
              </div>
            )
          }),
        )}
      </div>
    </PanelCard>
  )
}
