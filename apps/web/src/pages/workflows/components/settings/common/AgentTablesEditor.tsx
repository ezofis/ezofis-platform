import { useLingui } from '@lingui/react/macro'
import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react'
import {
  agentDataApi,
  type DataOverview,
} from '@/api/v6/agentData'
import Button from '@/components/base/button/Button'
import { type LoadStatus, StatusNote } from './AgentReadOnlySections'
import { AgentEmpty } from './AgentStates'
import AgentTableEditor from './AgentTableEditor'
import NewAgentTable from './NewAgentTable'
import SettingCard from './SettingCard'
import SettingsSection, { SectionsOpenByDefault } from './SettingsSection'

interface Props {
  slug: string
  disabledReason?: string
  /** Load state of the agent itself: an error is shown, never an empty list. */
  status?: LoadStatus
  onRetry?: () => void
  /** The agent's Fields table, listed first and opened like any other table. */
  fields?: (onClose: () => void) => ReactNode
}

/** "Tables" section: price books, limits, option rules. Create a table, edit its rows like a sheet, see the history. */
export default function AgentTablesEditor({
  disabledReason,
  fields,
  slug,
  status = 'ready',
  onRetry,
}: Props) {
  const { t } = useLingui()
  // Starts open where sections open by default (the Agents tabs), so the data loads without a click.
  const [isOpen, setIsOpen] = useState(useContext(SectionsOpenByDefault))
  const [overview, setOverview] = useState<DataOverview | null>(null)
  const [failed, setFailed] = useState(false)
  const [openTable, setOpenTable] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [fieldsOpen, setFieldsOpen] = useState(false)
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

  const tables = overview?.tables ?? []
  const tableCount = tables.length + (fields ? 1 : 0)
  return (
    <SettingsSection
      icon='lucide:table-2'
      isOpen={isOpen}
      title={t`Tables`}
      variant='premium'
      onToggle={() => setIsOpen(!isOpen)}
    >
      <div className='flex flex-col gap-2.5 py-1' data-testid='agent-tables'>
        {status !== 'ready' ? (
          <StatusNote noun={t`tables`} status={status} onRetry={onRetry} />
        ) : (
          <>
            {disabledReason ? (
              <p className='text-11 text-gray-9'>{disabledReason}</p>
            ) : null}
            {failed ? (
              <p
                className='text-12 text-red-10'
                role='alert'
              >{t`The tables could not be loaded.`}</p>
            ) : null}
            {fields && fieldsOpen ? (
              fields(() => setFieldsOpen(false))
            ) : openTable ? (
              <AgentTableEditor
                disabled={disabled}
                gated={overview?.save.evaluation_gate}
                name={openTable}
                slug={slug}
                otherTables={tables
                  .filter((x) => x.name !== openTable)
                  .map((x) => x.name)}
                onChanged={() => void load()}
                onClose={() => setOpenTable(null)}
              />
            ) : creating ? (
              <NewAgentTable
                slug={slug}
                templates={overview?.templates ?? []}
                onCancel={() => setCreating(false)}
                onCreated={(name) => {
                  setCreating(false)
                  void load()
                  setOpenTable(name)
                }}
              />
            ) : (
              <SettingCard
                description={
                  fields
                    ? t`The fields the agent gives back, and lists it can look things up in.`
                    : t`Lists the agent can look things up in.`
                }
                icon='lucide:table-2'
                iconClassName='text-blue-10'
                title={t`Tables`}
                status={
                  !overview
                    ? undefined
                    : tableCount === 0
                      ? t`None yet`
                      : tableCount === 1
                        ? t`1 table`
                        : t`${tableCount} tables`
                }
              >
                {fields ? (
                  <button
                    className='flex w-full items-center justify-between gap-3 rounded-lg border border-gray-3 px-3 py-2.5 text-left hover:bg-surface-hover'
                    data-testid='agent-fields-table'
                    type='button'
                    onClick={() => setFieldsOpen(true)}
                  >
                    <span className='min-w-0 truncate text-13 font-medium text-gray-13'>
                      {t`Fields`}
                    </span>
                    <span className='shrink-0 text-12 text-gray-10'>
                      {t`Fields table`}
                    </span>
                  </button>
                ) : null}
                {overview && tables.length === 0 ? (
                  <AgentEmpty icon='lucide:table'>{t`This agent has no tables yet. A table is a list the agent looks things up in, such as a price book.`}</AgentEmpty>
                ) : null}
                {tables.map((tb) => (
                  <button
                    className='flex w-full items-center justify-between gap-3 rounded-lg border border-gray-3 px-3 py-2.5 text-left hover:bg-surface-hover'
                    data-testid={`agent-table-${tb.name}`}
                    key={tb.name}
                    type='button'
                    onClick={() => setOpenTable(tb.name)}
                  >
                    <span className='min-w-0 truncate text-13 font-medium text-gray-13'>
                      {tb.name}
                    </span>
                    <span className='shrink-0 text-12 text-gray-10'>
                      {tb.template ? t`Option rules` : t`Lookup table`} ·{' '}
                      {tb.rows} {t`rows`}
                      {tb.has_draft ? ` · ${t`draft waiting`}` : ''}
                      {!tb.declared ? ` · ${t`not used by this agent`}` : ''}
                    </span>
                  </button>
                ))}
                <Button
                  className='font-semibold'
                  color='gray'
                  data-testid='table-new'
                  disabled={disabled}
                  label={t`+ New table`}
                  size='xs'
                  variant='outline'
                  onClick={() => setCreating(true)}
                />
              </SettingCard>
            )}
          </>
        )}
      </div>
    </SettingsSection>
  )
}
