import { useLingui } from '@lingui/react/macro'
import { useEdges, useNodes, useReactFlow } from '@xyflow/react'
import Icon from '@/components/base/icon/Icon'
import useNewStepStore from '../../stores/useNewStepStore'
import useWorkflowStore from '../../stores/useWorkflowStore'
import { generateId } from '../../utils/generateId'
import { getStepKind, type StepKind } from '../../utils/stepIssues'
import useStepKindLabels from '../nodes/useStepKindLabels'

const nameOf = (data: Record<string, unknown> | undefined, id: string) =>
  String(data?.label || data?.name || id)

/**
 * Slim "New step" line at the top of a step added from the "+" menu: where it
 * sits, with Remove (undo the insert) and dismiss. Shown until dismissed.
 */
export default function NewStepCard() {
  const { t } = useLingui()
  const nodeId = useWorkflowStore((s) => s.selectedNode?.id)
  const isNew = useNewStepStore((s) =>
    Boolean(nodeId && s.ids.includes(nodeId)),
  )
  const dismiss = useNewStepStore((s) => s.dismiss)
  const nodes = useNodes()
  const edges = useEdges()
  const kindLabels = useStepKindLabels()
  const { setEdges, setNodes } = useReactFlow()
  if (!nodeId || !isNew) return null

  const node = nodes.find((n) => n.id === nodeId)
  if (!node) return null
  const kind = getStepKind((node.data || {}) as Record<string, unknown>)
  const names = (ids: string[]) =>
    ids
      .map((id) => nodes.find((n) => n.id === id))
      .filter(Boolean)
      .map((n) => nameOf(n!.data, n!.id))
      .join(', ')
  const after = names(
    edges.filter((e) => e.target === nodeId).map((e) => e.source),
  )
  const next = names(
    edges.filter((e) => e.source === nodeId).map((e) => e.target),
  )

  // What the step does, as a hover hint on the line.
  const what: Partial<Record<StepKind, string>> = {
    agent: t`An AI agent reads the request and its files, then sends it on by its answer.`,
    condition: t`Checks a field and sends the request down one of two or more paths.`,
    connector: t`Starts another workflow with this request's values.`,
    human: t`A person gets this request in their inbox and presses one of its buttons.`,
    message: t`Sends a message and moves straight on.`,
  }
  const kindLabel = (kind && kindLabels[kind]) || t`Step`

  // Undo the insert: drop the step and join the steps on either side again.
  const remove = () => {
    const incoming = edges.filter((e) => e.target === nodeId)
    const outgoing = edges.filter((e) => e.source === nodeId)
    const rejoin =
      incoming.length === 1 && outgoing.length === 1
        ? [
            {
              id: generateId(),
              source: incoming[0].source,
              sourceHandle: incoming[0].sourceHandle,
              target: outgoing[0].target,
              targetHandle: outgoing[0].targetHandle,
              type: 'custom',
            },
          ]
        : []
    dismiss(nodeId)
    setEdges((eds) =>
      eds
        .filter((e) => e.source !== nodeId && e.target !== nodeId)
        .concat(rejoin),
    )
    setNodes((ns) => ns.filter((n) => n.id !== nodeId))
    useWorkflowStore.getState().closePanel()
  }

  // One slim line: new, where it sits, undo or dismiss. The tabs show what's left.
  return (
    <div
      className='animate-in fade-in slide-in-from-top-1 flex shrink-0 items-center gap-2 rounded-lg border border-primary-4 bg-primary-1 py-1.5 pr-1 pl-2.5 text-12 duration-200'
      title={(kind && what[kind]) || undefined}
    >
      <Icon
        className='size-3.5 shrink-0 text-primary-9'
        name='lucide:sparkle'
      />
      <span className='shrink-0 font-semibold text-primary-11'>
        {t`New ${kindLabel}`}
      </span>
      <span className='flex min-w-0 flex-1 items-center gap-1 text-gray-11'>
        <span className='truncate'>{after || t`Nothing yet`}</span>
        <Icon
          className='size-3 shrink-0 text-gray-8'
          name='lucide:arrow-right'
        />
        {next ? (
          <span className='truncate'>{next}</span>
        ) : (
          <span className='truncate text-orange-11'>{t`Not connected yet`}</span>
        )}
      </span>
      <button
        className='shrink-0 rounded-md px-1.5 py-0.5 font-medium text-gray-10 transition-colors duration-150 hover:bg-red-3 hover:text-red-11 active:scale-95'
        type='button'
        onClick={remove}
      >
        {t`Remove`}
      </button>
      <button
        aria-label={t`Dismiss`}
        className='flex size-6 shrink-0 items-center justify-center rounded-md text-gray-9 transition-colors duration-150 hover:bg-primary-3 hover:text-gray-12 active:scale-95'
        title={t`Dismiss`}
        type='button'
        onClick={() => dismiss(nodeId)}
      >
        <Icon className='size-3.5' name='lucide:x' />
      </button>
    </div>
  )
}
