import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import {
  Handle,
  type NodeProps,
  Position,
  useHandleConnections,
  useReactFlow,
  useStore,
} from '@xyflow/react'
import { memo } from 'react'
import { listEmailIntakeMailboxes } from '@/api/v6/emailIntake'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'
import useWorkflowStore from '../../stores/useWorkflowStore'
import { countStepIssues, getStepKind } from '../../utils/stepIssues'
import { isFilledValue } from '../../utils/validateWorkflowSettings'
import useStepKindHints from './useStepKindHints'
import useStepKindLabels from './useStepKindLabels'

const CustomNode = ({ data, id, selected }: NodeProps) => {
  const isTrigger = data.type === 'trigger'
  const isEndNode = data.type === 'end'
  const isDeletable = !isTrigger && !isEndNode
  const { t } = useLingui()
  const hasFolder = useWorkflowStore((state) => isFilledValue(state.folder))
  // A Gmail / Outlook step with no mailbox starts no request, so it is highlighted. Same list as its panel.
  const workflowId = useWorkflowStore((state) => state.workflowId)
  const { data: mailboxes } = useQuery({
    enabled: getStepKind(data) === 'email' && Boolean(workflowId),
    queryKey: ['email-intake', 'mailboxes', String(workflowId)],
    staleTime: 30 * 1000,
    queryFn: () => listEmailIntakeMailboxes(String(workflowId)),
  })
  const hasMailbox = mailboxes ? mailboxes.length > 0 : undefined
  // Recounted only when this step's count changes, so other steps don't re-render.
  const fixCount = useStore((state) => {
    const self = state.nodeLookup.get(id)
    return self
      ? countStepIssues(self, state.nodes, state.edges, {
          hasFolder,
          hasMailbox,
        })
      : 0
  })
  const kindLabels = useStepKindLabels()
  // A person step with nothing before it is the start of the workflow
  const isFirstStep = useStore(
    (state) => !state.edges.some((edge) => edge.target === id),
  )
  const stepKind = getStepKind(data)
  const kind = stepKind === 'human' && isFirstStep ? 'start' : stepKind
  // The Email step is named "Email intake", so the line under it says what it does instead of "Email" again.
  const startsByEmail = stepKind === 'email' && isFirstStep
  const kindLine =
    (startsByEmail && t`Starts this workflow`) ||
    (kind && kindLabels[kind]) ||
    (data.subLabel as string) ||
    t`Click to configure`
  const kindHints = useStepKindHints()
  const hint = kind ? kindHints[kind] : ''
  const fixLine =
    fixCount === 1 ? t`1 thing to finish.` : t`${fixCount} things to finish.`
  const { screenToFlowPosition, setNodes } = useReactFlow()
  const { activeNodeId, openChangeMenu } = useWorkflowStore((state) => state)
  const isActive = id === activeNodeId

  // Check for incoming connections to the target handle
  const connections = useHandleConnections({
    type: 'target',
  })

  // Only show "Trigger" tag if it's a trigger node AND has NO incoming connections (i.e., it's a start node)
  const showTriggerTag = isTrigger && (connections?.length ?? 0) === 0

  const handleMenuClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    const buttonRect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const flowPos = screenToFlowPosition({
      x: buttonRect.left + buttonRect.width / 2,
      y: buttonRect.bottom + 10,
    })
    openChangeMenu(flowPos, id)
  }

  const handleDelete = (e: React.MouseEvent) => {
    e.stopPropagation()
    setNodes((nodes) => nodes.filter((n) => n.id !== id))
  }

  return (
    <div className='group relative'>
      {/* Delete Button (Right of Node) */}
      {(isDeletable as any) && (
        <div
          className={cn(
            'absolute top-1/2 -right-14 z-10 -translate-y-1/2 pl-4 transition-opacity duration-200',
            selected
              ? 'pointer-events-auto opacity-100'
              : 'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100',
          )}
        >
          <button
            className='flex h-8 w-8 items-center justify-center rounded-full border border-gray-2 bg-surface text-gray-8 shadow-md transition-colors hover:border-red-4 hover:bg-red-1 hover:text-red-9'
            title='Delete Node'
            onClick={handleDelete}
          >
            <Icon className='h-4 w-4' name='lucide:trash-2' />
          </button>
        </div>
      )}

      {/* Things still to set on this step */}
      {fixCount > 0 && (
        <div className='animate-in fade-in zoom-in-90 absolute -top-1 -right-1 z-20 duration-200'>
          <span
            aria-label={t`${fixCount} to fix`}
            className='text-10 flex h-4 min-w-4 items-center justify-center rounded-full bg-orange-9 px-1 leading-none font-bold text-white shadow-sm ring-2 ring-white'
            title={t`Open the step to see what to fix`}
          >
            {fixCount}
          </span>
        </div>
      )}

      {/* What this step does, shown when the pointer rests on it */}
      {(hint || fixCount > 0) && !selected && (
        <div
          className='pointer-events-none absolute bottom-full left-1/2 z-30 mb-3 w-max max-w-[300px] -translate-x-1/2 translate-y-1 rounded-xl border border-wf-brand/20 bg-wf-selected px-3.5 py-2.5 text-13 leading-snug text-wf-ink opacity-0 shadow-md transition-all delay-0 duration-150 group-hover:translate-y-0 group-hover:opacity-100 group-hover:delay-500'
          role='tooltip'
        >
          {hint}
          {hint && fixCount > 0 ? ' ' : ''}
          {fixCount > 0 && <span className='font-semibold'>{fixLine}</span>}
        </div>
      )}

      {/* Trigger Label (Top of Node) */}
      {showTriggerTag && (
        <div className='absolute -top-6 left-1 z-10 flex items-center gap-1 text-12 font-bold tracking-wider text-primary-10 uppercase'>
          <Icon className='size-3.5' name='lucide:zap' />
          {t`Trigger`}
        </div>
      )}

      <div
        className={cn(
          'group/node relative w-[280px] overflow-visible rounded-2xl border-2 bg-surface-raised shadow-xs transition-all duration-200',
          isActive && 'z-10 border-green-9 shadow-lg ring-4 ring-green-4',
          selected &&
            !isActive &&
            'z-10 border-primary-9 shadow-md ring-4 ring-primary-3',
          !selected && !isActive
            ? fixCount > 0
              ? 'border-orange-6 hover:border-orange-8 hover:shadow-md'
              : 'border-gray-3 hover:border-primary-7 hover:shadow-md'
            : '',
        )}
      >
        {/* Input Handles (Target) */}
        <Handle
          className='!h-3.5 !w-3.5 !border-2 !border-white !bg-primary-9 !shadow-sm transition-transform hover:scale-125'
          id='t-top'
          position={Position.Top}
          type='target'
        />
        <Handle
          className='!h-3.5 !w-3.5 !border-2 !border-white !bg-primary-9 !shadow-sm transition-transform hover:scale-125'
          id='t-bottom'
          position={Position.Bottom}
          type='target'
        />
        <Handle
          className='!h-3.5 !w-3.5 !border-2 !border-white !bg-primary-9 !shadow-sm transition-transform hover:scale-125'
          id='t-left'
          position={Position.Left}
          type='target'
        />
        <Handle
          className='!h-3.5 !w-3.5 !border-2 !border-white !bg-primary-9 !shadow-sm transition-transform hover:scale-125'
          id='t-right'
          position={Position.Right}
          type='target'
        />

        <div className='flex items-center gap-3 px-4 py-3.5'>
          {/* Main Icon Container */}
          <div
            className={cn(
              'flex size-12 shrink-0 items-center justify-center rounded-xl transition-transform duration-200 group-hover/node:scale-105',
              (data.icon as string)?.startsWith('logos:') ||
                (data.icon as string)?.startsWith('vscode-icons:')
                ? 'bg-transparent'
                : 'border border-gray-2 bg-surface shadow-inner',
            )}
            style={{
              backgroundColor:
                (data.icon as string)?.startsWith('logos:') ||
                (data.icon as string)?.startsWith('vscode-icons:')
                  ? 'transparent'
                  : `${(data.iconColor as string) || '#ef4444'}10`,
            }}
          >
            <Icon
              name={(data.icon as string) || 'lucide:box'}
              className={cn(
                'drop-shadow-sm',
                (data.icon as string)?.startsWith('logos:') ||
                  (data.icon as string)?.startsWith('vscode-icons:')
                  ? 'size-8'
                  : 'size-6',
              )}
              style={{
                color:
                  (data.icon as string)?.startsWith('logos:') ||
                  (data.icon as string)?.startsWith('vscode-icons:')
                    ? undefined
                    : (data.iconColor as string) || '#ef4444',
              }}
            />
          </div>

          {/* Label and Status */}
          <div className='flex flex-1 flex-col gap-0.5 overflow-hidden'>
            <span
              className='truncate font-inter text-14 font-semibold text-wf-ink'
              title={data.label as string}
            >
              {data.stepNumber ? `${data.stepNumber}. ` : ''}
              {data.label as string}
            </span>
            <span
              className='flex min-w-0 items-center gap-1.5 text-12 text-wf-muted'
              title={
                startsByEmail ? kindLine : (data.subLabel as string) || kindLine
              }
            >
              <span className='truncate'>{kindLine}</span>
              {Boolean(data.SlaSettings) && (
                <span className='flex shrink-0 items-center gap-0.5 rounded-full bg-primary-2 px-1.5 text-11 font-semibold text-primary-10'>
                  <Icon className='size-3' name='lucide:timer' />
                  {t`SLA`}
                </span>
              )}
            </span>
          </div>

          {/* Dropdown / Status Arrow */}
          <div
            className='cursor-pointer rounded-full p-1.5 transition-colors group-hover/node:bg-gray-2 hover:bg-gray-3'
            onClick={handleMenuClick}
          >
            <Icon className='size-5 text-gray-9' name='lucide:chevron-down' />
          </div>
        </div>

        {/* Output Handles (Source) */}
        <Handle
          className='!h-3.5 !w-3.5 !border-2 !border-white !bg-primary-9 !shadow-sm transition-transform hover:scale-125'
          id='s-top'
          position={Position.Top}
          type='source'
        />
        <Handle
          className='!h-3.5 !w-3.5 !border-2 !border-white !bg-primary-9 !shadow-sm transition-transform hover:scale-125'
          id='s-bottom'
          position={Position.Bottom}
          type='source'
        />
        <Handle
          className='!h-3.5 !w-3.5 !border-2 !border-white !bg-primary-9 !shadow-sm transition-transform hover:scale-125'
          id='s-left'
          position={Position.Left}
          type='source'
        />
        <Handle
          className='!h-3.5 !w-3.5 !border-2 !border-white !bg-primary-9 !shadow-sm transition-transform hover:scale-125'
          id='s-right'
          position={Position.Right}
          type='source'
        />
      </div>
    </div>
  )
}

export default memo(CustomNode)
