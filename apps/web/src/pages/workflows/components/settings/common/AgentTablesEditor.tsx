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
  AgentDataIssues,
  type ColumnType,
  type DataColumn,
  type DataOverview,
} from '@/api/v6/agentData'
import Button from '@/components/base/button/Button'
import { parsePasted } from '../../../utils/agentDataModel'
import { type LoadStatus, StatusNote } from './AgentReadOnlySections'
import { AgentEmpty } from './AgentStates'
import AgentTableEditor from './AgentTableEditor'
import SettingCard from './SettingCard'
import SettingsSection, { SectionsOpenByDefault } from './SettingsSection'

type NewKind = 'empty' | 'sheet' | 'template'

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
              <NewTable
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

function NewTable({
  slug,
  templates,
  onCancel,
  onCreated,
}: {
  slug: string
  templates: DataOverview['templates']
  onCancel: () => void
  onCreated: (name: string) => void
}) {
  const { t } = useLingui()
  const [name, setName] = useState('')
  const [kind, setKind] = useState<NewKind>('empty')
  const [cols, setCols] = useState<DataColumn[]>([
    { name: 'Code', type: 'text' },
    { name: 'Price', type: 'money' },
  ])
  const [key, setKey] = useState('Code')
  const [text, setText] = useState('')
  const [template, setTemplate] = useState(templates[0]?.id ?? '')
  const [problems, setProblems] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const header = text.trim() ? (parsePasted(text)[0] ?? []) : []
  const typeNames: Record<ColumnType, string> = {
    money: t`Money`,
    number: t`Number`,
    text: t`Text`,
    yes_no: t`Yes / No`,
  }

  const create = async () => {
    setBusy(true)
    setProblems([])
    try {
      const base = { name: name.trim() }
      if (kind === 'template')
        await agentDataApi.createTable(slug, { ...base, template })
      else if (kind === 'sheet')
        await agentDataApi.createTable(slug, {
          ...base,
          key_columns: [key || header[0]],
          text,
        })
      else
        await agentDataApi.createTable(slug, {
          ...base,
          columns: cols,
          key_columns: [key],
        })
      onCreated(name.trim())
    } catch (e) {
      setProblems(
        e instanceof AgentDataIssues
          ? e.issues.map((i) => i.message)
          : [t`The table could not be created.`],
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className='space-y-2.5' data-testid='agent-table-new-form'>
      <label className='block space-y-0.5'>
        <span className='text-12 font-medium text-gray-12'>{t`Table name`}</span>
        <input
          className='w-full rounded-md border border-gray-4 px-2 py-1 text-12'
          data-testid='new-table-name'
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <span className='block text-11 text-gray-9'>{t`Letters, digits, - _ and . only. The agent uses this name.`}</span>
      </label>
      <div className='flex flex-wrap gap-3 text-12 text-gray-11'>
        {(
          [
            ['empty', t`Empty table`],
            ['sheet', t`From a sheet`],
            ['template', t`Option rules`],
          ] as Array<[NewKind, string]>
        ).map(([k, label]) => (
          <label className='flex items-center gap-1' key={k}>
            <input
              checked={kind === k}
              name='new-table-kind'
              type='radio'
              onChange={() => setKind(k)}
            />
            {label}
          </label>
        ))}
      </div>
      {kind === 'empty' ? (
        <div className='space-y-1.5'>
          {cols.map((c, i) => (
            <div className='flex items-center gap-1.5' key={i}>
              <input
                aria-label={t`Column ${i + 1} name`}
                className='min-w-0 flex-1 rounded-md border border-gray-4 px-2 py-1 text-12'
                value={c.name}
                onChange={(e) => {
                  const v = e.target.value
                  if (key === c.name) setKey(v)
                  setCols(cols.map((x, j) => (j === i ? { ...x, name: v } : x)))
                }}
              />
              <select
                aria-label={t`Column ${i + 1} type`}
                className='rounded-md border border-gray-4 px-1 py-1 text-12'
                value={c.type}
                onChange={(e) =>
                  setCols(
                    cols.map((x, j) =>
                      j === i
                        ? { ...x, type: e.target.value as ColumnType }
                        : x,
                    ),
                  )
                }
              >
                {(Object.keys(typeNames) as ColumnType[]).map((k) => (
                  <option key={k} value={k}>
                    {typeNames[k]}
                  </option>
                ))}
              </select>
              <label className='flex items-center gap-1 text-11 text-gray-10'>
                <input
                  checked={key === c.name}
                  name='new-key'
                  type='radio'
                  onChange={() => setKey(c.name)}
                />
                {t`Key`}
              </label>
              <Button
                color='red'
                disabled={cols.length <= 1}
                label={t`Remove`}
                size='xs'
                variant='ghost'
                onClick={() => setCols(cols.filter((_, j) => j !== i))}
              />
            </div>
          ))}
          <Button
            color='gray'
            icon='lucide:plus'
            label={t`Add column`}
            size='xs'
            variant='outline'
            onClick={() =>
              setCols([
                ...cols,
                { name: `Column ${cols.length + 1}`, type: 'text' },
              ])
            }
          />
        </div>
      ) : null}
      {kind === 'sheet' ? (
        <div className='space-y-1.5'>
          <p className='text-11 text-gray-9'>{t`Copy the cells from your spreadsheet, including the line with the column names, and paste them here.`}</p>
          <textarea
            aria-label={t`Pasted cells`}
            className='h-32 w-full rounded-md border border-gray-4 p-2 font-mono text-12'
            data-testid='new-table-text'
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          {header.length ? (
            <label className='text-12 text-gray-11'>
              {t`Key column`}{' '}
              <select
                className='rounded-md border border-gray-4 px-1 py-1 text-12'
                value={key || header[0]}
                onChange={(e) => setKey(e.target.value)}
              >
                {header.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>
      ) : null}
      {kind === 'template' ? (
        <div className='space-y-1 text-12 text-gray-11'>
          <select
            aria-label={t`Template`}
            className='rounded-md border border-gray-4 px-1 py-1 text-12'
            value={template}
            onChange={(e) => setTemplate(e.target.value)}
          >
            {templates.map((x) => (
              <option key={x.id} value={x.id}>
                {x.title}
              </option>
            ))}
          </select>
          <p className='text-11 text-gray-9'>
            {templates.find((x) => x.id === template)?.description}
          </p>
        </div>
      ) : null}
      {problems.length ? (
        <ul
          className='list-disc space-y-0.5 pl-4 text-12 text-red-10'
          data-testid='new-table-problems'
          role='alert'
        >
          {problems.slice(0, 8).map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}
      <div className='flex gap-2'>
        <Button
          data-testid='new-table-create'
          disabled={busy || !name.trim()}
          label={t`Create table`}
          size='xs'
          onClick={() => void create()}
        />
        <Button
          color='gray'
          label={t`Cancel`}
          size='xs'
          variant='ghost'
          onClick={onCancel}
        />
      </div>
    </div>
  )
}
