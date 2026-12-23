import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { Textarea } from '@mantine/core'
import { useQueryClient } from '@tanstack/react-query'
import {
  type CSSProperties,
  type Dispatch,
  type SetStateAction,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  createDataTable,
  type DataTableSource,
  type DataTableSourcePreview,
  type DataTableSourceType,
  draftTableWithAi,
  importUploadedFile,
  MAX_TABLE_FILE_BYTES,
  previewUploadedFile,
} from '@/api/v6/dataTables'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import HelpHint from '@/components/base/HelpHint'
import Icon from '@/components/base/icon/Icon'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import Modal from '@/components/base/Modal'
import showToast from '@/components/base/toast/showToast'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import AiDisclaimer from '@/components/common/AiDisclaimer'
import { AI_TABLE_BUILDER_GUIDE } from '@/constants/pageGuides'
import useLeaveGuardStore, { useLeaveGuard } from '@/stores/useLeaveGuardStore'
import cn from '@/utils/cn'
import useSettingsTopbar from '../../hooks/useSettingsTopbar'
import {
  applyAiDraft,
  type ChatMessage,
  type ChatSession,
  type ChatTable,
  columnChanges,
  columnFromField,
  columnTypeIcon,
  columnTypeLabel,
  connectSource,
  isSameTable,
  newId,
  pastedCellsFile,
  requestedSource,
  rowsToFile,
  thinkingSteps,
} from './tableChat'
import TableChatConnect from './TableChatConnect'
import TableChatGrid from './TableChatGrid'
import TableChatResizer, { readChatWidth } from './TableChatResizer'
import { TableChatThinking, TableChatThought } from './TableChatThinking'
import {
  DATA_TABLES_KEY,
  emptySource,
  PROVIDER_ICONS,
  SOURCE_META,
} from './tableHelpers'
import { isNameTaken, useActiveTables } from './tableNames'
import { AccessStep } from './TableWizard'

const MAX_MESSAGE = 4000
// The sharing popup (Modal) is drawn at 30000.
const ABOVE_MODAL = 30010

const SAMPLES = [
  {
    label: msg`Vendor list`,
    prompt: msg`Vendor list with vendor name, vendor code, contact email, payment terms and credit limit`,
  },
  {
    label: msg`PO master`,
    prompt: msg`PO master with PO number, vendor, order date, total amount and status`,
  },
  {
    label: msg`Asset register`,
    prompt: msg`Asset register with asset name, serial number, assigned to, purchase date and warranty end date`,
  },
  {
    label: msg`Employee directory`,
    prompt: msg`Employee directory with employee name, employee ID, department, manager, work email and joining date`,
  },
]

const SUGGESTIONS = [
  msg`Add 5 sample rows`,
  msg`Add a status column`,
  msg`Suggest more columns`,
]

/** Only what the table doesn't have yet. */
const suggestionsFor = (table: ChatTable) =>
  SUGGESTIONS.filter((_, index) => {
    if (index === 0) return !table.file && !table.source && !table.rows.length
    if (index === 1)
      return !table.columns.some(({ label }) => /\bstatus\b/i.test(label))
    return true
  })

/** Enter sends; Shift + Enter starts a new line. */
const onEnter = (send: () => void) => (event: React.KeyboardEvent) => {
  if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing)
    return
  event.preventDefault()
  send()
}

/**
 * New Table by chat: the person says what they want to keep track of, and the table takes shape beside the
 * conversation. The AI only suggests columns; the table is created by the Create table button.
 */
