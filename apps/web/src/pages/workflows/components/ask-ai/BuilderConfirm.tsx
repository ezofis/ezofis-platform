import { useLingui } from '@lingui/react/macro'
import { useReactFlow } from '@xyflow/react'
import { useState } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import showToast from '@/components/base/toast/showToast'
import useWorkflowStore from '../../stores/useWorkflowStore'
import type { Answer } from './AskAiBar'
import { runActions } from './builderActions'

/**
 * Confirm for EZOFIS AI's canvas changes: they are made on the canvas the way
 * clicks would make them. Nothing is stored until the user clicks Save.
 */
export default function BuilderConfirm({
  builder,
  size = 'sm',
}: {
  builder: NonNullable<Answer['builder']>
  size?: 'sm' | 'xs'
}) {
  const { t } = useLingui()
  const { getEdges, getNodes, setEdges, setNodes } = useReactFlow()
  const [state, setState] = useState<'cancelled' | 'done' | 'ready'>('ready')

  const confirm = () => {
    try {
      const next = runActions(builder.actions, getNodes(), getEdges())
      setNodes(next.nodes)
      setEdges(next.edges)
      setState('done')
      const opened = useWorkflowStore.getState().selectedNode
      const focus = next.focus && next.nodes.find((n) => n.id === next.focus)
      // A new step opens, so its options can be finished; an open step shows its new values.
      if (focus && (!opened || opened.id === focus.id))
        useWorkflowStore.getState().selectNode(focus)
      showToast({
        message: t`It's on the canvas. Check it, then click Save to keep it.`,
        toastTitle: t`Done`,
        variant: 'success',
      })
    } catch (e: any) {
      showToast({
        message: e?.message || t`This change could not be made.`,
        toastTitle: t`Not changed`,
        variant: 'error',
      })
    }
  }

  if (state === 'cancelled')
    return (
      <span className='text-12 text-gray-9'>{t`Cancelled. Nothing changed.`}</span>
    )

  return (
    <div className='flex flex-wrap items-center gap-2'>
      <Button
        className={builder.danger ? 'bg-red-9 hover:bg-red-10' : undefined}
        color='primary'
        disabled={state === 'done'}
        leftSection={
          <Icon
            className='size-3.5'
            name={state === 'done' ? 'lucide:check' : 'lucide:check-check'}
          />
        }
        size={size}
        onClick={confirm}
      >
        {state === 'done'
          ? t`Done`
          : builder.danger
            ? t`Confirm and delete`
            : t`Confirm`}
      </Button>
      {state === 'ready' && (
        <Button
          color='gray'
          size={size}
          variant='outline'
          onClick={() => setState('cancelled')}
        >
          {t`Cancel`}
        </Button>
      )}
    </div>
  )
}
