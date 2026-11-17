import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { AgentKnowledgeDoc, AgentTableInfo } from '@/api/v6/agentDraft'
import SettingsSection from './SettingsSection'

const formatSize = (size?: number) => {
  if (size == null) return ''
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

/** Documents the agent can read. Editing arrives in a later release. */
export function AgentKnowledgeSection({ docs }: { docs: AgentKnowledgeDoc[] }) {
  const { t } = useLingui()
  const [isOpen, setIsOpen] = useState(false)
  return (
    <SettingsSection
      icon='lucide:library'
      isOpen={isOpen}
      title={t`Knowledge`}
      onToggle={() => setIsOpen(!isOpen)}
    >
      <div className='space-y-2' data-testid='agent-knowledge'>
        {docs.length === 0 ? (
          <p className='text-11 text-gray-9'>
            {t`This agent has no documents yet.`}
          </p>
        ) : (
          docs.map((d) => (
            <Row
              key={d.name}
              name={d.name}
              testId={`agent-doc-${d.name}`}
              meta={[
                d.pages ? `${d.pages} ${t`pages`}` : '',
                formatSize(d.size),
              ]
                .filter(Boolean)
                .join(' · ')}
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

/** Lookup tables with row counts. Editing arrives in a later release. */
export function AgentTablesSection({ tables }: { tables: AgentTableInfo[] }) {
  const { t } = useLingui()
  const [isOpen, setIsOpen] = useState(false)
  return (
    <SettingsSection
      icon='lucide:table-2'
      isOpen={isOpen}
      title={t`Tables`}
      onToggle={() => setIsOpen(!isOpen)}
    >
      <div className='space-y-2' data-testid='agent-tables'>
        {tables.length === 0 ? (
          <p className='text-11 text-gray-9'>
            {t`This agent has no tables yet.`}
          </p>
        ) : (
          tables.map((tb) => (
            <Row
              key={tb.name}
              meta={`${tb.rows} ${t`rows`}`}
              name={tb.name}
              testId={`agent-table-${tb.name}`}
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
