import { useLingui } from '@lingui/react/macro'
import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react'
import type { AgentDataTable } from '@/api/v6/agentDataTables'
import { agentDataApi, type DataOverview } from '@/api/v6/agentData'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'
import { type LoadStatus, StatusNote } from './AgentReadOnlySections'
import { AgentEmpty } from './AgentStates'
import AgentTableEditor from './AgentTableEditor'
import AgentWriteAccess from './AgentWriteAccess'
import DynamicTableRows from './DynamicTableRows'
import NewAgentTable from './NewAgentTable'
import { type NewField } from './NewFieldGrid'
import SettingCard from './SettingCard'
import SettingsSection, { SectionsOpenByDefault } from './SettingsSection'
import TurnIntoDynamic from './TurnIntoDynamic'

export interface AgentDynamicTables {
  tables: AgentDataTable[]
  /** `taken` are names the agent already uses for something else. */
  link: (table: { id: string; name: string }, taken?: string[]) => Promise<void>
  unlink: (name: string) => Promise<void>
  /** The key column of a table the agent may write to; null takes writing away. */
  setWriteKey: (name: string, key: null | string) => Promise<void>
}

export interface AgentFieldTables {
  /** One table per group of fields, besides the top-level "Fields". */
  groups: string[]
  /** Names a new field table cannot take. */
  taken: string[]
  /** The rows of one table; `''` is the top-level one. */
  sheet: (group: string) => ReactNode
  onCreate: (name: string, rows: NewField[]) => void
}

interface Props {
  slug: string
  disabledReason?: string
  /** Tables of Settings the agent reads. */
  dynamic?: AgentDynamicTables
  /** The agent's field tables: listed first and edited right there. */
  fields?: AgentFieldTables
  /** Load state of the agent itself: an error is shown, never an empty list. */
  status?: LoadStatus
  /** A table was added, saved or removed: that saves the agent too. */
  onChanged?: () => void
  onRetry?: () => void
}

