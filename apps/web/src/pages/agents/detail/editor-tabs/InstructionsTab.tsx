import AgentInstructionSection from '@/pages/workflows/components/settings/common/AgentInstructionSection'
import type { AgentTabProps } from '../tabs'
import { useEditState } from './editState'

/** The agent's instruction text; saved with the shared draft (autosave). */
export default function InstructionsTab(_: AgentTabProps) {
  const { disabledReason, editor, failed } = useEditState()
  return (
    <div className='flex flex-col gap-3'>
      <AgentInstructionSection
        disabledReason={disabledReason}
        failed={failed}
        instructions={editor.content?.instructions ?? ''}
        // The node note belongs to a workflow step, not to the agent.
        note=''
        showNote={false}
        defaultOpen
        onInstructions={(value) =>
          editor.edit((prev) => ({ ...prev, instructions: value }))
        }
        onNote={() => undefined}
      />
    </div>
  )
}
