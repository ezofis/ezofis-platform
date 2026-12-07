import { useLingui } from '@lingui/react/macro'
import { useEdges, useNodes, useReactFlow } from '@xyflow/react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import useNewStepStore from '../../stores/useNewStepStore'
import useWorkflowStore from '../../stores/useWorkflowStore'
import { generateId } from '../../utils/generateId'
import { getStepKind, type StepKind } from '../../utils/stepIssues'
import useStepKindLabels from '../nodes/useStepKindLabels'

const nameOf = (data: Record<string, unknown> | undefined, id: string) =>
  String(data?.label || data?.name || id)

/**
 * "New step" card at the top of a step added from the "+" menu: what the
 * step does, where it sits, and what to set up next. Shown until dismissed.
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

  const guide: Partial<Record<StepKind, { todo: string[]; what: string }>> = {
    agent: {
      todo: [
        t`Pick the agent and version`,
        t`Choose what it reads`,
        t`Set where each result goes`,
      ],
      what: t`An AI agent reads the request and its files, then sends it on by its answer.`,
    },
    condition: {
      todo: [
        t`Pick the field to check`,
        t`Add a rule for each path`,
        t`Choose a path for everything else`,
      ],
      what: t`Checks a field and sends the request down one of two or more paths.`,
    },
    connector: {
      todo: [t`Pick the workflow`, t`Match the fields it needs`],
      what: t`Starts another workflow with this request's values.`,
    },
    human: {
      todo: [
        t`Choose who gets it`,
        t`Pick the buttons they see`,
        t`Set a deadline if needed`,
      ],
      what: t`A person gets this request in their inbox and presses one of its buttons.`,
    },
    message: {
      todo: [t`Connect the app`, t`Write the message`],
      what: t`Sends a message and moves straight on.`,
    },
  }
  const info = (kind && guide[kind]) || {
    todo: [t`Open each tab and fill in what it asks for`],
    what: t`Open each tab to set it up.`,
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

  return (
    <section className='animate-in fade-in slide-in-from-top-1 flex shrink-0 flex-col gap-3 rounded-xl border border-primary-5 bg-surface p-4 duration-200'>
      <div className='flex items-start gap-2.5'>
        <Icon
          className='mt-0.5 size-4 shrink-0 text-primary-9'
          name='lucide:sparkle'
        />
        <div className='flex flex-1 flex-col gap-0.5'>
          <span className='text-11 font-semibold tracking-wide text-primary-10 uppercase'>
            {t`New step · ${kindLabel}`}
          </span>
          <span className='text-13 text-gray-12'>{info.what}</span>
        </div>
      </div>
      <dl className='grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-12'>
        <dt className='text-gray-10'>{t`Comes after`}</dt>
        <dd className='font-medium text-gray-13'>{after || t`Nothing yet`}</dd>
        <dt className='text-gray-10'>{t`Then goes to`}</dt>
        <dd className='font-medium text-gray-13'>
          {next || (
            <span className='text-orange-11'>
              {t`Not connected yet, so requests would stop here.`}
            </span>
          )}
        </dd>
      </dl>
      <div className='flex flex-col gap-1'>
        <span className='text-12 font-semibold text-gray-11'>{t`Set up next`}</span>
        <ol className='flex flex-col gap-0.5'>
          {info.todo.map((item, i) => (
            <li className='flex gap-2 text-13 text-gray-12' key={item}>
              <span className='text-gray-9'>{i + 1}.</span>
              {item}
            </li>
          ))}
        </ol>
      </div>
      <div className='flex items-center justify-end gap-2'>
        <Button color='gray' size='xs' variant='outline' onClick={remove}>
          {t`Remove step`}
        </Button>
        <Button size='xs' onClick={() => dismiss(nodeId)}>
          {t`Got it`}
        </Button>
      </div>
    </section>
  )
}
