import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { AgentKnowledgeDoc, AgentTableInfo } from '@/api/v6/agentDraft'
import Button from '@/components/base/button/Button'
import SettingsSection from './SettingsSection'

/** `ready` shows the lists; `loading` and `error` never look like "nothing exists". */
export type LoadStatus = 'error' | 'loading' | 'ready'

function Row({
  meta,
  name,
  testId,
}: {
  meta: string
  name: string
  testId: string
}) {
  return (
    <div
      className='flex items-center justify-between gap-3 rounded-lg border border-gray-3 px-2.5 py-1.5'
      data-testid={testId}
    >
      <span className='min-w-0 truncate text-12 font-medium text-gray-12'>
        {name}
      </span>
      <span className='shrink-0 text-11 text-gray-9'>{meta}</span>
    </div>
  )
}

export function StatusNote({
  noun,
  status,
  onRetry,
}: {
  noun: string
  status: Exclude<LoadStatus, 'ready'>
  onRetry?: () => void
}) {
  const { t } = useLingui()
  if (status === 'loading')
    return <p className='text-11 text-gray-9'>{t`Loading...`}</p>
  return (
    <div
      className='flex flex-wrap items-center justify-between gap-2 rounded-lg bg-red-2 px-3 py-2 text-12 text-red-11'
      data-testid='agent-section-error'
      role='alert'
    >
      <span>{t`Could not load the ${noun} of this agent.`}</span>
      {onRetry ? (
        <Button
          color='red'
          label={t`Try again`}
          size='sm'
          variant='outline'
          onClick={onRetry}
        />
      ) : null}
    </div>
  )
}

const revision = (active: number | null, none: string, label: string) =>
  active == null ? none : `${label} ${active}`

interface DocsProps {
  docs: AgentKnowledgeDoc[]
  status: LoadStatus
  onRetry?: () => void
}

interface TablesProps {
  status: LoadStatus
  tables: AgentTableInfo[]
  onRetry?: () => void
}

/** Documents and rule books the agent reads. Editing arrives in a later release. */
export function AgentKnowledgeSection({ docs, status, onRetry }: DocsProps) {
  const { t } = useLingui()
  const [isOpen, setIsOpen] = useState(false)
  const noun = t`documents`
  return (
    <SettingsSection
      icon='lucide:library'
      isOpen={isOpen}
      title={t`Knowledge`}
      onToggle={() => setIsOpen(!isOpen)}
    >
      <div className='space-y-2' data-testid='agent-knowledge'>
        {status !== 'ready' ? (
          <StatusNote noun={noun} status={status} onRetry={onRetry} />
        ) : docs.length === 0 ? (
          <p className='text-11 text-gray-9'>
            {t`This agent has no documents yet.`}
          </p>
        ) : (
          docs.map((d) => (
            <Row
              key={d.name}
              name={d.name}
              testId={`agent-doc-${d.name}`}
              meta={revision(
                d.activeRevision,
                t`Nothing uploaded yet`,
                t`Version`,
              )}
            />
          ))
        )}
        <p className='text-11 text-gray-9'>
          {t`You can see the documents here. Adding and removing them arrives next.`}
        </p>
      </div>
    </SettingsSection>
  )
}

/** Lookup tables. Editing arrives in a later release. */
export function AgentTablesSection({ status, tables, onRetry }: TablesProps) {
  const { t } = useLingui()
  const [isOpen, setIsOpen] = useState(false)
  const noun = t`tables`
  return (
    <SettingsSection
      icon='lucide:table-2'
      isOpen={isOpen}
      title={t`Tables`}
      onToggle={() => setIsOpen(!isOpen)}
    >
      <div className='space-y-2' data-testid='agent-tables'>
        {status !== 'ready' ? (
          <StatusNote noun={noun} status={status} onRetry={onRetry} />
        ) : tables.length === 0 ? (
          <p className='text-11 text-gray-9'>
            {t`This agent has no tables yet.`}
          </p>
        ) : (
          tables.map((tb) => (
            <Row
              key={tb.name}
              name={tb.name}
              testId={`agent-table-${tb.name}`}
              meta={revision(
                tb.activeRevision,
                t`Nothing uploaded yet`,
                t`Version`,
              )}
            />
          ))
        )}
        <p className='text-11 text-gray-9'>
          {t`You can see the tables here. Editing rows arrives next.`}
        </p>
      </div>
    </SettingsSection>
  )
}
