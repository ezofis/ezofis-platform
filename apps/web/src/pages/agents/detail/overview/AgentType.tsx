import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import { agentDraftApi } from '@/api/v6/agentDraft'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import { useAgentDetail } from '../AgentDetailContext'
import { overviewHeading, overviewSection, overviewText } from './sectionStyle'

/** Whether the agent runs as a workflow step or fills a form in a chat, and the control that changes it. */
export default function AgentType() {
  const { t } = useLingui()
  const { session, slug } = useAgentDetail()
  const draft = session.editor.server
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const current = draft?.agentType
  if (!draft || !current) return null

  const options = [
    { id: 'workflow', name: t`Workflow agent` },
    { id: 'chat', name: t`Chat agent` },
  ]
  const inUse = draft.usedBy == null || draft.usedBy.count > 0
  const locked = !draft.writable.includes('kind') || inUse

  const save = async (value: string) => {
    if (value === current || saving) return
    setSaving(true)
    setMessage('')
    try {
      await agentDraftApi.saveSection(slug, 'kind', value, draft.etag)
      setMessage(t`Saved as a draft. Publish it to make it live.`)
    } catch {
      setMessage(t`The type could not be changed. Try again.`)
    } finally {
      await session.editor.reload()
      setSaving(false)
    }
  }

  return (
    <section className={overviewSection} data-testid='agent-type'>
      <h3 className={overviewHeading}>{t`Type`}</h3>
      {/* Unsaved text would be lost by the reload after saving. */}
      <fieldset disabled={locked || saving || session.editor.dirty}>
        <InputSegmentedControl
          options={options}
          value={options.find((o) => o.id === current) ?? options[0]}
          onChange={(o) => void save(String(o.id))}
        />
      </fieldset>
      <p className={overviewText}>
        {current === 'chat'
          ? t`Fills a form by chatting with a person, so it needs a form. In the form builder, set the layout to Conversational and choose this agent.`
          : t`Runs as a step in a workflow and decides what happens next.`}
      </p>
      <p className='text-12 text-gray-10'>
        {inUse
          ? t`To change the type, first take the agent out of the workflows that use it.`
          : t`Changing it keeps the instructions, skills, rules and tables. Output fields and test cases belong to the type, so check them before you publish.`}
      </p>
      {message ? (
        <p className='text-12 text-gray-11' role='status'>
          {message}
        </p>
      ) : null}
    </section>
  )
}