/** "Tables" section: price books, limits, option rules. Create a table, edit its rows like a sheet, see the history. */
export default function AgentTablesEditor({
  disabledReason,
  dynamic,
  fields,
  slug,
  status = 'ready',
  onChanged,
  onRetry,
}: Props) {
  const { t } = useLingui()
  // Starts open where sections open by default (the Agents tabs), so the data loads without a click.
  const [isOpen, setIsOpen] = useState(useContext(SectionsOpenByDefault))
  const [overview, setOverview] = useState<DataOverview | null>(null)
  const [failed, setFailed] = useState(false)
  const [openTable, setOpenTable] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  // The name a new table starts with: a table the agent names but that has no data yet.
  const [newName, setNewName] = useState('')
  const [created, setCreated] = useState('')
  const [kept, setKept] = useState('')
  const [openFields, setOpenFields] = useState<string[]>([])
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
  // A field table is a table like any other: listed when it has rows.
  const fieldTables = fields?.groups ?? []
  const shared = dynamic?.tables ?? []
  const tableCount = tables.length + fieldTables.length + shared.length
  // A table just created is shown before the list has caught up. Only that one: any other
  // open name that is not in the list was removed.
  const listed =
    openTable &&
    openTable === created &&
    !tables.some((x) => x.name === openTable) &&
    !shared.some((x) => x.name === openTable) &&
    !fieldTables.includes(openTable)
      ? [
          ...tables,
          {
            declared: true,
            has_draft: false,
            name: openTable,
            rows: null,
            template: null,
          },
        ]
      : tables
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
            <SettingCard
              icon='lucide:table-2'
              iconClassName='text-blue-10'
              title={t`Tables`}
              description={
                fields
                  ? t`The fields the agent gives back, and lists it can look things up in.`
                  : t`Lists the agent can look things up in.`
              }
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
              <div className='flex justify-end'>
                <Button
                  data-testid='table-new'
                  disabled={disabled}
                  icon='lucide:plus'
                  label={t`New table`}
                  size='xs'
                  onClick={() => {
                    setNewName('')
                    setCreating(true)
                    setOpenTable(null)
                  }}
                />
              </div>
              {creating ? (
                <div className='rounded-lg border border-primary-8 p-3'>
                  <NewAgentTable
                    initialName={newName}
                    key={newName}
                    slug={slug}
                    dynamic={
                      dynamic && {
                        linked: shared.map((x) => x.tableId),
                        onAdd: async (table) => {
                          await dynamic.link(
                            table,
                            tables.map((x) => x.name),
                          )
                          setCreating(false)
                        },
                      }
                    }
                    fields={
                      fields && {
                        taken: fields.taken,
                        onCreate: (name, rows) => {
                          fields.onCreate(name, rows)
                          setOpenFields((open) => [...open, name])
                          setCreating(false)
                        },
                      }
                    }
                    onCancel={() => setCreating(false)}
                    onCreated={(name) => {
                      setCreating(false)
                      void load()
                      onChanged?.()
                      setCreated(name)
                      setOpenTable(name)
                    }}
                  />
                </div>
              ) : null}
              {fieldTables.map((group) => (
                <TableItem
                  badge={t`Field`}
                  isOpen={openFields.includes(group)}
                  key={group}
                  name={group || t`Fields`}
                  testId={
                    group ? `agent-fields-table-${group}` : 'agent-fields-table'
                  }
                  onToggle={() =>
                    setOpenFields((open) =>
                      open.includes(group)
                        ? open.filter((g) => g !== group)
                        : [...open, group],
                    )
                  }
                >
                  {fields?.sheet(group)}
                </TableItem>
              ))}
              {overview && tableCount === 0 && !creating ? (
                <AgentEmpty icon='lucide:table'>{t`This agent has no tables yet. Add the details it gives back, or a list it looks things up in.`}</AgentEmpty>
              ) : null}
              {kept ? (
                <p className='text-12 text-gray-11' role='status'>
                  {kept}
                </p>
              ) : null}
              {shared.map((tb) => (
                <TableItem
                  badge={t`Dynamic`}
                  isOpen={openTable === tb.name}
                  key={tb.name}
                  name={tb.title ?? tb.name}
                  note={tb.missing ? t`No longer in Settings` : undefined}
                  testId={`agent-dynamic-table-${tb.name}`}
                  onToggle={() =>
                    setOpenTable((open) => (open === tb.name ? null : tb.name))
                  }
                >
                  <SharedTable
                    disabled={disabled}
                    slug={slug}
                    table={tb}
                    onRemove={() => {
                      setOpenTable(null)
                      void dynamic?.unlink(tb.name)
                    }}
                    onSetKey={async (key) => dynamic?.setWriteKey(tb.name, key)}
                  />
                </TableItem>
              ))}
              {listed.map((tb) =>
                'missing' in tb && tb.missing ? (
                  <TableItem
                    badge={t`Lookup`}
                    isOpen={openTable === tb.name}
                    key={tb.name}
                    name={tb.name}
                    note={t`No data yet`}
                    testId={`agent-table-${tb.name}`}
                    onToggle={() =>
                      setOpenTable((open) =>
                        open === tb.name ? null : tb.name,
                      )
                    }
                  >
                    <div className='flex flex-col items-start gap-2 p-3'>
                      <p className='text-12 text-gray-11'>{t`The agent uses this table, but it has no rows yet. Add the data to use the agent.`}</p>
                      <Button
                        data-testid={`table-fill-${tb.name}`}
                        disabled={disabled}
                        icon='lucide:plus'
                        label={t`Add the data`}
                        size='xs'
                        onClick={() => {
                          setNewName(tb.name)
                          setCreating(true)
                          setOpenTable(null)
                        }}
                      />
                    </div>
                  </TableItem>
                ) : (
                  <TableItem
                    badge={tb.template ? t`Policy` : t`Lookup`}
                    isOpen={openTable === tb.name}
                    key={tb.name}
                    name={tb.name}
                    testId={`agent-table-${tb.name}`}
                    note={`${tb.rows ?? ''} ${t`rows`}${
                      tb.has_draft ? ` · ${t`draft waiting`}` : ''
                    }${!tb.declared ? ` · ${t`not used by this agent`}` : ''}`}
                    onToggle={() =>
                      setOpenTable((open) =>
                        open === tb.name ? null : tb.name,
                      )
                    }
                  >
                    <AgentTableEditor
                      disabled={disabled}
                      gated={overview?.save.evaluation_gate}
                      name={tb.name}
                      slug={slug}
                      otherTables={tables
                        .filter((x) => x.name !== tb.name)
                        .map((x) => x.name)}
                      onChanged={() => {
                        void load()
                        onChanged?.()
                      }}
                      onClose={() => setOpenTable(null)}
                    />
                    {dynamic ? (
                      <TurnIntoDynamic
                        disabled={disabled}
                        name={tb.name}
                        slug={slug}
                        link={(table, reuse) =>
                          dynamic.link(
                            table,
                            tables
                              .map((x) => x.name)
                              .filter((x) => !(reuse && x === tb.name)),
                          )
                        }
                        onDone={(note) => {
                          setKept(note)
                          setOpenTable(null)
                          void load()
                          onChanged?.()
                        }}
                      />
                    ) : null}
                  </TableItem>
                ),
              )}
            </SettingCard>
          </>
        )}
      </div>
    </SettingsSection>
  )
}

