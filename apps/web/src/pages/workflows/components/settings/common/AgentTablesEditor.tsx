import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react'
import type { AgentDataTable } from '@/api/v6/agentDataTables'
import { agentDataApi, type DataOverview } from '@/api/v6/agentData'
import { listDataTables } from '@/api/v6/dataTables'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import { DATA_TABLES_KEY } from '@/pages/settings/components/tables/tableHelpers'
import cn from '@/utils/cn'
import { agentOwnTablesQuery } from '../../../utils/agentMasters'
import { type LoadStatus, StatusNote } from './AgentReadOnlySections'
import { AgentEmpty } from './AgentStates'
import AgentTableEditor from './AgentTableEditor'
import AgentWriteAccess from './AgentWriteAccess'
import DynamicTableRows from './DynamicTableRows'
import { GRID_CELL } from './GridInsert'
import NewAgentTable from './NewAgentTable'
import { type NewField } from './NewFieldGrid'
import SettingCard from './SettingCard'
import SettingsSection, { SectionsOpenByDefault } from './SettingsSection'
import TurnIntoDynamic from './TurnIntoDynamic'
import useDataTableSummary from './useDataTableSummary'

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
  /** How many fields each table holds, by group (`''` is the top-level one). */
  counts?: Record<string, number>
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
  masterCount?: number
  /** Load state of the agent itself: an error is shown, never an empty list. */
  status?: LoadStatus
  /**
   * The masters a workflow step chooses a source for (``AgentMastersTable``), shown first; ``masterCount`` of them. Gets the
   * agent's own tables as more rows of the same grid, so the step shows one list.
   */
  masters?: (rows: ReactNode) => ReactNode
  /** A table was added, saved or removed: that saves the agent too. */
  onChanged?: () => void
  onRetry?: () => void
}

