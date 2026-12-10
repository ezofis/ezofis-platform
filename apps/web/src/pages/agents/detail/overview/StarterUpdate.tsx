import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import { agentDraftApi } from '@/api/v6/agentDraft'
import Button from '@/components/base/button/Button'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import { useAgentDetail } from '../AgentDetailContext'
import { overviewHeading, overviewSection } from './sectionStyle'

/**
 * A newer version of an agent EZOFIS ships. Taking it writes a draft only; the
 * person's own changes stay unless they tick EZOFIS's value.
 */
export default function StarterUpdate() {
  const { t } = useLingui()
  const { session, slug } = useAgentDetail()
  const draft = session.editor.server
  const [take, setTake] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const update = draft?.starterUpdate
  if (!draft?.writable.includes('starter_update')) return null
  if (!update && !message) return null

  const apply = async () => {
    setSaving(true)
    setMessage('')
    try {
      await agentDraftApi.saveSection(
        slug,
        'starter_update',
        { take },
        draft.etag,
      )
      setMessage(
        t`The update is saved as a draft. Try it, evaluate it, then publish.`,
      )
      setTake([])
    } catch {
      setMessage(t`The update could not be saved. Try again.`)
    } finally {
      await session.editor.reload()
      setSaving(false)
    }
  }

  return (
    <section className={overviewSection} data-testid='agent-starter-update'>
      <h3 className={overviewHeading}>{t`Update available`}</h3>
      {update ? (
        <>
          {update.changes.length ? (
            <ul className='list-disc pl-5 text-12 text-gray-11'>
              {update.changes.map((path) => (
                <li key={path}>{path}</li>
              ))}
            </ul>
          ) : null}
          {update.conflicts.length ? (
            <p className='text-12 text-orange-11'>
              {t`You also changed these. Yours are kept unless you tick them.`}
            </p>
          ) : null}
          {update.conflicts.map((c) => {
            const yours = c.yours
            const shipped = c.shipped
            return (
              <div key={c.path}>
                <InputCheckbox
                  checked={take.includes(c.path)}
                  label={c.path}
                  onChange={(on) =>
                    setTake((prev) =>
                      on ? [...prev, c.path] : prev.filter((p) => p !== c.path),
                    )
                  }
                />
                <p className='text-12 break-words text-gray-9'>
                  {t`Yours: ${yours}`}
                </p>
                <p className='text-12 break-words text-gray-9'>
                  {t`New: ${shipped}`}
                </p>
              </div>
            )
          })}
          <Button
            color='primary'
            disabled={session.editor.dirty}
            label={t`Create draft with update`}
            loading={saving}
            size='sm'
            onClick={() => void apply()}
          />
        </>
      ) : null}
      {message ? (
        <p className='text-12 text-gray-11' role='status'>
          {message}
        </p>
      ) : null}
    </section>
  )
}