export default function TableChatBuilder({
  session,
  onBackToSettings,
  onCancel,
  onManual,
  onSaved,
  onSessionChange,
}: {
  onSessionChange: Dispatch<SetStateAction<ChatSession>>
  session: ChatSession
  onBackToSettings: () => void
  onCancel: () => void
  onManual: () => void
  onSaved: () => void
}) {
  const { i18n, t } = useLingui()
  const queryClient = useQueryClient()
  const { messages, table } = session
  const [input, setInput] = useState('')
  const [isBusy, setIsBusy] = useState(false)
  const [steps, setSteps] = useState<MessageDescriptor[]>([])
  const [chatWidth, setChatWidth] = useState(readChatWidth)
  const [isCreating, setIsCreating] = useState(false)
  const [isSharing, setIsSharing] = useState(false)
  const [showErrors, setShowErrors] = useState(false)
  const [isDropping, setIsDropping] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const logRef = useRef<HTMLDivElement>(null)
  // Open while a connection is being chosen: which source, and what was asked.
  const [connecting, setConnecting] = useState<null | {
    text: string
    type: DataTableSourceType | null
  }>(null)
  const isStarted =
    messages.length > 0 || table.columns.length > 0 || Boolean(connecting)
  const isLocked = isBusy || isCreating
  const activeTables = useActiveTables()

  useEffect(() => {
    logRef.current?.scrollTo({
      behavior: 'smooth',
      top: logRef.current.scrollHeight,
    })
  }, [messages.length, isBusy])

  const updateTable = (patch: Partial<ChatTable>) =>
    onSessionChange((current) => ({
      ...current,
      table: { ...current.table, ...patch },
    }))

  const addMessage = (message: Omit<ChatMessage, 'id'>) =>
    onSessionChange((current) => ({
      ...current,
      messages: [...current.messages, { ...message, id: newId() }],
    }))

  /** The assistant's answer together with what it changed, so it can be undone. */
  const answer = (
    text: string,
    change: (table: ChatTable) => ChatTable,
    thought?: ChatMessage['thought'],
  ) => {
    const id = newId()
    onSessionChange((current) => {
      const after = change(current.table)
      const changed = !isSameTable(current.table, after)
      return {
        messages: [
          ...current.messages,
          {
            changes: columnChanges(current.table, after),
            id,
            role: 'assistant',
            text,
            thought,
          },
        ],
        table: changed ? after : current.table,
        undo: changed
          ? [...current.undo, { after, before: current.table, messageId: id }]
          : current.undo,
      }
    })
  }

  const fail = (error: unknown, retryText?: string) =>
    addMessage({
      retryText,
      role: 'assistant',
      text:
        error instanceof Error
          ? error.message
          : t`Something went wrong. Please try again.`,
    })

  const sourceName = (type: DataTableSourceType) =>
    i18n._(SOURCE_META[type].label)

  /** `isRetry`: the question is already in the chat. `skipConnect`: the person doesn't want to connect a source. */
  const send = async (value: string, isRetry = false, skipConnect = false) => {
    const text = value.trim()
    if (!text || isLocked) return
    const pasted = pastedCellsFile(text, 'pasted.csv')
    if (pasted) {
      setInput('')
      await readFile(pasted, t`Pasted cells`, false)
      return
    }
    if (text.length > MAX_MESSAGE) {
      showToast({
        message: t`That message is too long. Shorten it, or use an Excel or CSV file.`,
        variant: 'error',
      })
      return
    }
    setInput('')
    const sourceType = skipConnect ? null : requestedSource(text, table)
    if (sourceType) {
      const name = sourceName(sourceType)
      if (!isRetry) addMessage({ role: 'user', text })
      addMessage({
        connect: { text, type: sourceType },
        role: 'assistant',
        text: t`I can fill this table straight from ${name}. Choose your connection and the records to use, then click “Use this data”.`,
      })
      setConnecting({ text, type: sourceType })
      return
    }
    setConnecting(null)
    const history = messages
      .filter(
        (message) => !message.retryText && !message.connect && message.text,
      )
      .slice(-10)
      .map(({ role, text: said }) => ({ role, text: said }))
    if (isRetry) {
      // The failed answer goes; the question above it stays.
      onSessionChange((current) => ({
        ...current,
        messages: current.messages.filter(
          (message) => !message.retryText && !message.connect,
        ),
      }))
      history.pop()
    } else {
      addMessage({ role: 'user', text })
    }
    setSteps(
      thinkingSteps(
        text,
        table.columns.length,
        table.name.trim() || t`your table`,
      ),
    )
    setIsBusy(true)
    const started = Date.now()
    try {
      const draft = await draftTableWithAi({
        columns: table.columns.map(({ columns, id, label, type }) => ({
          columns: (columns || []).map((inner) => ({
            label: inner.label,
            type: inner.type,
          })),
          id,
          label,
          type,
        })),
        description: table.description,
        history,
        locale: i18n.locale,
        message: text,
        name: table.name,
      })
      answer(
        draft.reply || t`Done.`,
        (current) => applyAiDraft(current, draft),
        draft.thinking?.length
          ? {
              seconds: Math.max(1, Math.round((Date.now() - started) / 1000)),
              steps: draft.thinking,
            }
          : undefined,
      )
    } catch (error) {
      fail(error, text)
    } finally {
      setIsBusy(false)
    }
  }

  /** Sets the columns up from an Excel / CSV file; its rows are added when the table is created. */
  const readFile = async (file: File, shownName: string, useName = true) => {
    if (isLocked) return
    if (!/\.(xlsx|csv)$/i.test(file.name) || file.size > MAX_TABLE_FILE_BYTES) {
      showToast({
        message: t`Choose an Excel (.xlsx) or CSV file up to 500 MB.`,
        variant: 'error',
      })
      return
    }
    addMessage({ role: 'user', text: shownName })
    setSteps([
      msg`Reading ${shownName}`,
      msg`Finding the columns`,
      msg`Detecting the type of each column`,
    ])
    setIsBusy(true)
    try {
      const preview = await previewUploadedFile(file)
      if (!preview.fields.length) throw new Error(t`The file has no columns.`)
      const { rowCount } = preview
      const columnCount = preview.fields.length
      const baseName = file.name.replace(/\.\w+$/, '').replace(/[_-]+/g, ' ')
      answer(
        t`I read ${rowCount} rows and set up ${columnCount} columns. Check the types, then give the table a name.`,
        (current) => ({
          ...current,
          columns: preview.fields.map((field) =>
            columnFromField(field, field.name.trim()),
          ),
          file: { ...preview, file },
          name: current.name || (useName ? baseName : ''),
          rows: [],
          source: null,
        }),
      )
    } catch (error) {
      fail(error)
    } finally {
      setIsBusy(false)
    }
  }

  const applySource = (
    settings: DataTableSource,
    preview: DataTableSourcePreview,
  ) => {
    const name = sourceName(settings.type)
    const fileName = settings.filePath?.startsWith('http')
      ? ''
      : settings.filePath
          ?.split('/')
          .pop()
          ?.replace(/\.\w+$/, '')
    const entity = settings.entity?.replace(/([a-z])([A-Z])/g, '$1 $2')
    const after = connectSource(
      table,
      settings,
      preview,
      fileName || [name, entity].filter(Boolean).join(' '),
    )
    const { rowCount } = preview
    const fieldCount = preview.fields.length
    const usedCount = after.columns.filter(
      (column) => column.sourceField,
    ).length
    setConnecting(null)
    answer(
      t`Connected to ${name}: ${rowCount} records. I used ${usedCount} of its ${fieldCount} fields; click “Choose fields” above the table for more. The rows arrive when you create the table.`,
      () => after,
    )
  }

  const disconnect = () =>
    updateTable({
      columns: table.columns.map((column) => ({
        ...column,
        sourceField: null,
      })),
      source: null,
    })

  const lastUndo = session.undo[session.undo.length - 1]
  // Offered only until the table is edited by hand, so an undo never loses those edits.
  const canUndo = Boolean(lastUndo) && lastUndo?.after === table && !isLocked
  const undo = () =>
    onSessionChange((current) => {
      const last = current.undo[current.undo.length - 1]
      if (!last) return current
      return {
        messages: [
          ...current.messages,
          { id: newId(), role: 'assistant', text: t`I undid the last change.` },
        ],
        table: last.before,
        undo: current.undo.slice(0, -1),
      }
    })

  const isNameUsed = !isLocked && isNameTaken(activeTables, table.name)
  const problem = !table.name.trim()
    ? t`Enter a table name.`
    : isNameUsed
      ? t`A table with this name already exists. Enter a different name.`
      : !table.columns.length
        ? t`Add at least one column.`
        : table.columns.some((column) => !column.label.trim())
          ? t`Every column needs a name.`
          : table.source && !table.columns.some((column) => column.sourceField)
            ? t`Choose at least one field of the connection.`
            : null

  const create = async (): Promise<boolean> => {
    if (isLocked) return false
    if (problem) {
      setShowErrors(true)
      showToast({ message: problem, variant: 'error' })
      return false
    }
    setIsCreating(true)
    try {
      const saved = await createDataTable({
        access: table.access,
        columns: table.columns.map(({ id: _id, ...column }) => ({
          ...column,
          label: column.label.trim(),
        })),
        description: table.description.trim(),
        name: table.name.trim(),
        source: table.source?.settings ?? emptySource(),
      })
      const typed =
        table.keepRows && !table.file && !table.source
          ? rowsToFile(table, 'rows.csv')
          : null
      const file = table.file?.file || typed?.file
      let rowsError = ''
      let imported: null | number = null
      let isLoading = false
      if (file) {
        // The API returns the columns in the order they were sent.
        const mapping = table.columns.flatMap((column, index) => {
          const sourceField = typed
            ? typed.headers.get(column.id)
            : column.sourceField
          const columnKey = saved.columns[index]?.key
          return sourceField && columnKey ? [{ columnKey, sourceField }] : []
        })
        try {
          const result = await importUploadedFile(saved.id, {
            file,
            mapping,
            mode: 'REPLACE',
          })
          imported = result.imported
          isLoading = Boolean(result.running)
        } catch (error) {
          rowsError = error instanceof Error ? error.message : ''
        }
      }
      await queryClient.invalidateQueries({ queryKey: DATA_TABLES_KEY })
      if (saved.lastSyncError) {
        const reason = saved.lastSyncError
        showToast({
          message: t`The table was created, but its rows could not be read. ${reason}`,
          variant: 'error',
        })
      } else if (file && imported === null) {
        showToast({
          message: t`The table was created, but its rows could not be added. ${rowsError}`,
          variant: 'error',
        })
      } else {
        showToast({
          message: isLoading
            ? t`Table created. Its rows are still loading.`
            : imported !== null
              ? t`Table created with ${imported} rows`
              : t`Table created`,
          variant: 'success',
        })
      }
      return true
    } catch (error) {
      showToast({
        message:
          error instanceof Error ? error.message : t`Could not save the table`,
        variant: 'error',
      })
      return false
    } finally {
      setIsCreating(false)
    }
  }

  // Leaving with a table half made asks to save (create it) or leave.
  useLeaveGuard(true, {
    isNew: () => true,
    save: async () => {
      const saved = await create()
      // Something is missing: close the question and stay here to fix it.
      if (!saved) useLeaveGuardStore.getState().cancel()
      return saved
    },
    getChangeCount: () => (isStarted ? 1 : 0),
    getItemName: () => table.name.trim() || t`New Table`,
  })

  const latest = useRef({ onBackToSettings, onCancel })
  latest.current = { onBackToSettings, onCancel }
  const title = table.name.trim() || t`New Table`
  const breadcrumb = useMemo(
    () => ({
      items: [
        { key: 'settings', label: t`Settings` },
        { key: 'module', label: t`Tables` },
        { label: title },
      ],
      onNavigate: (key: string) =>
        useLeaveGuardStore
          .getState()
          .requestLeave(() =>
            key === 'settings'
              ? latest.current.onBackToSettings()
              : latest.current.onCancel(),
          ),
    }),
    [t, title],
  )
  useSettingsTopbar(breadcrumb)

  const manualButton = (
    <Button
      className='group px-1 hover:bg-transparent'
      disabled={isLocked}
      icon='lucide:pencil'
      iconClass='ml-0'
      label={t`Build Manually`}
      labelClass='underline-offset-4 group-hover:underline group-focus-visible:underline'
      size='lg'
      variant='ghost'
      onClick={onManual}
    />
  )
  const sendButton = (
    <IconButton
      ariaLabel={t`Send`}
      className='self-end rounded-lg'
      disabled={!input.trim() || isLocked}
      icon='lucide:arrow-up'
      loading={isBusy}
      size='lg'
      onClick={() => void send(input)}
    />
  )
  const fileInput = (
    <input
      accept='.xlsx,.csv'
      ref={fileRef}
      type='file'
      hidden
      onChange={(event) => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (file) void readFile(file, file.name)
      }}
    />
  )

  if (!isStarted) {
    return (
      <div className='flex min-h-0 w-full flex-1 flex-col overflow-y-auto bg-gray-1'>
        {fileInput}
        <section
          className='animate-in fade-in slide-in-from-bottom-2 m-auto flex w-full max-w-2xl flex-col gap-3 px-6 py-10 duration-300'
          onDragLeave={() => setIsDropping(false)}
          onDragOver={(event) => {
            event.preventDefault()
            setIsDropping(true)
          }}
          onDrop={(event) => {
            event.preventDefault()
            setIsDropping(false)
            const file = event.dataTransfer.files[0]
            if (file) void readFile(file, file.name)
          }}
        >
          <div className='mb-3 flex flex-col items-center gap-3 text-center'>
            <div className='flex size-12 items-center justify-center rounded-2xl bg-purple-2'>
              <AiBrandIcon alt='' className='size-6' variant='outline-purple' />
            </div>
            <div className='relative w-full'>
              <h1 className='text-xl font-semibold text-gray-12 md:text-2xl'>
                {t`What table shall we create?`}
              </h1>
              <div className='absolute top-1/2 right-0 -translate-y-1/2'>
                <HelpHint
                  description={i18n._(AI_TABLE_BUILDER_GUIDE.description)}
                  placement='title'
                  title={i18n._(AI_TABLE_BUILDER_GUIDE.title)}
                />
              </div>
            </div>
          </div>

          <div
            className={cn(
              'w-full rounded-3xl border border-gray-4 bg-surface p-4 shadow-xs transition-colors focus-within:border-primary-9',
              isDropping && 'border-dashed border-primary-9',
            )}
          >
            <Textarea
              aria-label={t`Describe your table`}
              maxRows={6}
              minRows={2}
              placeholder={t`Describe the table you want to create...`}
              value={input}
              autoFocus
              autosize
              classNames={{
                input:
                  'border-none bg-transparent p-0 text-sm text-gray-12 placeholder:text-gray-8 focus:outline-none md:text-base',
              }}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={onEnter(() => void send(input))}
            />
            <div className='mt-3 flex items-center gap-1'>
              <IconButton
                ariaLabel={t`Start from an Excel or CSV file`}
                color='gray'
                icon='lucide:paperclip'
                tooltip={t`Start from an Excel or CSV file`}
                variant='ghost'
                onClick={() => fileRef.current?.click()}
              />
              <IconButton
                ariaLabel={t`Connect QuickBooks, OneDrive or Google Sheets`}
                color='gray'
                icon='lucide:plug'
                tooltip={t`Connect QuickBooks, OneDrive or Google Sheets`}
                variant='ghost'
                onClick={() => setConnecting({ text: '', type: null })}
              />
              <div className='ml-auto'>
                <IconButton
                  ariaLabel={t`Send`}
                  className='rounded-lg'
                  disabled={!input.trim() || isLocked}
                  icon='lucide:arrow-up'
                  loading={isBusy}
                  size='md'
                  onClick={() => void send(input)}
                />
              </div>
            </div>
          </div>

          <AiDisclaimer className='px-1' />

          <div className='flex w-full flex-wrap items-center justify-center gap-2'>
            {SAMPLES.map((sample) => {
              const prompt = i18n._(sample.prompt)
              return (
                <button
                  key={sample.label.id}
                  type='button'
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-medium transition-all',
                    input === prompt
                      ? 'border-primary-9 bg-primary-2 text-primary-11 shadow-xs'
                      : 'border-gray-4 bg-surface text-gray-11 hover:border-primary-9/50 hover:text-primary-10',
                  )}
                  onClick={() => setInput(prompt)}
                >
                  <AiBrandIcon alt='' className='size-3.5 shrink-0' />
                  {i18n._(sample.label)}
                </button>
              )
            })}
          </div>

          <div className='mt-2 flex items-center justify-center gap-2 text-xs text-gray-9'>
            <span>{t`Or prefer to build from scratch?`}</span>
            <button
              className='inline-flex items-center gap-1 font-semibold text-primary-9 hover:underline'
              type='button'
              onClick={onManual}
            >
              <Icon className='size-3.5' name='lucide:pencil' />
              {t`Build Manually`}
            </button>
          </div>
        </section>
      </div>
    )
  }

  const connectedName = table.source
    ? sourceName(table.source.settings.type)
    : ''
  const shareCount = table.access.length
  const fileRows = table.file?.rowCount ?? 0
  const fileName = table.file?.file.name ?? ''

  return (
    <div className='flex min-h-0 w-full flex-1 flex-col-reverse overflow-y-auto lg:flex-row lg:overflow-hidden'>
      {fileInput}
      <section
        aria-label={t`Assistant`}
        className='flex min-h-96 w-full shrink-0 flex-col border-t border-gray-4 bg-surface lg:relative lg:min-h-0 lg:w-(--chat-width) lg:border-t-0 lg:border-r'
        style={{ '--chat-width': `${chatWidth}px` } as CSSProperties}
      >
        <TableChatResizer width={chatWidth} onChange={setChatWidth} />
        <header className='flex h-11 shrink-0 items-center gap-2 border-b border-gray-4 px-5'>
          <AiBrandIcon alt='' className='size-4.5 shrink-0' />
          <p className='truncate text-14 font-semibold text-gray-12'>
            {t`EZOFIS AI`}
          </p>
        </header>
        <div
          aria-live='polite'
          className='min-h-0 flex-1 overflow-y-auto'
          ref={logRef}
        >
          <div className='mx-auto flex w-full max-w-2xl flex-col gap-7 px-6 py-6'>
            {messages.map((message) =>
              message.role === 'user' ? (
                <p
                  className='max-w-[85%] self-end rounded-2xl rounded-br-md bg-primary-3 px-4 py-2.5 text-14 leading-6 break-words whitespace-pre-wrap text-gray-12'
                  key={message.id}
                >
                  {message.text}
                </p>
              ) : (
                <div
                  className='agent-chat-in flex gap-3 text-14 leading-6 text-gray-12'
                  key={message.id}
                >
                  <AiBrandIcon alt='' className='mt-0.5 size-5 shrink-0' />
                  <div className='flex min-w-0 flex-1 flex-col items-start gap-3'>
                    {message.thought ? (
                      <TableChatThought {...message.thought} />
                    ) : null}
                    <p
                      className={cn(
                        'break-words whitespace-pre-wrap',
                        message.retryText && 'text-red-11',
                      )}
                    >
                      {message.text}
                    </p>
                    {message.changes?.length ? (
                      <ul className='w-full overflow-hidden rounded-xl border border-gray-4 bg-surface shadow-xs'>
                        {message.changes.map((change, index) => (
                          <li
                            className='flex items-center gap-3 border-b border-gray-3 px-4 py-2.5 last:border-b-0'
                            key={index}
                          >
                            <Icon
                              className='size-4 shrink-0 text-primary-11'
                              name={columnTypeIcon(change.type)}
                            />
                            <span
                              className={cn(
                                'min-w-0 flex-1 truncate text-13 leading-5 font-medium',
                                change.kind === 'removed' &&
                                  'font-normal text-gray-10 line-through',
                              )}
                            >
                              {change.label}
                            </span>
                            <span className='shrink-0 text-12 leading-5 text-gray-11'>
                              {change.kind === 'removed'
                                ? t`Removed`
                                : i18n._(columnTypeLabel(change.type))}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {canUndo &&
                    lastUndo?.messageId === message.id &&
                    message.id === messages[messages.length - 1]?.id ? (
                      <Button
                        className='-ml-2.5'
                        icon='lucide:undo-2'
                        label={t`Undo this change`}
                        size='sm'
                        variant='ghost'
                        onClick={undo}
                      />
                    ) : null}
                    {message.connect &&
                    message.id === messages[messages.length - 1]?.id &&
                    !isLocked ? (
                      <div className='flex flex-wrap gap-2'>
                        {connecting ? null : (
                          <Button
                            label={t`Connect`}
                            size='sm'
                            variant='subtle'
                            leftSection={
                              <Icon
                                className='ml-1'
                                name={
                                  PROVIDER_ICONS[message.connect.type] ||
                                  'lucide:plug'
                                }
                              />
                            }
                            onClick={() => setConnecting(message.connect!)}
                          />
                        )}
                        {connecting || !table.columns.length ? (
                          <Button
                            color='gray'
                            label={t`Continue without connecting`}
                            size='sm'
                            variant='outline'
                            onClick={() =>
                              table.columns.length
                                ? setConnecting(null)
                                : void send(message.connect!.text, true, true)
                            }
                          />
                        ) : null}
                      </div>
                    ) : null}
                    {message.retryText && !isLocked ? (
                      <Button
                        icon='lucide:refresh-cw'
                        label={t`Try again`}
                        size='sm'
                        variant='ghost'
                        onClick={() =>
                          void send(message.retryText!, true, true)
                        }
                      />
                    ) : null}
                  </div>
                </div>
              ),
            )}
            {isBusy ? <TableChatThinking steps={steps} /> : null}
          </div>
        </div>

        <div className='mx-auto flex w-full max-w-2xl shrink-0 flex-col gap-2 px-4 pt-2 pb-3'>
          {!isBusy && table.columns.length ? (
            <div className='flex [scrollbar-width:none] gap-1.5 overflow-x-auto'>
              {suggestionsFor(table).map((suggestion) => (
                <SuggestionPill
                  disabled={isLocked}
                  key={suggestion.id}
                  label={i18n._(suggestion)}
                  onClick={() => void send(i18n._(suggestion))}
                />
              ))}
            </div>
          ) : null}
          <div className='flex items-center gap-1 rounded-xl border border-gray-5 bg-surface p-1.5 shadow-sm transition-colors focus-within:border-primary-9'>
            <div className='flex shrink-0 items-center self-end pb-0.5'>
              <IconButton
                ariaLabel={t`Add an Excel or CSV file`}
                color='gray'
                disabled={isLocked}
                icon='lucide:paperclip'
                tooltip={t`Add an Excel or CSV file`}
                variant='ghost'
                onClick={() => fileRef.current?.click()}
              />
              <IconButton
                ariaLabel={t`Connect a data source`}
                color='gray'
                disabled={isLocked}
                icon='lucide:plug'
                tooltip={t`Connect a data source`}
                variant='ghost'
                onClick={() =>
                  setConnecting({
                    text: '',
                    type: table.source?.settings.type ?? null,
                  })
                }
              />
            </div>
            <Textarea
              aria-label={t`Message`}
              className='min-w-0 flex-1'
              maxRows={6}
              minRows={1}
              placeholder={t`Ask for a change…`}
              value={input}
              autoFocus
              autosize
              classNames={{
                input:
                  'border-none bg-transparent px-1.5 py-1 text-14 leading-6 text-gray-12 placeholder:text-gray-10 focus:outline-none',
              }}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={onEnter(() => void send(input))}
            />
            {sendButton}
          </div>
        </div>
      </section>

      {connecting ? (
        <TableChatConnect
          hint={connecting.text}
          key={connecting.type}
          type={connecting.type}
          source={
            table.source?.settings.type === connecting.type
              ? (table.source?.settings ?? null)
              : null
          }
          onCancel={() => setConnecting(null)}
          onUse={applySource}
        />
      ) : null}
      <section
        className={cn(
          'flex min-h-[28rem] min-w-0 flex-1 flex-col bg-gray-1 lg:min-h-0',
          connecting && 'hidden',
        )}
      >
        <div className='flex flex-wrap items-start gap-4 px-6 pt-6 pb-5'>
          <div className='min-w-0 flex-1 basis-60'>
            <input
              aria-invalid={(showErrors && !table.name.trim()) || isNameUsed}
              aria-label={t`Table Name`}
              disabled={isLocked}
              maxLength={200}
              placeholder={t`Table Name`}
              value={table.name}
              className={cn(
                '-ml-2 w-full rounded-md border border-transparent bg-transparent px-2 py-0.5 text-18/7 font-semibold text-gray-12 placeholder:text-gray-10 hover:border-gray-4 focus:border-primary-9 focus:outline-none',
                ((showErrors && !table.name.trim()) || isNameUsed) &&
                  'border-red-9 hover:border-red-9',
              )}
              onChange={(event) => updateTable({ name: event.target.value })}
            />
            {isNameUsed && (
              <p className='text-12 text-red-11' role='alert'>
                {t`A table with this name already exists. Enter a different name.`}
              </p>
            )}
            <input
              aria-label={t`Description`}
              className='mt-1 -ml-2 w-full rounded-md border border-transparent bg-transparent px-2 py-0.5 text-13 text-ellipsis text-gray-11 placeholder:text-gray-10 hover:border-gray-4 focus:border-primary-9 focus:outline-none'
              disabled={isLocked}
              placeholder={t`Add a description`}
              value={table.description}
              onChange={(event) =>
                updateTable({ description: event.target.value })
              }
            />
          </div>
          {manualButton}
        </div>

        <TableChatGrid
          busy={isBusy}
          disabled={isLocked}
          showErrors={showErrors}
          table={table}
          onChange={updateTable}
          onSampleRows={() => void send(i18n._(SUGGESTIONS[0]))}
        />

        {showErrors && problem ? (
          <p className='px-6 pb-3 text-13 text-red-11' role='alert'>
            {problem}
          </p>
        ) : null}

        <div className='flex shrink-0 flex-wrap items-center gap-x-4 gap-y-3 border-t border-gray-4 bg-surface px-6 py-3'>
          <Button
            color='gray'
            disabled={isLocked}
            icon='lucide:lock'
            size='lg'
            variant='outline'
            label={
              shareCount ? t`Shared with ${shareCount}` : t`Only you and admins`
            }
            onClick={() => setIsSharing(true)}
          />
          {table.source ? (
            <span className='flex min-w-0 items-center gap-2 text-13 text-gray-11'>
              <Icon
                className='size-4 shrink-0'
                name={
                  PROVIDER_ICONS[table.source.settings.type] || 'lucide:plug'
                }
              />
              <span className='truncate'>{t`Synced from ${connectedName}`}</span>
              <Button
                color='gray'
                disabled={isLocked}
                label={t`Disconnect`}
                size='sm'
                variant='ghost'
                onClick={disconnect}
              />
            </span>
          ) : table.file ? (
            <span className='min-w-0 truncate text-13 text-gray-11'>
              {t`${fileRows} rows from ${fileName} will be added`}
            </span>
          ) : table.rows.length ? (
            <InputCheckbox
              checked={table.keepRows}
              disabled={isLocked}
              label={t`Add these rows to the table`}
              onChange={(keepRows) => updateTable({ keepRows })}
            />
          ) : null}
          <Button
            className='ml-auto'
            disabled={isLocked}
            label={t`Create table`}
            loading={isCreating}
            size='lg'
            onClick={() =>
              void create().then((created) => {
                if (created) onSaved()
              })
            }
          />
        </div>
      </section>

      <Modal opened={isSharing} width={680} onClose={() => setIsSharing(false)}>
        <div className='flex flex-col gap-4 p-5'>
          <div>
            <h3 className='text-15 font-semibold text-gray-12'>
              {t`Who can use it`}
            </h3>
            <p className='mt-1 text-13 text-gray-11'>
              {t`You and Admins always can.`}
            </p>
          </div>
          <AccessStep
            access={table.access}
            dropdownZIndex={ABOVE_MODAL}
            onChange={(access) => updateTable({ access })}
          />
          <Button
            className='self-end'
            label={t`Done`}
            size='lg'
            onClick={() => setIsSharing(false)}
          />
        </div>
      </Modal>
    </div>
  )
}

function SuggestionPill({
  disabled,
  label,
  onClick,
}: {
  disabled?: boolean
  label: string
  onClick: () => void
}) {
  return (
    <Button
      className='h-7 shrink-0 gap-1 rounded-full border-gray-5 bg-surface px-2.5 text-12 text-gray-12 hover:border-primary-7 hover:bg-primary-2'
      color='gray'
      disabled={disabled}
      label={label}
      leftSection={<AiBrandIcon alt='' className='ml-0.5 size-3.5' />}
      size='sm'
      variant='outline'
      onClick={onClick}
    />
  )
}