/** "Tables" section: price books, limits, option rules. Create a table, edit its rows like a sheet, see the history. */
export default function AgentTablesEditor({
  disabledReason,
  dynamic,
  fields,
  masterCount = 0,
  masters,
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
  const [cardOpen, setCardOpen] = useState(true)
  // The name a new table starts with: a table the agent names but that has no data yet.
  const [newName, setNewName] = useState('')
  const [created, setCreated] = useState('')
  const [kept, setKept] = useState('')
  const [openFields, setOpenFields] = useState<string[]>([])
  // Lookups whose rows could not be loaded: they cannot be turned into a Dynamic table.
  const [broken, setBroken] = useState<string[]>([])
  const disabled = Boolean(disabledReason)

  // Only the newest load may set the state (an identical request cancels the one before it).
  const newest = useRef(0)
  const queryClient = useQueryClient()
  const load = useCallback(async () => {
    const mine = ++newest.current
    try {
      const next = await agentDataApi.overview(slug)
      if (mine !== newest.current) return
      setOverview(next)
      setFailed(false)
      // A master's "Read from" lists these tables too.
      void queryClient.invalidateQueries({
        queryKey: agentOwnTablesQuery(slug).queryKey,
      })
    } catch {
      if (mine === newest.current) setFailed(true)
    }
  }, [queryClient, slug])
  useEffect(() => {
    if (isOpen && !overview && status === 'ready') void load()
  }, [isOpen, overview, load, status])

  const tables = overview?.tables ?? []
  // A field table is a table like any other: listed when it has rows.
  const fieldTables = fields?.groups ?? []
  const shared = dynamic?.tables ?? []
  // What each linked table holds, from the same list the picker uses.
  const summary = useDataTableSummary()
  const catalog = useQuery({
    enabled: shared.length > 0,
    queryFn: listDataTables,
    queryKey: DATA_TABLES_KEY,
  }).data
  const tableCount =
    tables.length + fieldTables.length + shared.length + masterCount
  const fieldCount = (n?: number) =>
    n === undefined ? undefined : n === 1 ? t`1 field` : t`${n} fields`
  // On a list row the count is always the last thing on the right; what else matters sits by the name.
  /** Beside a Lookup's name: its revision, and what needs attention. */
  const lookupMeta = (tb: {
    declared: boolean
    has_draft: boolean
    revisions?: number
  }) => {
    const revision = tb.revisions
    return [
      revision ? t`Revision ${revision}` : '',
      tb.has_draft ? t`draft waiting` : '',
      !tb.declared ? t`not used by this agent` : '',
    ]
      .filter(Boolean)
      .join(' · ')
  }
  const lookupCount = (rows: null | number) => `${rows ?? ''} ${t`rows`}`
  const sharedInfo = (id: string) => catalog?.find((x) => x.id === id)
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
  // With masters, the agent's own tables are more rows of the masters' grid: one list.
  const grid = masterCount > 0 && Boolean(masters)
  const ownTables = (
    <>
      {fieldTables.map((group) => (
        <TableItem
          asRow={grid}
          badge={t`Field`}
          isOpen={openFields.includes(group)}
          key={group}
          name={group || t`Fields`}
          note={fieldCount(fields?.counts?.[group])}
          testId={group ? `agent-fields-table-${group}` : 'agent-fields-table'}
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
      {shared.map((tb) => (
        <TableItem
          asRow={grid}
          badge={t`Dynamic`}
          isNew={created === tb.name}
          isOpen={openTable === tb.name}
          key={tb.name}
          name={tb.title ?? tb.name}
          testId={`agent-dynamic-table-${tb.name}`}
          meta={
            tb.missing
              ? undefined
              : (() => {
                  const info = sharedInfo(tb.tableId)
                  return info ? summary(info, { part: 'detail' }) : undefined
                })()
          }
          note={
            tb.missing
              ? t`No longer in Settings`
              : (() => {
                  const info = sharedInfo(tb.tableId)
                  return info ? summary(info, { part: 'count' }) : undefined
                })()
          }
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
            asRow={grid}
            badge={t`Lookup`}
            isNew={created === tb.name}
            isOpen={openTable === tb.name}
            key={tb.name}
            name={tb.name}
            note={t`No data yet`}
            testId={`agent-table-${tb.name}`}
            onToggle={() =>
              setOpenTable((open) => (open === tb.name ? null : tb.name))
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
            asRow={grid}
            badge={tb.template ? t`Policy` : t`Lookup`}
            isNew={created === tb.name}
            isOpen={openTable === tb.name}
            key={tb.name}
            meta={lookupMeta(tb)}
            name={tb.name}
            note={lookupCount(tb.rows)}
            testId={`agent-table-${tb.name}`}
            onToggle={() =>
              setOpenTable((open) => (open === tb.name ? null : tb.name))
            }
          >
            {(actions) => (
              <>
                <AgentTableEditor
                  actionsSlot={actions}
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
                  onLoadFailed={(failed) =>
                    setBroken((now) =>
                      failed
                        ? now.includes(tb.name)
                          ? now
                          : [...now, tb.name]
                        : now.includes(tb.name)
                          ? now.filter((x) => x !== tb.name)
                          : now,
                    )
                  }
                />
                {dynamic && !broken.includes(tb.name) ? (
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
              </>
            )}
          </TableItem>
        ),
      )}
    </>
  )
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
              open={cardOpen}
              title={t`Tables`}
              description={
                // The button shares the description's line: no row of its own, and the header stays a plain title.
                <span className='flex items-center justify-between gap-3'>
                  <span className='min-w-0'>
                    {fields
                      ? t`The fields the agent gives back, and lists it can look things up in.`
                      : t`Lists the agent can look things up in.`}
                  </span>
                  <Button
                    className='shrink-0'
                    data-testid='table-new'
                    disabled={disabled}
                    icon='lucide:plus'
                    label={t`New table`}
                    size='xs'
                    onClick={() => {
                      setNewName('')
                      setCreating(true)
                      setOpenTable(null)
                      // The form is inside the card: open it if it was folded.
                      setCardOpen(true)
                    }}
                  />
                </span>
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
              onOpenChange={setCardOpen}
            >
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
                      // In the one list a new table is a closed row marked New; alone it opens to fill.
                      if (!grid) setOpenTable(name)
                    }}
                  />
                </div>
              ) : null}
              {overview && tableCount === 0 && !creating ? (
                <AgentEmpty icon='lucide:table'>{t`This agent has no tables yet. Add the details it gives back, or a list it looks things up in.`}</AgentEmpty>
              ) : null}
              {kept ? (
                <p className='text-12 text-gray-11' role='status'>
                  {kept}
                </p>
              ) : null}
              {grid ? masters?.(ownTables) : ownTables}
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
  asRow = false,
  badge,
  children,
  isNew = false,
  isOpen,
  meta,
  name,
  note,
  testId,
  onToggle,
}: {
  /** A row of the masters' grid (three cells) instead of a box of its own. */
  asRow?: boolean
  badge: string
  /** A function gets the spot in the header (beside the count) where the open table puts its own actions. */
  children: ((actions: HTMLElement | null) => ReactNode) | ReactNode
  /** Just created: marked New until the list is reloaded another way. */
  isNew?: boolean
  isOpen: boolean
  /** Next to the name: what else matters (revision, source, a draft). */
  meta?: string
  name: string
  /** The count, always the last thing at the right. */
  note?: string
  testId: string
  onToggle: () => void
}) {
  const { t } = useLingui()
  const [actions, setActions] = useState<HTMLElement | null>(null)
  const content = typeof children === 'function' ? children(actions) : children
  if (asRow)
    return (
      <>
        <tr
          className={cn(
            'transition-colors hover:bg-gray-1',
            isOpen && 'bg-primary-2',
          )}
        >
          <td className={`${GRID_CELL} px-3 py-2 align-middle`}>
            <button
              aria-expanded={isOpen}
              className='flex w-full min-w-0 items-center gap-2 text-left active:scale-[0.99]'
              data-testid={testId}
              type='button'
              onClick={onToggle}
            >
              <Icon
                className='size-4 shrink-0 text-gray-9'
                name={isOpen ? 'lucide:chevron-down' : 'lucide:chevron-right'}
              />
              <span className='min-w-0 truncate font-medium text-gray-12'>
                {name}
              </span>
              <span className='shrink-0 rounded-full bg-primary-3 px-2 py-0.5 text-11 text-primary-11'>
                {badge}
              </span>
            </button>
          </td>
          <td
            className={`${GRID_CELL} px-3 py-2 align-middle text-12 text-gray-10`}
          >
            <span className='line-clamp-2'>{meta}</span>
          </td>
          <td
            className={`${GRID_CELL} px-3 py-2 align-middle text-12 text-gray-10`}
          >
            <span className='flex items-center justify-between gap-2'>
              <span className='flex min-w-0 items-center gap-2'>
                <span className='truncate'>{note}</span>
                {isNew ? (
                  <span
                    className='shrink-0 rounded-full bg-green-3 px-2 py-0.5 text-11 text-green-11'
                    data-testid={`${testId}-new`}
                  >{t`New`}</span>
                ) : null}
              </span>
              {isOpen && typeof children === 'function' ? (
                <span className='flex shrink-0 items-center' ref={setActions} />
              ) : null}
            </span>
          </td>
        </tr>
        {isOpen ? (
          <tr>
            <td className={`${GRID_CELL} animate-in fade-in p-3`} colSpan={3}>
              {content}
            </td>
          </tr>
        ) : null}
      </>
    )
  return (
    <div
      className={cn(
        'rounded-lg border',
        isOpen ? 'border-primary-8' : 'border-gray-3',
      )}
    >
      <div className='flex items-center gap-2 rounded-lg pr-3 hover:bg-surface-hover'>
        <button
          aria-expanded={isOpen}
          className='flex min-w-0 flex-1 items-center gap-2 rounded-lg py-2.5 pl-3 text-left'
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
          {meta ? (
            <span className='min-w-0 truncate text-11 text-gray-9'>{meta}</span>
          ) : null}
        </button>
        {isOpen && typeof children === 'function' ? (
          <span className='mr-1 flex shrink-0 items-center' ref={setActions} />
        ) : null}
        <span
          className='shrink-0 cursor-pointer py-2.5 text-12 text-gray-10'
          onClick={onToggle}
        >
          {note}
        </span>
      </div>
      {isOpen ? (
        <div className='animate-in fade-in border-t border-gray-3 p-3'>
          {content}
        </div>
      ) : null}
    </div>
  )
}