/** A table of Settings the agent reads: its rows, and unlinking it. */
function SharedTable({
  disabled,
  slug,
  table,
  onRemove,
  onSetKey,
}: {
  disabled: boolean
  slug: string
  table: AgentDataTable
  onRemove: () => void
  onSetKey: (key: null | string) => Promise<void>
}) {
  const { t } = useLingui()
  const name = table.name
  return (
    <div className='space-y-2'>
      {table.missing ? null : (
        <>
          <DynamicTableRows tableId={table.tableId} />
          <AgentWriteAccess
            disabled={disabled}
            slug={slug}
            table={table}
            onSetKey={onSetKey}
          />
        </>
      )}
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <p className='text-11 text-gray-9'>
          {t`The agent calls this table ${name}.`}
        </p>
        <Button
          color='red'
          disabled={disabled}
          label={t`Remove from agent`}
          size='xs'
          variant='ghost'
          onClick={onRemove}
        />
      </div>
    </div>
  )
}

/** One table of the list: its name and kind; opens in place. */
function TableItem({
  badge,
  children,
  isOpen,
  name,
  note,
  testId,
  onToggle,
}: {
  badge: string
  children: ReactNode
  isOpen: boolean
  name: string
  note?: string
  testId: string
  onToggle: () => void
}) {
  return (
    <div
      className={cn(
        'rounded-lg border',
        isOpen ? 'border-primary-8' : 'border-gray-3',
      )}
    >
      <button
        aria-expanded={isOpen}
        className='flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left hover:bg-surface-hover'
        data-testid={testId}
        type='button'
        onClick={onToggle}
      >
        <Icon
          className='size-4 shrink-0 text-gray-9'
          name={isOpen ? 'lucide:chevron-down' : 'lucide:chevron-right'}
        />
        <span className='min-w-0 truncate text-13 font-medium text-gray-13'>
          {name}
        </span>
        <span className='shrink-0 rounded-full bg-primary-3 px-2 py-0.5 text-11 text-primary-11'>
          {badge}
        </span>
        <span className='ml-auto shrink-0 text-12 text-gray-10'>{note}</span>
      </button>
      {isOpen ? (
        <div className='animate-in fade-in border-t border-gray-3 p-3'>
          {children}
        </div>
      ) : null}
    </div>
  )
}
