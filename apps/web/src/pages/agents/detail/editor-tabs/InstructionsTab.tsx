import { useLingui } from '@lingui/react/macro'
import AgentInstructionSection from '@/pages/workflows/components/settings/common/AgentInstructionSection'
import SettingCard from '@/pages/workflows/components/settings/common/SettingCard'
import type { AgentTabProps } from '../tabs'
import { useEditState } from './editState'
import FieldsTable from './FieldsTable'

/** The agent's instruction text; saved with the shared draft (autosave). */
export default function InstructionsTab({ slug }: AgentTabProps) {
  const { t } = useLingui()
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
      <SettingCard
        description={t`What the agent looks for and gives back. The same table as under Tables.`}
        icon='lucide:list'
        title={t`Fields to extract`}
      >
        <FieldsTable disabled={Boolean(disabledReason)} slug={slug} />
      </SettingCard>
    </div>
  )
}
