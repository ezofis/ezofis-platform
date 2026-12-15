import { Trans, useLingui } from '@lingui/react/macro'
import { type Node, useEdges, useNodes, useReactFlow } from '@xyflow/react'
import SettingSwitchRow from '@/components/base/inputs/SettingSwitchRow'
import showToast from '@/components/base/toast/showToast'
import { readAgentNode } from '@/pages/workflows/utils/agentNode'
import {
  readRouteButtonRules,
  setHiddenButtons,
} from '@/pages/workflows/utils/routeButtons'
import { getStepKind } from '../../../utils/stepIssues'

/** "NEEDS_OCR" as a person would write it: "Needs OCR". */
const readable = (result: string) => {
  const text = result.replace(/_+/g, ' ').trim().toLowerCase()
  return (text.charAt(0).toUpperCase() + text.slice(1)).replace(/ocr/i, 'OCR')
}

/**
 * Inside one action button's settings: a switch for each route into the step,
 * saying whether the person sees this button when the request arrived that way.
 * Saved as `data.routeButtonRules` on the step; routes are not changed.
 */
export default function RouteReviewSwitches({
  buttonId,
  node: openedNode,
}: {
  buttonId: string
  node: Node
}) {
  const { t } = useLingui()
  const nodes = useNodes()
  const edges = useEdges()
  const { setNodes } = useReactFlow()

  // The live node: the one the panel was opened with does not see new choices.
  const node = nodes.find((n) => n.id === openedNode.id) ?? openedNode
  const saved = readRouteButtonRules(node.data.routeButtonRules)
  const labelOf = (data: unknown) => {
    const rule = (data || {}) as { action?: string; proceedAction?: string }
    return String(rule.action || rule.proceedAction || 'Submit')
  }

  const buttonIds = edges
    .filter((e) => e.source === node.id && nodes.some((n) => n.id === e.target))
    .map((e) => e.id)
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
  if (buttonIds.length < 2 || !sources.length) return null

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
    <div className='space-y-2'>
      <div className='text-12 font-medium text-gray-12'>
        {t`Show this button`}
      </div>
      {sources.flatMap(({ routes, source }) =>
        routes.map((route) => {
          const stored =
            saved.find((r) => r.routeId === route.id)?.hiddenButtonIds ?? []
          // As on the request page: hiding every button hides none.
          const hidden = buttonIds.every((id) => stored.includes(id))
            ? []
            : stored.filter((id) => buttonIds.includes(id))
          return (
            <div data-testid={`route-review-${route.id}`} key={route.id}>
              <SettingSwitchRow
                checked={!hidden.includes(buttonId)}
                title={sentence(source, route.id, labelOf(route.data))}
                onChange={(checked) => {
                  if (checked) {
                    save(
                      route.id,
                      hidden.filter((id) => id !== buttonId),
                    )
                  } else if (hidden.length === buttonIds.length - 1) {
                    showToast({
                      message: t`Keep at least one button for this case.`,
                      variant: 'info',
                    })
                  } else {
                    save(route.id, [...hidden, buttonId])
                  }
                }}
              />
            </div>
          )
        }),
      )}
    </div>
  )
}
