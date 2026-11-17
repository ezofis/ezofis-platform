import { useLingui } from '@lingui/react/macro'
import { useCallback, useEffect, useState } from 'react'
import {
  agentDataApi,
  AgentDataIssues,
  type DataOverview,
  type DocumentItem,
} from '@/api/v6/agentData'
import Button from '@/components/base/button/Button'
import AgentRulesEditor from './AgentRulesEditor'
import { type LoadStatus, StatusNote } from './AgentReadOnlySections'
import SettingsSection from './SettingsSection'

interface Props {
  slug: string
  disabledReason?: string
  /** Load state of the agent itself: an error is shown, never an empty list. */
  status?: LoadStatus
  onRetry?: () => void
}

/** "Knowledge" section: rule sets you write and edit as rows, and the documents, rule books and price books that were uploaded (with their revisions). */
export default function AgentKnowledgeEditor({
  disabledReason,
  slug,
  status = 'ready',
  onRetry,
}: Props) {
  const { t } = useLingui()
  const [isOpen, setIsOpen] = useState(false)
  const [overview, setOverview] = useState<DataOverview | null>(null)
  const [failed, setFailed] = useState(false)
  const [openRules, setOpenRules] = useState<string | null>(null)
  const [newName, setNewName] = useState<string | null>(null)
  const [problems, setProblems] = useState<string[]>([])
  const disabled = Boolean(disabledReason)

  const load = useCallback(async () => {
    try {
      setOverview(await agentDataApi.overview(slug))
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [slug])
  useEffect(() => {
    if (isOpen && !overview && status === 'ready') void load()
  }, [isOpen, overview, load, status])

  const create = async () => {
    setProblems([])
    try {
      await agentDataApi.createRules(slug, { name: (newName ?? '').trim() })
      const name = (newName ?? '').trim()
      setNewName(null)
      await load()
      setOpenRules(name)
    } catch (e) {
      setProblems(
        e instanceof AgentDataIssues
          ? e.issues.map((i) => i.message)
          : [t`The rule set could not be created.`],
      )
    }
  }

  const stateLabel = (d: DocumentItem) =>
    d.newest.state === 'failed'
      ? t`last upload failed`
      : d.newest.state === 'processing'
        ? t`processing`
        : d.newest.state === 'draft'
          ? t`draft waiting`
          : t`in use`

  return (
    <SettingsSection
      icon='lucide:library'
      isOpen={isOpen}
      title={t`Knowledge`}
      onToggle={() => setIsOpen(!isOpen)}
    >
      <div className='space-y-3' data-testid='agent-knowledge'>
        {status !== 'ready' ? (
          <StatusNote noun={t`documents`} status={status} onRetry={onRetry} />
        ) : (
          <>
            {disabledReason ? (
              <p className='text-11 text-gray-9'>{disabledReason}</p>
            ) : null}
            {failed ? (
              <p
                className='text-12 text-red-10'
                role='alert'
              >{t`The knowledge could not be loaded.`}</p>
            ) : null}
            {openRules ? (
              <AgentRulesEditor
                disabled={disabled}
                gated={overview?.save.evaluation_gate}
                name={openRules}
                slug={slug}
                onChanged={() => void load()}
                onClose={() => setOpenRules(null)}
              />
            ) : (
              <>
                <div className='space-y-1.5'>
                  <div>
                    <div className='text-13 font-medium text-gray-12'>{t`Rule sets`}</div>
                    <p className='text-11 text-gray-9'>{t`Rules the agent can look up by id. You write them here as rows.`}</p>
                  </div>
                  {overview && overview.rule_sets.length === 0 ? (
                    <p className='text-11 text-gray-9'>{t`No rule sets yet.`}</p>
                  ) : null}
                  {overview?.rule_sets.map((r) => (
                    <button
                      className='flex w-full items-center justify-between gap-3 rounded-lg border border-gray-3 px-2.5 py-1.5 text-left hover:bg-surface-hover'
                      data-testid={`agent-rules-${r.name}`}
                      key={r.name}
                      type='button'
                      onClick={() => setOpenRules(r.name)}
                    >
                      <span className='min-w-0 truncate text-12 font-medium text-gray-12'>
                        {r.name}
                      </span>
                      <span className='shrink-0 text-11 text-gray-9'>
                        {r.rows} {t`rules`}
                        {r.has_draft ? ` · ${t`draft waiting`}` : ''}
                      </span>
                    </button>
                  ))}
                  {newName === null ? (
                    <Button
                      color='gray'
                      data-testid='rules-new'
                      disabled={disabled}
                      icon='lucide:plus'
                      label={t`New rule set`}
                      size='xs'
                      variant='outline'
                      onClick={() => setNewName('')}
                    />
                  ) : (
                    <div className='space-y-1.5' data-testid='rules-new-form'>
                      <input
                        aria-label={t`Rule set name`}
                        className='w-full rounded-md border border-gray-4 px-2 py-1 text-12'
                        placeholder={t`Rule set name`}
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                      />
                      {problems.length ? (
                        <ul
                          className='list-disc pl-4 text-12 text-red-10'
                          role='alert'
                        >
                          {problems.map((p) => (
                            <li key={p}>{p}</li>
                          ))}
                        </ul>
                      ) : null}
                      <div className='flex gap-2'>
                        <Button
                          data-testid='rules-create'
                          disabled={!newName.trim()}
                          label={t`Create`}
                          size='xs'
                          onClick={() => void create()}
                        />
                        <Button
                          color='gray'
                          label={t`Cancel`}
                          size='xs'
                          variant='ghost'
                          onClick={() => setNewName(null)}
                        />
                      </div>
                    </div>
                  )}
                </div>

                <div className='space-y-1.5 border-t border-gray-3 pt-3'>
                  <div>
                    <div className='text-13 font-medium text-gray-12'>{t`Uploaded documents`}</div>
                    <p className='text-11 text-gray-9'>{t`Rule books, price books and other documents. A new upload becomes a new revision and the agent uses it once it is read successfully.`}</p>
                  </div>
                  {overview && overview.documents.length === 0 ? (
                    <p className='text-11 text-gray-9'>{t`This agent has no uploaded documents yet.`}</p>
                  ) : null}
                  {overview?.documents.map((d) => (
                    <div
                      className='rounded-lg border border-gray-3 px-2.5 py-1.5'
                      data-testid={`agent-doc-${d.name}`}
                      key={d.name}
                    >
                      <div className='flex items-center justify-between gap-3'>
                        <span className='min-w-0 truncate text-12 font-medium text-gray-12'>
                          {d.name}
                        </span>
                        <span className='shrink-0 text-11 text-gray-9'>
                          {d.revisions} {t`revisions`} · {stateLabel(d)}
                        </span>
                      </div>
                      <div className='text-11 text-gray-9'>
                        {d.newest.file ?? ''}
                        {d.live_revision
                          ? ` · ${t`revision ${d.live_revision} is in use`}`
                          : ''}
                        {d.newest.error ? ` · ${d.newest.error}` : ''}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </SettingsSection>
  )
}
