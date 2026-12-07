import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import { agentDraftApi } from '@/api/v6/agentDraft'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import { useAgentDetail } from '../AgentDetailContext'
import { overviewHeading, overviewSection, overviewText } from './sectionStyle'

/**
 * How much the agent may read in one run. Saved like any edit of the shared
 * draft: live at once, or waiting for an evaluation when the tenant asks.
 */
export default function ReadingLimit() {
  const { t } = useLingui()
  const { session, slug } = useAgentDetail()
  const draft = session.editor.server
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const limit = draft?.readingLimit
  if (!draft || !limit || !draft.writable.includes('limits')) return null

  const names: Record<string, string> = {
    large: t`Large documents`,
    standard: t`Standard`,
    very_large: t`Very large`,
  }
  const options = limit.levels
    .filter((l) => l.allowed)
    .map((l) => ({ id: l.level, name: names[l.level] ?? l.level }))

  const save = async (level: string) => {
    if (level === limit.level || saving) return
    setSaving(true)
    setMessage('')
    try {
      const result = await agentDraftApi.saveSection(
        slug,
        'limits',
        { level },
        draft.etag,
      )
      setMessage(
        result.state === 'live'
          ? t`Saved. It is live now.`
          : t`Saved as a draft. Publish it to make it live.`,
      )
    } catch {
      setMessage(t`The reading limit could not be saved. Try again.`)
    } finally {
      await session.editor.reload()
      setSaving(false)
    }
  }

  return (
    <section className={overviewSection} data-testid='agent-reading-limit'>
      <h3 className={overviewHeading}>{t`Reading limit`}</h3>
      {/* Unsaved text would be lost by the reload after saving. */}
      <fieldset disabled={saving || session.editor.dirty}>
        <InputSegmentedControl
          options={options}
          value={
            options.find((o) => o.id === limit.level) ?? {
              id: '',
              name: '',
            }
          }
          onChange={(o) => void save(String(o.id))}
        />
      </fieldset>
      <p className={overviewText}>
        {t`Raise this if the agent stops before finishing large documents. A higher limit can cost more per run.`}
      </p>
      {message ? (
        <p className='text-12 text-gray-11' role='status'>
          {message}
        </p>
      ) : null}
    </section>
  )
}
