import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import {
  getPromptAgentFormat,
  type PromptAgentStep,
} from '@/api/v6/promptAgentPrompts'
import Button from '@/components/base/button/Button'
import showToast from '@/components/base/toast/showToast'
import type { PromptAgentSettings } from '../../utils/promptAgentNode'
import PanelCard from '../panel-shell/PanelCard'
import { messageOf } from './promptAgentPromptFile'

/**
 * Under the prompt of an older step, whose prompt is saved outside the workflow. The invoice reading one can be moved onto
 * the step. The classification one can't: its Success means "this is an invoice", which an own prompt doesn't decide.
 */
export default function PromptAgentOlderPromptNote({
  model,
  prompt,
  step,
  workflowId,
  onMove,
}: {
  model: null | string
  prompt: string
  step: PromptAgentStep
  workflowId: string
  onMove: (
    own: Pick<PromptAgentSettings, 'format' | 'model' | 'prompt'>,
  ) => void
}) {
  const { t } = useLingui()
  const [moving, setMoving] = useState(false)

  // Nothing changes on the step until the format is known, so a failure leaves it working as before.
  const move = async () => {
    setMoving(true)
    try {
      const text = prompt.trim()
      const format = await getPromptAgentFormat(workflowId, text)
      onMove({ format, model: model || undefined, prompt: text })
      showToast({
        message: t`Check the answer format below, then save the workflow.`,
        variant: 'success',
      })
    } catch (error) {
      showToast({
        message: messageOf(
          error,
          t`The answer format could not be worked out.`,
        ),
        variant: 'error',
      })
    } finally {
      setMoving(false)
    }
  }

  if (step === 'classification')
    return (
      <PanelCard title={t`This is an older step`}>
        <p className='text-12 text-wf-muted'>
          {t`It keeps working: Success means the file is an invoice. To sort documents into your own categories, use the Classification step instead.`}
        </p>
      </PanelCard>
    )

  return (
    <PanelCard
      title={t`This is an older step`}
      action={
        <Button
          color='gray'
          disabled={!prompt.trim()}
          label={t`Move to own prompt`}
          loading={moving}
          size='sm'
          variant='outline'
          onClick={() => void move()}
        />
      }
    >
      <p className='text-12 text-wf-muted'>
        {t`Its prompt is saved outside the workflow. Move it onto the step to set the answer format and copy it with the workflow. Success then means the prompt ran and every required field is filled.`}
      </p>
      <p className='text-12 text-wf-muted'>
        {t`If a later step uploads the invoice, keep invoice_header and line_items in the answer format.`}
      </p>
    </PanelCard>
  )
}
