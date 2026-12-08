import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import { agentDraftApi } from '@/api/v6/agentDraft'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import { useAgentDetail } from '../AgentDetailContext'
import { overviewHeading, overviewSection, overviewText } from './sectionStyle'

/** Chat agents: how many follow-up questions before the person finishes the form themselves. */
export default function FollowUpLimit() {
  const { t } = useLingui()
  const { session, slug } = useAgentDetail()
  const draft = session.editor.server
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const current = draft?.maxFollowUps
  if (!draft || current == null || !draft.writable.includes('chat')) return null

  const options = [...new Set([1, 2, 3, 4, 5, current])]
    .sort((a, b) => a - b)
    .map((n) => ({ id: String(n), name: String(n) }))

  const save = async (value: number) => {
    if (value === current || saving) return
    setSaving(true)
    setMessage('')
    try {
      const result = await agentDraftApi.saveSection(
        slug,
        'chat',
        { max_follow_ups: value },
        draft.etag,
      )
      setMessage(
        result.state === 'live'
          ? t`Saved. It is live now.`
          : t`Saved as a draft. Publish it to make it live.`,
      )
    } catch {
      setMessage(t`The follow-up limit could not be saved. Try again.`)
    } finally {
      await session.editor.reload()
      setSaving(false)
    }
  }

  return (
    <section className={overviewSection} data-testid='agent-follow-up-limit'>
      <h3 className={overviewHeading}>{t`Follow-up questions`}</h3>
      {/* Unsaved text would be lost by the reload after saving. */}
      <fieldset disabled={saving || session.editor.dirty}>
        <InputSegmentedControl
          options={options}
          value={options.find((o) => o.id === String(current)) ?? options[0]}
          onChange={(o) => void save(Number(o.id))}
        />
      </fieldset>
      <p className={overviewText}>
        {t`After this many, the person completes the rest in the form.`}
      </p>
      {message ? (
        <p className='text-12 text-gray-11' role='status'>
          {message}
        </p>
      ) : null}
    </section>
  )
}
