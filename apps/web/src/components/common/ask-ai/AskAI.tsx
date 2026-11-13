import { useLocation, useNavigate } from '@tanstack/react-router'
import {
  ArrowLeft,
  ArrowRight,
  BadgeHelp,
  BarChart3,
  Bolt,
  Bot,
  Building2,
  Calendar,
  ChartLine,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  File,
  FileCheck2,
  FileText,
  Filter,
  Hand,
  History,
  Lightbulb,
  type LucideIcon as LucideIconType,
  Mail,
  MailOpen,
  Maximize,
  Menu,
  Minimize2,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Plus,
  ScanLine,
  Search,
  Send,
  Square,
  Store,
  Table2,
  Trash2,
  Workflow,
  X,
  Zap,
} from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import {
  type CSSProperties,
  Fragment,
  type ReactElement,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { WorkflowHistoryData } from '@/pages/workflow-chat/WorkflowChatPage'
import Icon from '@/components/base/icon/Icon'
import showToast from '@/components/base/toast/showToast'
import Tooltip from '@/components/base/Tooltip'
import useDashboardStore from '@/pages/dashboard/stores/useDashboardStore'
import { openReportBuilder } from '@/pages/report-builder/navigation'
import useReportBuilderDraftStore from '@/pages/report-builder/stores/useReportBuilderDraftStore'
import requestStore from '@/pages/requests/stores/useRequestStore'
import { WorkflowChatPage } from '@/pages/workflow-chat/WorkflowChatPage'
import authUserStore from '@/stores/authUserStore'
import useGeoStore from '@/stores/useGeoStore'
import type {
  AskAiActionContext,
  AskAiAnswer,
  AskAiBrowseRequest,
  AskAiCard,
  AskAiCtaMode,
  AskAiDraftAction,
  AskAiUploadFile,
  AskAiTextBlock as TextBlock,
} from './types'
import AiBrandIcon from '../AiBrandIcon'
import AiDisclaimer from '../AiDisclaimer'
import {
  browseFilterByToUiFiltersAndSearch,
  type ChatbotConfirmOutcome,
  confirmChatbotAction,
  hasBrowsableAction,
  postChatbotMessage,
  resolveAskAiPageContext,
} from './chatbotApi'
import {
  applyChatReportInstruction,
  buildReportDraftSnapshot,
  CHAT_REPORT_EVENT_TEXT,
} from './chatReport'
import { RichText } from './RichText'
import useAskAiActionStore from './stores/useAskAiActionStore'
import useAskAIStore from './stores/useAskAIStore'
import useChatModeStore, { type ChatRunMode } from './stores/useChatModeStore'
import useChatReportStore from './stores/useChatReportStore'
import useChatUploadStore from './stores/useChatUploadStore'
import { stripTags } from './stripTags'

type HistoryItem = {
  createdAt: string
  creditsRemaining: number
  creditsUsed: number
  id: string
  isWorkflow?: boolean
  messages: Message[]
  subtitle: string
  title: string
  workflowState?: WorkflowHistoryData
}

type Message = {
  actionContext?: AskAiActionContext
  actionTo?: string
  blocks?: TextBlock[]
  browseRequest?: AskAiBrowseRequest
  ctaMode?: AskAiCtaMode | null
  id: string
  isTyping?: boolean
  pendingAction?: PendingAction
  revealExtras?: boolean
  role: Role
  text: string
}

type PendingAction = AskAiDraftAction & {
  status: 'cancelled' | 'confirming' | 'done' | 'failed' | 'pending'
}

type Role = 'user' | 'ai' | 'status'

const AI_STATUS_WORDS = [
  'Thinking…',
  'Working…',
  'Finding…',
  'Analyzing…',
  'Reasoning…',
  'Searching…',
  'Generating…',
]

type ViewMode = 'chat' | 'history'

const suggestions: Array<{
  icon: LucideIconType
  label: string
  query: string
}> = [
  {
    icon: Workflow,
    label: 'Submit a new request',
    query: 'Initiate workflow',
  },
  {
    icon: CheckCircle2,
    label: 'Track my requests',
    query: 'Show my pending requests',
  },
  {
    icon: Search,
    label: 'Search my documents',
    query: 'Search my documents',
  },
]

const paragraphTextFromBlocks = (blocks: TextBlock[]) =>
  blocks
    .filter(
      (b): b is Extract<TextBlock, { type: 'paragraph' }> =>
        b.type === 'paragraph',
    )
    .map((b) => b.text)
    .join('\n')

async function fetchAskAIAnswer(
  question: string,
  pageContext: { actionFrom: string; specificId: string },
  sessionId: string,
  uploadFile?: AskAiUploadFile,
  extra?: {
    clientEvent?: string
    reportDraft?: Record<string, unknown>
    runMode?: ChatRunMode
    signal?: AbortSignal
  },
): Promise<AskAiAnswer> {
  return postChatbotMessage(question, pageContext, sessionId, uploadFile, extra)
}

/** Sent when the user attaches a file and presses Send without typing (the bot knows it). */
const ATTACHED_ONLY_TEXT = '(attached a file)'

const RUN_MODES: Array<{ hint: string; label: string; mode: ChatRunMode }> = [
  {
    hint: 'The assistant asks for your approval before each step (start, submit, save).',
    label: 'Manual',
    mode: 'manual',
  },
  {
    hint: 'The assistant runs every step for you and only stops when something required is missing.',
    label: 'Auto',
    mode: 'auto',
  },
]

const HELP_CENTER_HOST = 'help.ezofis.com'

/** What failed after Confirm, in plain words; nothing technical is shown. */
function confirmFailureText(status?: number) {
  if (status === 401 || status === 403) {
    return "You don't have permission to do this, so nothing was changed. Ask your admin for access."
  }
  if (
    status === 0 ||
    status === 408 ||
    status === 429 ||
    (status ?? 0) >= 500
  ) {
    return "That didn't go through because of a connection problem. Nothing was changed. Ask me again to retry."
  }
  if (status === 400 || status === 409 || status === 422) {
    return 'That was not accepted, so nothing was changed. Please check the details and ask me again.'
  }
  return 'Something went wrong on our side, and nothing was changed. Please try again, or check the Help Center.'
}

function isHelpCenterUrl(url: string) {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && parsed.hostname === HELP_CENTER_HOST
  } catch {
    return false
  }
}

/** How long a screen the chat opened may stay quiet before the chat says so. */
const WATCHDOG_MS = 90 * 1000
const WATCHDOG_CHOICES = ['Keep waiting', 'Open the screen', 'Stop']

/** Largest file the chat sends with a message. */
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024

/** Chat message after Confirm: what happened, plus a card that opens the result. */
function buildActionResultMessage(
  pending: AskAiDraftAction,
  outcome: ChatbotConfirmOutcome,
): Message {
  const result = outcome.result || {}
  let text = ''
  let card: AskAiCard | null = null

  if (outcome.expired) {
    text = 'This request expired, so nothing was changed. Please ask me again.'
  } else if (!outcome.ok) {
    text = confirmFailureText(outcome.status)
  } else if (
    pending.tool === 'chatbot_start_workflow' ||
    pending.tool === 'chatbot_start_ticket_with_attachments'
  ) {
    const name = pending.title.replace(/^Start\s+/i, '') || 'workflow'
    text = `Done. The ${name} has started.`
    const instanceId = pickResultValue(result, 'instanceId', 'InstanceId')
    const workflowId = pickResultValue(result, 'workflowId', 'WorkflowId')
    if (instanceId && workflowId) {
      card = {
        description: 'Open the ticket',
        id: { instanceId, workflowId },
        title: name,
        type: 'ticket',
      }
    }
  } else if (pending.tool === 'chatbot_upload_repository_file') {
    text = 'Done. The file is uploaded.'
    const itemId = pickResultValue(result, 'itemId', 'ItemId', 'id')
    const repositoryId = pickResultValue(result, 'repositoryId', 'RepositoryId')
    if (itemId && repositoryId) {
      card = {
        description: 'Open the file',
        id: { itemId, repositoryId },
        title:
          pickResultValue(result, 'fileName', 'FileName') || 'Uploaded file',
        type: 'document',
      }
    }
  } else if (pending.tool === 'chatbot_create_user') {
    text = 'Done. The user is created.'
  } else {
    text = 'Done.'
  }

  return {
    blocks: [
      { text, type: 'paragraph' },
      ...(card ? ([{ items: [card], type: 'cards' }] as TextBlock[]) : []),
    ],
    id: uid(),
    isTyping: true,
    revealExtras: false,
    role: 'ai',
    text,
  }
}

function pickResultValue(
  result: Record<string, unknown>,
  ...keys: string[]
): string {
  for (const key of keys) {
    const value = result[key]
    if (value != null && value !== '' && value !== 0 && value !== '0') {
      return String(value).trim()
    }
  }
  return ''
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const value = String(reader.result || '')
      resolve(value.includes(',') ? value.slice(value.indexOf(',') + 1) : value)
    }
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

/** Confirm / Cancel under a drafted action. Nothing runs before Confirm. */
const ActionConfirmBar = ({
  action,
  onCancel,
  onConfirm,
}: {
  action: PendingAction
  onCancel: () => void
  onConfirm: () => void
}) => {
  const statusText: Partial<Record<PendingAction['status'], string>> = {
    cancelled: 'Cancelled. Nothing was changed.',
    done: 'Confirmed.',
    failed: 'Not completed.',
  }
  if (statusText[action.status]) {
    return (
      <div className='px-[18px] pb-2.5 pl-[62px] text-[12px] text-[var(--text3)]'>
        {statusText[action.status]}
      </div>
    )
  }
  const busy = action.status === 'confirming'
  return (
    <div className='flex items-center gap-2 px-[18px] pb-3 pl-[62px]'>
      <button
        className='rounded-[9px] border border-[var(--spark1)] bg-[var(--spark1)] px-3.5 py-1.5 text-[12.5px] font-medium text-white shadow-xs transition hover:opacity-90 active:scale-95 disabled:opacity-60'
        disabled={busy}
        type='button'
        onClick={onConfirm}
      >
        {busy ? 'Working…' : 'Confirm'}
      </button>
      <button
        className='rounded-[9px] border border-[var(--border2)] bg-[var(--bg)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--text2)] shadow-2xs transition hover:border-[var(--spark1)] hover:text-[var(--purple)] active:scale-95 disabled:opacity-60'
        disabled={busy}
        type='button'
        onClick={onCancel}
      >
        Cancel
      </button>
    </div>
  )
}

function getCardBodyText(card: AskAiCard) {
  const description = String(card.description || '').trim()
  const type = String(card.type || '')
    .trim()
    .toLowerCase()

  // Ticket descriptions are often raw form_data JSON — prefer workflow/stage info.
  // Request numbers are never shown in the chat.
  if (
    (type === 'ticket' || type === 'request') &&
    (description.startsWith('{') || description.startsWith('['))
  ) {
    const stage = pickCardIdValue(card.id, 'stage')
    const workflowName = pickCardIdValue(card.id, 'workflowName')
    return [workflowName, stage].filter(Boolean).join(' · ')
  }

  return description
}

function getCardTypeLabel(type?: string) {
  const normalized = String(type || '')
    .trim()
    .toLowerCase()
  if (normalized === 'ticket' || normalized === 'request') return 'Request'
  if (!normalized) return ''
  return normalized.charAt(0).toUpperCase() + normalized.slice(1)
}

function isCardNavigable(card: AskAiCard) {
  const type = String(card.type || '')
    .trim()
    .toLowerCase()
  const formId = pickCardIdValue(card.id, 'formId', 'masterFormId')
  const itemId = pickCardIdValue(card.id, 'itemId', 'documentId')
  const repositoryId = pickCardIdValue(card.id, 'repositoryId', 'repoId')
  const workflowId = pickCardIdValue(card.id, 'workflowId')
  const instanceId = pickCardIdValue(card.id, 'instanceId')

  if (type === 'form' || type.includes('master') || formId) {
    return Boolean(formId)
  }
  if (type === 'ticket' || type === 'request') {
    return Boolean(workflowId && instanceId)
  }
  // Catalog lists ("what repositories / workflows do we have")
  if (type === 'repository') return Boolean(repositoryId)
  if (type === 'workflow') return Boolean(workflowId)
  if (type === 'document' || type === 'file' || itemId) {
    return Boolean(itemId || repositoryId)
  }
  return false
}

function pickCardIdValue(id: AskAiCard['id'], ...keys: string[]): string {
  if (!id || typeof id !== 'object' || Array.isArray(id)) return ''
  for (const key of keys) {
    const value = (id as Record<string, unknown>)[key]
    if (value == null || value === '' || value === 0 || value === '0') continue
    const text = String(value).trim()
    if (text) return text
  }
  return ''
}

function resolveCtaMode(
  answer: AskAiAnswer,
  pathname: string,
  currentSpecificId: string,
): AskAiCtaMode | null {
  if (!hasBrowsableAction(answer)) return null

  const target = String(answer.actionTo || '').toLowerCase()
  const browse = answer.action?.browse_request
  const { filters } = browseFilterByToUiFiltersAndSearch(
    browse?.filterBy,
    browse?.contentSearchValue,
  )
  if (
    !Object.keys(filters).length &&
    target !== 'repository' &&
    target !== 'workflow'
  ) {
    return null
  }

  if (target === 'repository') {
    const repoId = String(
      answer.actionContext?.repositoryId ?? browse?.repositoryId ?? '',
    ).trim()
    const onFolders = pathname.startsWith('/folders')
    const sameRepo =
      onFolders &&
      repoId &&
      currentSpecificId &&
      String(currentSpecificId).toLowerCase() === repoId.toLowerCase()
    return sameRepo ? 'apply' : 'navigate'
  }

  if (target === 'workflow') {
    const onWorkflows = pathname.startsWith('/workflows')
    return onWorkflows ? 'apply' : 'navigate'
  }

  return null
}

const iconMap: Record<string, LucideIconType> = {
  add: Plus,
  arrowRight: ArrowRight,
  attachment: Paperclip,
  back: ArrowLeft,
  bill: FileText,
  building: Building2,
  bulb: Lightbulb,
  calendar: Calendar,
  certificate: FileCheck2,
  chart: ChartLine,
  chartBar: BarChart3,
  check: CheckCircle2,
  chevronDown: ChevronDown,
  close: X,
  copy: Copy,
  download: Download,
  external: ExternalLink,
  file: File,
  fileText: FileText,
  filter: Filter,
  history: History,
  lightning: Bolt,
  mail: Mail,
  mailOpen: MailOpen,
  maximize: Maximize,
  minimize: Minimize2,
  more: MoreHorizontal,
  pdf: FileText,
  pencil: Pencil,
  question: BadgeHelp,
  scan: ScanLine,
  send: Send,
  store: Store,
  table: Table2,
  trash: Trash2,
  user: FileText,
  workflow: Workflow,
}

const legacyIconMap: Record<string, keyof typeof iconMap> = {
  'lucide:history': 'history',
  'lucide:x': 'close',
  'mingcute:add-line': 'add',
  'mingcute:arrow-left-line': 'back',
  'mingcute:arrow-right-line': 'arrowRight',
  'mingcute:attachment-line': 'attachment',
  'mingcute:bill-line': 'bill',
  'mingcute:building-2-line': 'building',
  'mingcute:bulb-line': 'bulb',
  'mingcute:calendar-line': 'calendar',
  'mingcute:certificate-line': 'certificate',
  'mingcute:chart-bar-line': 'chartBar',
  'mingcute:chart-line': 'chart',
  'mingcute:check-circle-line': 'check',
  'mingcute:copy-2-line': 'copy',
  'mingcute:copy-line': 'copy',
  'mingcute:down-line': 'chevronDown',
  'mingcute:download-line': 'download',
  'mingcute:external-link-line': 'external',
  'mingcute:file-certificate-line': 'certificate',
  'mingcute:file-line': 'file',
  'mingcute:file-pdf-line': 'pdf',
  'mingcute:file-text-line': 'fileText',
  'mingcute:filter-line': 'filter',
  'mingcute:history-line': 'history',
  'mingcute:lightning-line': 'lightning',
  'mingcute:loading-line': 'send',
  'mingcute:mail-line': 'mail',
  'mingcute:mail-open-line': 'mailOpen',
  'mingcute:maximize-line': 'maximize',
  'mingcute:minimize-line': 'minimize',
  'mingcute:more-2-line': 'more',
  'mingcute:pencil-line': 'pencil',
  'mingcute:question-line': 'question',
  'mingcute:scan-line': 'scan',
  'mingcute:send-plane-line': 'send',
  'mingcute:store-2-line': 'store',
  'mingcute:table-line': 'table',
  'mingcute:user-3-line': 'user',
}

const UiIcon = ({
  className = '',
  name,
  size,
}: {
  className?: string
  name: string
  size?: number
}) => {
  const key = legacyIconMap[name] || (name as keyof typeof iconMap)
  const Lucide = iconMap[key] || File
  return (
    <i
      aria-hidden='true'
      className={`inline-flex shrink-0 items-center justify-center leading-none ${className}`}
    >
      <Lucide size={size || 16} strokeWidth={2} />
    </i>
  )
}

const HeaderIconButton = ({
  children,
  disabled,
  title,
  onClick,
}: {
  children: ReactNode
  disabled?: boolean
  title: string
  onClick?: () => void
}) => (
  <Tooltip content={title} position='bottom'>
    <button
      aria-label={title}
      className='group grid size-[30px] place-items-center rounded-lg text-[var(--text2)] hover:bg-[var(--bg2)] disabled:pointer-events-none disabled:opacity-40'
      disabled={disabled}
      type='button'
      onClick={onClick}
    >
      {children}
    </button>
  </Tooltip>
)

const uid = () =>
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : String(Date.now() + Math.random())

const SparkIconLoading = ({
  className = 'size-[18px]',
}: {
  className?: string
}) => (
  <motion.div
    className='inline-flex text-[var(--primary-9)]'
    transition={{ duration: 1.6, ease: 'easeInOut', repeat: Infinity }}
    animate={{
      opacity: [0.55, 1, 0.55],
      rotate: [0, 8, -8, 0],
      scale: [0.92, 1.12, 0.92],
    }}
  >
    <AiBrandIcon className={className} />
  </motion.div>
)

const useAiStatusWord = (active: boolean) => {
  const [statusIndex, setStatusIndex] = useState(0)

  useEffect(() => {
    if (!active) {
      setStatusIndex(0)
      return
    }
    const timer = window.setInterval(() => {
      setStatusIndex((prev) => (prev + 1) % AI_STATUS_WORDS.length)
    }, 1300)
    return () => window.clearInterval(timer)
  }, [active])

  return active ? AI_STATUS_WORDS[statusIndex] : null
}

/**
 * A yes/no question, shown at the bottom in place of the chat box, like Claude's prompt:
 *   the question, a highlighted "1 Yes" row, "2 No", a box to type something else instead,
 *   and "Esc to cancel". ↑/↓ move, Enter picks, 1/2 pick, Esc answers No.
 * "Yes" sends the bot's own word for it (Start, Submit, Save…); "No" sends Cancel.
 */
const ConfirmPanel = ({
  items,
  question,
  onPick,
  onSendText,
}: {
  items: { label: string }[]
  question: string
  onPick: (label: string) => void
  onSendText: (text: string) => void
}) => {
  const [selected, setSelected] = useState(0)
  const [text, setText] = useState('')
  const options = [
    { label: 'Yes', send: items[0]?.label || 'Yes' },
    { label: 'No', send: items[1]?.label || 'Cancel' },
  ]

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onPick(options[1].send)
        return
      }
      if (text.trim()) return // typing something else: the box handles Enter
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault()
        setSelected((prev) => (prev === 0 ? 1 : 0))
      } else if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        onPick(options[selected].send)
      } else if (e.key === '1' || e.key === '2') {
        e.preventDefault()
        onPick(options[Number(e.key) - 1].send)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, text])

  return (
    <motion.div
      animate={{ opacity: 1, y: 0 }}
      className='rounded-[14px] border border-[var(--border2)] bg-[var(--bg2)] p-3'
      initial={{ opacity: 0, y: 6 }}
      role='dialog'
      transition={{ duration: 0.18 }}
    >
      <p className='mb-2.5 px-0.5 text-[13px] text-[var(--text2)]'>
        {question}
      </p>
      <div className='flex flex-col gap-2'>
        {options.map((option, index) => (
          <button
            key={option.label}
            type='button'
            className={`flex w-full items-center gap-3 rounded-lg border px-3 py-2.5 text-left text-[13.5px] font-semibold transition-colors active:scale-[.99] ${
              selected === index
                ? 'border-[var(--spark1)] bg-[var(--spark1)] text-white'
                : 'border-[var(--border2)] bg-[var(--bg)] text-[var(--text1)] hover:border-[var(--spark1)]'
            }`}
            onClick={() => onPick(option.send)}
            onMouseEnter={() => setSelected(index)}
          >
            <span
              className={
                selected === index ? 'opacity-80' : 'text-[var(--text3)]'
              }
            >
              {index + 1}
            </span>
            {option.label}
          </button>
        ))}
        <input
          className='w-full rounded-lg border border-[var(--border2)] bg-[var(--bg)] px-3 py-2.5 text-[13.5px] text-[var(--text1)] outline-none placeholder:text-[var(--text3)] focus:border-[var(--spark1)]'
          placeholder='Tell the assistant what to do instead'
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && text.trim()) {
              e.preventDefault()
              e.stopPropagation()
              onSendText(text.trim())
            }
          }}
        />
      </div>
      <p className='mt-2 px-0.5 text-[11.5px] text-[var(--text3)]'>
        Esc to cancel
      </p>
    </motion.div>
  )
}

/**
 * The mode button in the chat box (✋ Manual / ⚡ Auto). A click opens the Modes menu, like
 * Claude's: each mode with its description and a ✓ on the chosen one. Shift+Tab also switches.
 */
const ModeMenu = ({
  mode,
  onChange,
}: {
  mode: ChatRunMode
  onChange: (mode: ChatRunMode) => void
}) => {
  const [open, setOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const current = RUN_MODES.find((m) => m.mode === mode) ?? RUN_MODES[0]
  const CurrentIcon = mode === 'auto' ? Zap : Hand

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node))
        setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  return (
    <div className='relative' ref={menuRef}>
      <button
        aria-expanded={open}
        aria-haspopup='menu'
        aria-label={`Mode: ${current.label}. Click to change, or Shift+Tab.`}
        type='button'
        className={`flex h-8 items-center gap-1.5 rounded-[9px] border px-2.5 text-[12.5px] font-medium transition-all duration-150 active:scale-95 ${
          open
            ? 'border-[var(--spark1)] bg-[var(--purple-light)] text-[var(--purple)]'
            : 'border-[var(--border2)] bg-[var(--bg)] text-[var(--text1)] hover:border-[var(--spark1)] hover:text-[var(--purple)]'
        }`}
        onClick={() => setOpen((prev) => !prev)}
      >
        <CurrentIcon className='size-3.5' strokeWidth={2} />
        {current.label}
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            animate={{ opacity: 1, scale: 1, y: 0 }}
            className='absolute right-0 bottom-full z-30 mb-2 w-[290px] overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg)] p-1.5 shadow-xl shadow-black/10'
            exit={{ opacity: 0, scale: 0.96, y: 4 }}
            initial={{ opacity: 0, scale: 0.96, y: 4 }}
            role='menu'
            transition={{ duration: 0.15, ease: 'easeOut' }}
          >
            <div className='flex items-center justify-between px-2.5 pt-1.5 pb-2 text-[12px] text-[var(--text2)]'>
              <span className='font-medium'>Modes</span>
              <span className='flex items-center gap-1 text-[11px] text-[var(--text3)]'>
                <kbd className='rounded border border-[var(--border2)] bg-[var(--bg2)] px-1 font-sans'>
                  ⇧
                </kbd>
                +
                <kbd className='rounded border border-[var(--border2)] bg-[var(--bg2)] px-1 font-sans'>
                  tab
                </kbd>
                to switch
              </span>
            </div>
            {RUN_MODES.map((item) => {
              const Icon = item.mode === 'auto' ? Zap : Hand
              const selected = item.mode === mode
              return (
                <button
                  aria-checked={selected}
                  key={item.mode}
                  role='menuitemradio'
                  type='button'
                  className={`flex w-full items-start gap-3 rounded-lg px-2.5 py-2 text-left transition-colors ${
                    selected
                      ? 'bg-[var(--purple-light)]'
                      : 'hover:bg-[var(--bg2)]'
                  }`}
                  onClick={() => {
                    onChange(item.mode)
                    setOpen(false)
                  }}
                >
                  <Icon
                    className={`mt-0.5 size-4 shrink-0 ${selected ? 'text-[var(--purple)]' : 'text-[var(--text2)]'}`}
                    strokeWidth={1.8}
                  />
                  <span className='min-w-0 flex-1'>
                    <span className='block text-[13px] font-semibold text-[var(--text1)]'>
                      {item.label}
                    </span>
                    <span className='block text-[11.5px] leading-snug text-[var(--text2)]'>
                      {item.hint}
                    </span>
                  </span>
                  {selected && (
                    <Check
                      className='mt-1 size-4 shrink-0 text-[var(--purple)]'
                      strokeWidth={2.2}
                    />
                  )}
                </button>
              )
            })}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/** Spinner frames for the "thinking" line, like Claude's. */
const SPINNER_FRAMES = ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢']

/** Claude-style working line: ✻ Thinking… (12s · esc to interrupt) */
const CallingLoader = () => {
  const [frame, setFrame] = useState(0)
  const [seconds, setSeconds] = useState(0)
  const word = useAiStatusWord(true)

  useEffect(() => {
    const started = Date.now()
    const spin = window.setInterval(
      () => setFrame((prev) => (prev + 1) % SPINNER_FRAMES.length),
      120,
    )
    const clock = window.setInterval(
      () => setSeconds(Math.floor((Date.now() - started) / 1000)),
      1000,
    )
    return () => {
      window.clearInterval(spin)
      window.clearInterval(clock)
    }
  }, [])

  return (
    <div aria-live='polite' className='px-[18px] py-4' role='status'>
      <div className='flex items-center gap-2 font-mono text-[12.5px]'>
        <span className='inline-block w-4 text-center text-[15px] leading-none text-[var(--purple)]'>
          {SPINNER_FRAMES[frame]}
        </span>
        <span className='font-medium text-[var(--purple)]'>{word}</span>
        <span className='text-[var(--text3)]'>
          ({seconds}s · esc to interrupt)
        </span>
      </div>
    </div>
  )
}

const TypewriterReply = ({
  text,
  onComplete,
  onProgress,
}: {
  text: string
  onComplete?: () => void
  onProgress?: () => void
}) => {
  const [count, setCount] = useState(0)
  const completedRef = useRef(false)

  useEffect(() => {
    completedRef.current = false
    setCount(0)
    // ~2-3.5s typed reply depending on length (not instant)
    const step = Math.max(1, Math.ceil(text.length / 160))
    const timer = window.setInterval(() => {
      setCount((prev) => {
        if (prev >= text.length) {
          window.clearInterval(timer)
          return prev
        }
        return Math.min(text.length, prev + step)
      })
    }, 28)

    return () => window.clearInterval(timer)
  }, [text])

  useEffect(() => {
    if (count > 0) onProgress?.()
    if (count >= text.length && text.length > 0 && !completedRef.current) {
      completedRef.current = true
      // Brief pause before cards start appearing
      window.setTimeout(() => onComplete?.(), 280)
    }
  }, [count, onComplete, onProgress, text.length])

  return (
    <span>
      {text.slice(0, count)}
      {count < text.length && (
        <motion.span
          animate={{ opacity: [1, 0] }}
          className='ml-0.5 inline-block h-[14px] w-[2px] translate-y-[2px] bg-[var(--spark1)] align-middle'
          transition={{ duration: 0.55, ease: 'easeInOut', repeat: Infinity }}
        />
      )}
    </span>
  )
}

const StaggeredCards = ({
  items,
  onProgress,
}: {
  items: ReactElement[]
  onProgress?: () => void
}) => {
  const [visibleCount, setVisibleCount] = useState(0)
  const itemsKey = items.length

  useEffect(() => {
    setVisibleCount(0)
  }, [itemsKey])

  useEffect(() => {
    if (visibleCount >= items.length) return
    const timer = window.setTimeout(
      () => {
        setVisibleCount((prev) => prev + 1)
        onProgress?.()
      },
      visibleCount === 0 ? 120 : 380,
    )
    return () => window.clearTimeout(timer)
  }, [items.length, onProgress, visibleCount])

  return (
    <div className='flex flex-col'>
      {items.slice(0, visibleCount).map((item, index) => (
        <motion.div
          animate={{ opacity: 1, y: 0 }}
          initial={{ opacity: 0, y: 12 }}
          key={item.key ?? index}
          transition={{ duration: 0.32, ease: 'easeOut' }}
        >
          {item}
        </motion.div>
      ))}
    </div>
  )
}

const AskAI = () => {
  const session = authUserStore((state: any) => state.session)
  const isOpen = useAskAIStore((state: any) => state.isOpen)
  const isMaximized = useAskAIStore((state: any) => state.isMaximized)
  const toggleMaximize = useAskAIStore((state: any) => state.toggleMaximize)
  const closeAskAI = useAskAIStore((state: any) => state.close)
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const pageContext = useAskAiActionStore((state) => state.pageContext)
  const setPending = useAskAiActionStore((state) => state.setPending)
  const isRestricted = useGeoStore((state) => state.isRestricted)
  const [view, setView] = useState<ViewMode>('chat')
  const [messages, setMessages] = useState<Message[]>([])
  const [history, setHistory] = useState<HistoryItem[]>([])
  const [currentHistoryId, setCurrentHistoryId] = useState<string | null>(null)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [credits, setCredits] = useState(15)
  const [isWorkflowMode, setIsWorkflowMode] = useState(false)
  const [initialWorkflowAction, setInitialWorkflowAction] = useState<
    string | undefined
  >()
  const [currentWorkflowHistoryData, setCurrentWorkflowHistoryData] = useState<
    WorkflowHistoryData | undefined
  >()
  /** Keep shell mounted after first open so chat state survives close/reopen. */
  const [hasOpenedOnce, setHasOpenedOnce] = useState(false)
  const [isActionsMenuOpen, setIsActionsMenuOpen] = useState(false)
  const actionsMenuRef = useRef<HTMLDivElement | null>(null)
  const bottomRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const runMode = useChatModeStore((state) => state.mode)
  const setRunMode = useChatModeStore((state) => state.setMode)
  // The request in flight, so Esc can interrupt it (like Claude's "esc to interrupt").
  const requestAbortRef = useRef<AbortController | null>(null)
  useEffect(() => {
    if (!busy) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && requestAbortRef.current) {
        e.preventDefault()
        requestAbortRef.current.abort()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy])
  // One id per chat, sent with every message. It matches the history id once saved.
  const chatSessionIdRef = useRef<string | null>(null)
  // A step the chat started on another screen, waiting for that screen to answer.
  const watchdogRef = useRef<{
    label: string
    path: string
    timer: number
  } | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [attachedFile, setAttachedFile] = useState<File | null>(null)
  const [attachError, setAttachError] = useState('')

  useEffect(() => {
    if (!isActionsMenuOpen) return
    const handleClickOutside = (e: MouseEvent) => {
      if (
        actionsMenuRef.current &&
        !actionsMenuRef.current.contains(e.target as Node)
      ) {
        setIsActionsMenuOpen(false)
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsActionsMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [isActionsMenuOpen])

  useEffect(() => {
    if (isOpen) setHasOpenedOnce(true)
  }, [isOpen])

  const navigateIfNeeded = (dest: string | null | undefined) => {
    if (!dest || dest === pathname) return
    void navigate({ to: dest })
  }

  const handleToggleMaximize = () => {
    const dest = toggleMaximize(pathname)
    navigateIfNeeded(dest)
  }

  const handleClose = () => {
    const dest = closeAskAI()
    navigateIfNeeded(dest)
  }

  const hasMessages = messages.length > 0
  // A file on its own can be sent too: the chat then asks what to do with it.
  const canSend = (input.trim().length > 0 || Boolean(attachedFile)) && !busy
  const resolvedPageContext = useMemo(
    () => resolveAskAiPageContext(pathname, pageContext),
    [pageContext, pathname],
  )

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, busy, view])

  const saveHistory = (
    nextMessages: Message[],
    creditsUsed: number,
    creditsRemaining: number,
  ) => {
    const firstUser = nextMessages.find((m) => m.role === 'user')
    const lastAi = [...nextMessages].reverse().find((m) => m.role === 'ai')
    if (!firstUser || !lastAi) return

    const sessionId = currentHistoryId || chatSessionIdRef.current || uid()
    if (!currentHistoryId) setCurrentHistoryId(sessionId)

    setHistory((prev) => {
      const existing = prev.find((item) => item.id === sessionId)
      const updatedItem: HistoryItem = {
        createdAt: existing?.createdAt || new Date().toLocaleString(),
        creditsRemaining,
        creditsUsed: (existing?.creditsUsed || 0) + creditsUsed,
        id: sessionId,
        messages: nextMessages
          .filter((m) => m.role !== 'status')
          .map(
            ({
              isTyping: _isTyping,
              revealExtras: _revealExtras,
              ...rest
            }) => ({
              ...rest,
              revealExtras: true,
            }),
          ),
        subtitle: lastAi.text,
        title: existing?.title || firstUser.text,
      }

      const withoutCurrent = prev.filter((item) => item.id !== sessionId)
      return [updatedItem, ...withoutCurrent].slice(0, 20)
    })
  }

  const clearChat = () => {
    setMessages([])
    setCurrentHistoryId(null)
    chatSessionIdRef.current = null
    clearWatchdog()
    setAttachedFile(null)
    setAttachError('')
    setInput('')
    setBusy(false)
    setView('chat')
    setIsWorkflowMode(false)
    setCurrentWorkflowHistoryData(undefined)
    setIsActionsMenuOpen(false)
  }

  const openHistory = () => {
    setView('history')
  }

  const loadHistory = (item: HistoryItem) => {
    if (item.isWorkflow) {
      setCurrentWorkflowHistoryData(item.workflowState)
      setCurrentHistoryId(item.id)
      setIsWorkflowMode(true)
      setView('chat')
      return
    }

    setMessages(
      item.messages.map((m) => ({ ...m, isTyping: false, revealExtras: true })),
    )
    setCurrentHistoryId(item.id)
    chatSessionIdRef.current = item.id
    setIsWorkflowMode(false)
    setCurrentWorkflowHistoryData(undefined)
    setView('chat')
  }

  const saveWorkflowHistory = (workflowState: WorkflowHistoryData) => {
    const sessionId = currentHistoryId || uid()
    if (!currentHistoryId) setCurrentHistoryId(sessionId)

    // Keep latest workflow snapshot so reopen restores the same session
    // (not a blank chat). New chat still goes through clearChat().
    setCurrentWorkflowHistoryData(workflowState)
    setIsWorkflowMode(true)

    // Find the last assistant message or user message for subtitle
    const lastMsg = [...workflowState.messages]
      .reverse()
      .find((m) => m.textContent || m.htmlContent)
    let subtitleText =
      lastMsg?.textContent || lastMsg?.htmlContent || 'Workflow Assistant'
    // clean up html tags for subtitle if needed
    subtitleText = subtitleText.replace(/<[^>]*>?/gm, '').substring(0, 80)

    setHistory((prev) => {
      const existing = prev.find((item) => item.id === sessionId)
      const updatedItem: HistoryItem = {
        createdAt: existing?.createdAt || new Date().toLocaleString(),
        creditsRemaining: existing?.creditsRemaining || 15,
        creditsUsed: existing?.creditsUsed || 0,
        id: sessionId,
        isWorkflow: true,
        messages: [],
        subtitle: subtitleText,
        title:
          existing?.title ||
          workflowState.activeWorkflow?.name ||
          'Workflow Chat',
        workflowState,
      }

      const withoutCurrent = prev.filter((item) => item.id !== sessionId)
      return [updatedItem, ...withoutCurrent].slice(0, 20)
    })
  }

  const finishTyping = (messageId: string) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId ? { ...m, isTyping: false, revealExtras: true } : m,
      ),
    )
  }

  const applyAnswerAction = (msg: Message) => {
    if (isMaximized) toggleMaximize(pathname)

    const target = String(msg.actionTo || '').toLowerCase()
    if (target !== 'repository' && target !== 'workflow') return

    const browse = msg.browseRequest
    const { fileSearch, filters } = browseFilterByToUiFiltersAndSearch(
      browse?.filterBy,
      browse?.contentSearchValue,
    )
    const repositoryId = String(
      msg.actionContext?.repositoryId ?? browse?.repositoryId ?? '',
    ).trim()
    const workflowId = String(msg.actionContext?.workflowId ?? '').trim()

    if (target === 'repository') {
      setPending({
        ephemeral: true,
        fileSearch: fileSearch || undefined,
        filters,
        repositoryId,
        repositoryLabel: 'Repository',
        target: 'Repository',
      })
      if (!pathname.startsWith('/folders')) {
        void navigate({ to: '/folders' })
      }
      return
    }

    setPending({
      ephemeral: true,
      filters,
      target: 'Workflow',
      workflowId,
    })
    if (!pathname.startsWith('/workflows')) {
      void navigate({ to: '/workflows' })
    }
  }

  /** Open the real screen the chat asked for; that screen does the work. */
  const openAgentView = (target: NonNullable<AskAiAnswer['openView']>) => {
    if (isMaximized) toggleMaximize(pathname)
    if (target.view === 'ticket') {
      openRequest(target.workflowId, target.instanceId)
      return
    }
    if (target.view === 'reportBuilder') {
      const draftStore = useReportBuilderDraftStore.getState()
      draftStore.resetDraft()
      draftStore.setDraft({
        aiPrompt: target.prompt,
        autoRunPrompt: true,
        domain: target.sourceName,
        sourceId: target.sourceId,
        sourceType: target.sourceKind === 'workflow' ? 'Workflow' : 'Folder',
      })
      useChatReportStore.getState().setActive(true)
      armWatchdog('The report preview', '/settings', 2 * WATCHDOG_MS)
      void openReportBuilder(navigate, 'source')
      return
    }
    if (target.view === 'dashboard') {
      // The Designer reports each step (suggestions, preview, save) back to the chat.
      useDashboardStore.getState().setChatGuided(true)
      useDashboardStore.getState().setChatRequest({
        kind: target.sourceKind,
        prompt: target.prompt,
        sourceId: target.sourceId,
        sourceName: target.sourceName,
      })
      armWatchdog('The dashboard suggestions', '/', 2 * WATCHDOG_MS)
      void navigate({ to: '/' })
      return
    }
    if (target.view === 'newRequest') {
      // The Requests page opens this workflow's New request; the attached file goes in.
      // An open request (e.g. the one started before) would cover it: close that first.
      const requests = requestStore.getState()
      if (requests.selectedItem) requests.closeRequest()
      const chatUpload = useChatUploadStore.getState()
      chatUpload.setActive(true)
      chatUpload.setNewRequestWorkflowId(target.workflowId)
      armWatchdog('The new request', '/requests', 2 * WATCHDOG_MS)
      void navigate({
        search: { workflowId: target.workflowId },
        to: '/requests',
      })
      return
    }
    if (target.view === 'upload') {
      // The Folders screen takes the same File the user attached here.
      const chatUpload = useChatUploadStore.getState()
      if (!chatUpload.files.length) {
        showToast({
          message: 'Please attach the file again, then ask me to upload it.',
          variant: 'error',
        })
        return
      }
      chatUpload.setActive(true)
      armWatchdog('The upload', '/folders')
      setPending({
        filters: {},
        openUpload: target.mode,
        repositoryId: target.repositoryId || undefined,
        repositoryLabel: target.repositoryName || 'Repository',
        target: 'Repository',
        uploadFolderName: target.folderName,
      })
      void navigate({
        search: target.repositoryId
          ? { repositoryId: target.repositoryId }
          : {},
        to: '/folders',
      })
      return
    }
    if (target.view !== 'aiSummary') return
    setPending({
      ephemeral: true,
      fileSearch: target.itemName,
      filters: {},
      itemName: target.itemName,
      openItemId: target.itemId,
      openView: target.view,
      repositoryId: target.repositoryId,
      repositoryLabel: 'Repository',
      target: 'Repository',
    })
    // No itemId in the URL: the deep link would reopen the details view.
    void navigate({
      search: { repositoryId: target.repositoryId },
      to: '/folders',
    })
  }

  /** Open one request, the way a notification does: a numeric id in the URL
   * (?processId=1234) comes back as a number and the route drops it. */
  const openRequest = (workflowId: string, instanceId: string) => {
    const requests = requestStore.getState()
    if (requests.selectedItem) requests.closeRequest()
    requests.setPendingDeepLink({
      processId: String(instanceId),
      tab: 'Details',
      workflowId: String(workflowId),
    })
    void navigate({ to: '/requests' })
  }

  const openResultCard = (card: AskAiCard) => {
    if (!isCardNavigable(card)) return
    if (isMaximized) toggleMaximize(pathname)

    const type = String(card.type || '')
      .trim()
      .toLowerCase()
    const formId = pickCardIdValue(card.id, 'formId', 'masterFormId')
    const formEntryId = pickCardIdValue(card.id, 'formEntryId')
    const itemId = pickCardIdValue(card.id, 'itemId', 'documentId')
    const repositoryId = pickCardIdValue(card.id, 'repositoryId', 'repoId')
    const repositoryName = pickCardIdValue(card.id, 'repositoryName')
    const workflowId = pickCardIdValue(card.id, 'workflowId')
    const instanceId = pickCardIdValue(card.id, 'instanceId')
    const searchText = getCardBodyText(card) || String(card.title || '').trim()

    // Forms → open entry + seed table search with matched value
    if (type === 'form' || type.includes('master') || formId) {
      if (!formId) return
      void navigate({
        params: { formId },
        search: {
          ...(formEntryId ? { entryId: formEntryId } : {}),
          ...(searchText ? { search: searchText } : {}),
        },
        to: '/forms/$formId/entries',
      })
      return
    }

    // Tickets / requests → requests deep-link
    if (type === 'ticket' || type === 'request') {
      if (workflowId && instanceId) {
        openRequest(workflowId, instanceId)
      } else {
        void navigate({ to: '/requests' })
      }
      return
    }

    // Repository from a catalog list → open it in Folders
    if (type === 'repository') {
      void navigate({ search: { repositoryId }, to: '/folders' })
      return
    }

    // Workflow from a catalog list → that workflow's requests
    if (type === 'workflow') {
      void navigate({ search: { workflowId }, to: '/requests' })
      return
    }

    // Documents / files → open in folders (same path as Global Search)
    setPending({
      ephemeral: true,
      fileSearch: String(card.title || '').trim() || searchText || undefined,
      filters: {},
      openItemId: itemId || undefined,
      repositoryId: repositoryId || undefined,
      repositoryLabel: repositoryName || 'Repository',
      target: 'Repository',
    })
    void navigate({
      search: {
        ...(repositoryId ? { repositoryId } : {}),
        ...(itemId ? { itemId } : {}),
      },
      to: '/folders',
    })
  }

  const openResultGroup = (
    groupType: string,
    groupId: string,
    groupName: string,
    msg: Message,
  ) => {
    if (isMaximized) toggleMaximize(pathname)

    const type = groupType.toLowerCase()
    const browse = msg.browseRequest
    const { fileSearch, filters } = browseFilterByToUiFiltersAndSearch(
      browse?.filterBy,
      browse?.contentSearchValue,
    )

    if (type === 'form' || type.includes('master')) {
      if (!groupId) return
      void navigate({
        params: { formId: groupId },
        search: {
          ...(fileSearch ? { search: fileSearch } : {}),
        },
        to: '/forms/$formId/entries',
      })
      return
    }

    if (type === 'ticket' || type === 'request' || type === 'workflow') {
      setPending({
        ephemeral: true,
        filters,
        target: 'Workflow',
        workflowId: groupId || undefined,
      })
      if (groupId) {
        void navigate({
          search: { workflowId: groupId },
          to: '/requests',
        })
      } else {
        void navigate({ to: '/requests' })
      }
      return
    }

    if (type === 'document' || type === 'file' || type === 'repository') {
      setPending({
        ephemeral: true,
        fileSearch: fileSearch || undefined,
        filters,
        repositoryId: groupId || undefined,
        repositoryLabel: groupName || 'Repository',
        target: 'Repository',
      })
      void navigate({
        search: { ...(groupId ? { repositoryId: groupId } : {}) },
        to: '/folders',
      })
    }
  }

  const setPendingStatus = (
    messageId: string,
    status: PendingAction['status'],
  ) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId && m.pendingAction
          ? { ...m, pendingAction: { ...m.pendingAction, status } }
          : m,
      ),
    )
  }

  const confirmPendingAction = async (messageId: string) => {
    const pending = messages.find((m) => m.id === messageId)?.pendingAction
    if (pending) await runPendingAction(messageId, pending)
  }

  /** Run a drafted action: after Confirm, or straight away in Auto mode. */
  const runPendingAction = async (
    messageId: string,
    pending: PendingAction,
  ) => {
    const sessionId = chatSessionIdRef.current
    if (pending.status !== 'pending' || !sessionId) return
    setPendingStatus(messageId, 'confirming')
    const outcome = await confirmChatbotAction(pending.actionId, sessionId)
    setPendingStatus(messageId, outcome.ok ? 'done' : 'failed')
    setMessages((prev) => [...prev, buildActionResultMessage(pending, outcome)])
    // An uploaded file opens straight on its AI Summary screen.
    const uploaded = outcome.result || {}
    const uploadedItemId = pickResultValue(uploaded, 'itemId', 'ItemId')
    const uploadedRepoId = pickResultValue(uploaded, 'repositoryId')
    if (
      outcome.ok &&
      pending.tool === 'chatbot_upload_repository_file' &&
      uploadedItemId &&
      uploadedRepoId
    ) {
      openAgentView({
        itemId: uploadedItemId,
        itemName:
          pickResultValue(uploaded, 'fileName', 'FileName') || undefined,
        repositoryId: uploadedRepoId,
        view: 'aiSummary',
      })
    }
    // A started workflow opens its new ticket, so the result is visible.
    const ticketInstanceId = pickResultValue(
      uploaded,
      'instanceId',
      'InstanceId',
    )
    const ticketWorkflowId = pickResultValue(
      uploaded,
      'workflowId',
      'WorkflowId',
    )
    if (
      outcome.ok &&
      (pending.tool === 'chatbot_start_workflow' ||
        pending.tool === 'chatbot_start_ticket_with_attachments') &&
      ticketInstanceId &&
      ticketWorkflowId
    ) {
      openAgentView({
        instanceId: ticketInstanceId,
        view: 'ticket',
        workflowId: ticketWorkflowId,
      })
    }
  }

  const pickAttachment = (file: File | undefined) => {
    if (!file) return
    if (file.size > MAX_ATTACHMENT_BYTES) {
      setAttachedFile(null)
      setAttachError('That file is larger than 10 MB.')
      return
    }
    setAttachError('')
    setAttachedFile(file)
  }

  const sendMessage = async (
    value?: string,
    options?: {
      clientEvent?: string
      /** No user bubble: an event from a screen the chat opened. */
      hidden?: boolean
      reportDraft?: Record<string, unknown>
    },
  ) => {
    const typed = (value ?? input).trim()
    // Only a file, no words: send it anyway; the chat asks what to do with it.
    const fileOnly = !typed && !options?.hidden && Boolean(attachedFile)
    const text = fileOnly ? ATTACHED_ONLY_TEXT : typed
    if (!text || busy) return
    if (credits <= 0) return
    const hidden = Boolean(options?.hidden)

    const lowerText = text.toLowerCase()
    if (
      lowerText === 'initiate workflow' ||
      lowerText === 'show my pending requests'
    ) {
      setInitialWorkflowAction(text)
      setIsWorkflowMode(true)
      setInput('')
      setView('chat')
      return
    }

    const isSearchDocuments =
      lowerText === 'search my documents' ||
      lowerText === 'find open documents and requests'

    const fileToSend = hidden ? null : attachedFile
    // Kept for the upload screens, which need the File itself.
    if (fileToSend) useChatUploadStore.getState().setFiles([fileToSend])
    if (!hidden) {
      setAttachedFile(null)
      setAttachError('')
    }

    const userMessage: Message = {
      id: uid(),
      role: 'user',
      text: fileToSend
        ? fileOnly
          ? `📎 ${fileToSend.name}`
          : `${text}\n📎 ${fileToSend.name}`
        : text,
    }
    const baseMessages = [
      ...messages.filter((m) => m.role !== 'status'),
      ...(hidden ? [] : [userMessage]),
    ]

    setMessages(baseMessages)
    if (!hidden) setInput('')
    setBusy(true)
    setView('chat')

    const chatSessionId = currentHistoryId || chatSessionIdRef.current || uid()
    chatSessionIdRef.current = chatSessionId

    try {
      const uploadFile: AskAiUploadFile | undefined = fileToSend
        ? {
            contentBase64: await readFileAsBase64(fileToSend),
            contentType: fileToSend.type || 'application/octet-stream',
            fileName: fileToSend.name,
          }
        : undefined
      const controller = new AbortController()
      requestAbortRef.current = controller
      // Keep loading (border loop) for at least 4s so answers are not instant
      const answer = await Promise.all([
        fetchAskAIAnswer(text, resolvedPageContext, chatSessionId, uploadFile, {
          clientEvent: options?.clientEvent,
          // While the chat guides a report, the bot needs the builder's current draft.
          reportDraft:
            options?.reportDraft ??
            (useChatReportStore.getState().active
              ? buildReportDraftSnapshot()
              : undefined),
          runMode: useChatModeStore.getState().mode,
          signal: controller.signal,
        }),
        new Promise<void>((resolve) => {
          // Steps from a screen the chat opened answer at once; typed questions get a short beat.
          window.setTimeout(resolve, hidden ? 0 : 1500)
        }),
      ]).then(([result]) => result)

      // Esc pressed while thinking: drop this answer, like Claude's "Interrupted".
      if (controller.signal.aborted) {
        const interrupted = 'Interrupted. What should I do instead?'
        setMessages([
          ...baseMessages,
          {
            blocks: [{ text: interrupted, type: 'paragraph' }],
            id: uid(),
            isTyping: false,
            revealExtras: true,
            role: 'ai',
            text: interrupted,
          },
        ])
        return
      }

      const blocks = Array.isArray(answer.text?.blocks)
        ? answer.text.blocks
        : []
      let replyText =
        paragraphTextFromBlocks(blocks) ||
        'I found matching documents based on your search.'

      if (isSearchDocuments && blocks.length === 0) {
        replyText =
          'What document, folder, or keyword would you like to search for?'
      }

      const ctaMode = resolveCtaMode(
        answer,
        pathname,
        resolvedPageContext.specificId,
      )
      const aiMessage: Message = {
        actionContext: answer.actionContext,
        actionTo: answer.actionTo,
        blocks,
        browseRequest: answer.action?.browse_request,
        ctaMode,
        id: uid(),
        isTyping: true,
        pendingAction: answer.pendingAction
          ? { ...answer.pendingAction, status: 'pending' }
          : undefined,
        revealExtras: false,
        role: 'ai',
        text: replyText,
      }
      const finalMessages = [...baseMessages, aiMessage]

      // One user message = one AI credit.
      const creditsUsed = 1
      const nextCredits = Math.max(0, credits - creditsUsed)

      setMessages(finalMessages)
      saveHistory(finalMessages, creditsUsed, nextCredits)
      setCredits(nextCredits)
      // The user switched Manual / Auto by typing ("just do it"): the switch follows.
      if (
        answer.runMode &&
        answer.runMode !== useChatModeStore.getState().mode
      ) {
        useChatModeStore.getState().setMode(answer.runMode)
      }
      // Auto mode: the bot asked to run the drafted action without the Confirm click.
      if (
        answer.autoConfirm &&
        aiMessage.pendingAction &&
        useChatModeStore.getState().mode === 'auto'
      ) {
        void runPendingAction(aiMessage.id, aiMessage.pendingAction)
      }
      if (answer.openView) openAgentView(answer.openView)
      if (answer.uploadCommand) {
        useChatUploadStore.getState().sendCommand(answer.uploadCommand)
        if (
          answer.uploadCommand.type !== 'cancel' &&
          answer.uploadCommand.type !== 'set_fields'
        ) {
          armWatchdog('That step', pathname)
        } else if (answer.uploadCommand.type === 'cancel') {
          clearWatchdog()
        }
      }
      if (answer.dashboardCommand) {
        const dashboard = useDashboardStore.getState()
        dashboard.sendChatCommand(answer.dashboardCommand)
        const type = answer.dashboardCommand.type
        if (type === 'cancel') {
          dashboard.setChatGuided(false)
          clearWatchdog()
        } else if (
          type === 'apply' ||
          type === 'save' ||
          type === 'regenerate'
        ) {
          const label =
            type === 'save'
              ? 'Saving the dashboard'
              : type === 'apply'
                ? 'The dashboard preview'
                : 'The dashboard suggestions'
          armWatchdog(label, '/', 2 * WATCHDOG_MS)
        }
        if (pathname !== '/') void navigate({ to: '/' })
      }
      if (answer.reportBuilder) {
        applyChatReportInstruction(answer.reportBuilder, (step) => {
          // Always land on the Report Builder, also when Settings is already open.
          void openReportBuilder(navigate, step)
        })
      }
    } catch {
      // Still respect the minimum wait feel on fallback
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, 1200)
      })
      const replyText = isSearchDocuments
        ? 'What document, folder, or keyword would you like to search for?'
        : "I couldn't find any matching documents or records for your query. Try searching with different keywords or asking in another way."

      setMessages([
        ...baseMessages,
        {
          id: uid(),
          isTyping: true,
          revealExtras: false,
          role: 'ai',
          text: replyText,
        },
      ])
    } finally {
      requestAbortRef.current = null
      setBusy(false)
    }
  }

  // The Report Builder finished a step the chat is waiting for: let the chat answer it.
  const chatReportEvent = useChatReportStore((state) => state.event)
  useEffect(() => {
    if (!chatReportEvent) return
    clearWatchdog()
    if (busy) return
    useChatReportStore.getState().clearEvent()
    void sendMessage(CHAT_REPORT_EVENT_TEXT[chatReportEvent.name], {
      clientEvent: chatReportEvent.name,
      hidden: true,
      reportDraft: chatReportEvent.draft ?? buildReportDraftSnapshot(),
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatReportEvent, busy])

  function clearWatchdog() {
    if (watchdogRef.current?.timer)
      window.clearTimeout(watchdogRef.current.timer)
    watchdogRef.current = null
  }

  function armWatchdog(label: string, path: string, ms = WATCHDOG_MS) {
    clearWatchdog()
    const timer = window.setTimeout(() => {
      if (watchdogRef.current) watchdogRef.current.timer = 0
      const text = `${label} is taking longer than usual. It's still running on the screen, and nothing is lost.`
      setMessages((prev) => [
        ...prev,
        {
          blocks: [
            { text, type: 'paragraph' },
            {
              items: WATCHDOG_CHOICES.map((choice) => ({ label: choice })),
              type: 'choices',
            },
          ],
          id: uid(),
          isTyping: false,
          revealExtras: true,
          role: 'ai',
          text,
        },
      ])
    }, ms)
    watchdogRef.current = { label, path, timer }
  }

  /** Buttons: the watchdog's own choices act here; every other choice is sent as a message. */
  const handleChoice = (label: string) => {
    if (label === 'Keep waiting') {
      const current = watchdogRef.current
      armWatchdog(current?.label || 'That step', current?.path || pathname)
      const text = "Okay, I'll keep waiting and tell you as soon as it's done."
      setMessages((prev) => [
        ...prev,
        {
          blocks: [{ text, type: 'paragraph' }],
          id: uid(),
          isTyping: false,
          revealExtras: true,
          role: 'ai',
          text,
        },
      ])
      return
    }
    // The "taking longer" notice's own button. Only while that notice is waiting;
    // otherwise the label is sent to the bot like any other button.
    if (label === 'Open the screen' && watchdogRef.current?.path) {
      const path = watchdogRef.current.path
      if (!pathname.startsWith(path)) void navigate({ to: path })
      return
    }
    if (label === 'Stop') {
      clearWatchdog()
      useChatUploadStore.getState().sendCommand({ type: 'cancel' })
      useDashboardStore.getState().setChatGuided(false)
      useChatReportStore.getState().setActive(false)
      void sendMessage('Cancel')
      return
    }
    void sendMessage(label)
  }

  // A yes/no question waiting for an answer: the last message is the bot's, with a confirm block.
  const pendingConfirm = useMemo(() => {
    const last = [...messages].reverse().find((m) => m.role !== 'status')
    if (!last || last.role !== 'ai') return null
    const block = (last.blocks ?? []).find(
      (b): b is Extract<TextBlock, { type: 'choices' }> =>
        b.type === 'choices' &&
        b.kind === 'confirm' &&
        (b.items?.length ?? 0) === 2,
    )
    if (!block?.items) return null
    const asked = (last.text || '')
      .split(/(?<=[.?!])\s+/)
      .reverse()
      .find((sentence) => sentence.trim().endsWith('?'))
    return {
      id: last.id,
      items: block.items,
      question:
        asked?.trim() ||
        `Do you want to ${block.items[0].label.toLowerCase()} it?`,
    }
  }, [messages])

  const shellStyle = useMemo(
    () =>
      ({
        '--bg': 'var(--surface, #ffffff)',
        '--bg2': 'var(--surface-muted, #f7f7f8)',
        '--bg3': 'var(--primary-2, #f3e8ff)',
        '--border': 'var(--border-default, #e5e5e5)',
        '--border2': 'var(--border-strong, #d4d4d4)',
        '--green': 'var(--green-9, #30a46c)',
        '--green-bg': 'var(--green-3, #e6f6ed)',
        '--purple': 'var(--primary-9, #7c3aed)',
        '--purple-light': 'var(--primary-3, #f3e8ff)',
        '--spark1': 'var(--primary-8, #8b5cf6)',
        '--teal': 'var(--secondary-9, #0d9488)',
        '--text1': 'var(--text-primary, #171717)',
        '--text2': 'var(--text-secondary, #525252)',
        '--text3': 'var(--text-muted, #a3a3a3)',
      }) as CSSProperties,
    [],
  )

  return (
    <>
      {hasOpenedOnce ? (
        <motion.aside
          animate={{ opacity: isOpen ? 1 : 0, x: isOpen ? 0 : 28 }}
          aria-hidden={!isOpen}
          initial={false}
          style={shellStyle}
          transition={{ duration: 0.18, ease: 'easeOut' }}
          className={`fixed right-0 bottom-0 z-[9999] flex flex-col overflow-hidden bg-[var(--bg)] font-['Inter',system-ui,sans-serif] ${
            isMaximized
              ? 'top-[56px] left-0 w-auto max-w-none border-l border-[var(--border)] xl:left-[56px]'
              : 'top-0 w-[420px] max-w-[calc(100vw-16px)] border-l border-[var(--border)] shadow-[-8px_0_24px_rgba(0,0,0,.06)]'
          } ${isOpen ? '' : 'pointer-events-none invisible'}`}
        >
          <div className='flex shrink-0 items-center gap-2 border-b border-[var(--border)] px-4 pt-3.5 pb-3'>
            {view === 'history' ? (
              <HeaderIconButton
                title='Back to chat'
                onClick={() => setView('chat')}
              >
                <UiIcon
                  className='text-[var(--text2)] group-hover:text-[var(--text1)]'
                  name='back'
                  size={18}
                />
              </HeaderIconButton>
            ) : (
              <div className='relative grid size-8 shrink-0 place-items-center'>
                {busy ? (
                  <SparkIconLoading className='size-[18px]' />
                ) : (
                  <AiBrandIcon
                    className='size-[18px]'
                    variant='outline-purple'
                  />
                )}
              </div>
            )}

            <div className='min-w-0 flex-1'>
              <div className='truncate text-[15px] font-semibold tracking-[-.2px] text-[var(--text1)]'>
                {view === 'history' ? 'Chat History' : 'AI Assistant'}
              </div>
            </div>

            <HeaderIconButton
              title={isMaximized ? 'Minimize' : 'Expand'}
              onClick={handleToggleMaximize}
            >
              <UiIcon
                className='text-[var(--text2)] group-hover:text-[var(--text1)]'
                name={isMaximized ? 'minimize' : 'maximize'}
                size={16}
              />
            </HeaderIconButton>

            {view === 'history' ? null : (
              <>
                <HeaderIconButton
                  disabled={!hasMessages && !busy && !isWorkflowMode}
                  title='New chat'
                  onClick={clearChat}
                >
                  <UiIcon
                    className='text-[var(--text2)] group-hover:text-[var(--text1)]'
                    name='add'
                    size={16}
                  />
                </HeaderIconButton>
                <HeaderIconButton title='Chat history' onClick={openHistory}>
                  <UiIcon
                    className='text-[var(--text2)] group-hover:text-[var(--text1)]'
                    name='history'
                    size={16}
                  />
                </HeaderIconButton>
              </>
            )}

            <HeaderIconButton title='Close' onClick={handleClose}>
              <UiIcon
                className='text-[var(--text2)] group-hover:text-[var(--text1)]'
                name='close'
                size={16}
              />
            </HeaderIconButton>
          </div>

          {view === 'history' ? (
            <div className='min-h-0 flex-1 overflow-y-auto scroll-smooth'>
              <HistoryView
                history={history}
                onClear={clearChat}
                onLoad={loadHistory}
              />
            </div>
          ) : isWorkflowMode ? (
            <div className='flex min-h-0 flex-1 flex-col'>
              <WorkflowChatPage
                initialAction={initialWorkflowAction}
                initialState={currentWorkflowHistoryData}
                isExpanded={isMaximized}
                embedded
                onSaveHistory={saveWorkflowHistory}
              />
            </div>
          ) : (
            <>
              <div className='min-h-0 flex-1 overflow-y-auto scroll-smooth'>
                {!hasMessages ? (
                  <WelcomeView />
                ) : (
                  <div className='pb-2'>
                    {messages.map((msg) => (
                      <Fragment key={msg.id}>
                        <ChatMessage
                          msg={msg}
                          onActionClick={() => applyAnswerAction(msg)}
                          onCardClick={openResultCard}
                          onGroupClick={(type, id, name) =>
                            openResultGroup(type, id, name, msg)
                          }
                          onRepoSelect={
                            // Every answer's buttons stay clickable (a notice that comes
                            // after a question must not switch its buttons off); they
                            // only pause while the bot is answering.
                            busy ? undefined : (name) => handleChoice(name)
                          }
                          onTypingComplete={() => finishTyping(msg.id)}
                          onTypingProgress={() =>
                            bottomRef.current?.scrollIntoView({
                              behavior: 'auto',
                            })
                          }
                        />
                        {msg.pendingAction && !msg.isTyping && (
                          <ActionConfirmBar
                            action={msg.pendingAction}
                            onCancel={() =>
                              setPendingStatus(msg.id, 'cancelled')
                            }
                            onConfirm={() => void confirmPendingAction(msg.id)}
                          />
                        )}
                      </Fragment>
                    ))}
                    {busy && <CallingLoader />}
                    <div ref={bottomRef} />
                  </div>
                )}
              </div>

              {view === 'chat' && (
                <div className='relative shrink-0 border-t border-[var(--border)] bg-[var(--bg)] px-4 py-3.5'>
                  {pendingConfirm && !busy ? (
                    <ConfirmPanel
                      items={pendingConfirm.items}
                      key={pendingConfirm.id}
                      question={pendingConfirm.question}
                      onPick={(label) => handleChoice(label)}
                      onSendText={(text) => void sendMessage(text)}
                    />
                  ) : (
                    <div
                      className='flex items-stretch rounded-[14px] border border-[var(--border2)] bg-[var(--bg2)] p-2 transition-all focus-within:border-[var(--purple)] focus-within:shadow-[0_0_0_3px_rgba(131,0,230,.07)]'
                      onClick={() => textareaRef.current?.focus()}
                    >
                      {/* Text input area - takes up the entire space to the left of the right action column */}
                      <div className='flex min-w-0 flex-1 flex-col'>
                        {(attachedFile || attachError) && (
                          <div className='mb-1 flex items-center gap-1.5 px-2 text-[12px]'>
                            {attachedFile ? (
                              <span className='inline-flex max-w-full items-center gap-1.5 rounded-lg border border-[var(--border2)] bg-[var(--bg)] px-2 py-1 text-[var(--text1)]'>
                                <Paperclip
                                  className='size-3.5 shrink-0 text-[var(--text2)]'
                                  strokeWidth={2}
                                />
                                <span className='truncate'>
                                  {attachedFile.name}
                                </span>
                                <button
                                  aria-label='Remove attachment'
                                  className='grid size-4 place-items-center rounded text-[var(--text3)] transition hover:text-[var(--purple)]'
                                  type='button'
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    setAttachedFile(null)
                                  }}
                                >
                                  <X className='size-3' strokeWidth={2.2} />
                                </button>
                              </span>
                            ) : (
                              <span className='text-[var(--text3)]'>
                                {attachError}
                              </span>
                            )}
                          </div>
                        )}
                        <textarea
                          className='max-h-[140px] min-h-[72px] w-full resize-none bg-transparent px-2 py-1 text-[13.5px] leading-[1.5] text-[var(--text1)] outline-none placeholder:text-[var(--text3)]'
                          placeholder='Ask me anything about your documents or requests...'
                          ref={textareaRef}
                          rows={2}
                          value={input}
                          onChange={(e) => setInput(e.target.value)}
                          onKeyDown={(e) => {
                            // Shift+Tab switches Manual / Auto, like Claude.
                            if (e.key === 'Tab' && e.shiftKey) {
                              e.preventDefault()
                              setRunMode(runMode === 'auto' ? 'manual' : 'auto')
                              return
                            }
                            if (e.key === 'Enter' && !e.shiftKey) {
                              e.preventDefault()
                              sendMessage()
                            }
                          }}
                        />
                        {/* Mode button next to Send, like Claude's (opens the Modes menu). */}
                        <div
                          className='mt-1 flex justify-end'
                          onClick={(e) => e.stopPropagation()}
                        >
                          <ModeMenu mode={runMode} onChange={setRunMode} />
                        </div>
                      </div>

                      {/* Right column: top allocated for plus action, down allocated for post action */}
                      <div
                        className='flex shrink-0 flex-col items-center justify-between gap-2 self-stretch pl-1.5'
                        onClick={(e) => e.stopPropagation()}
                      >
                        {/* Top: Plus Action */}
                        <input
                          className='hidden'
                          ref={fileInputRef}
                          type='file'
                          onChange={(e) => {
                            pickAttachment(e.target.files?.[0])
                            e.target.value = ''
                          }}
                        />
                        <div className='relative' ref={actionsMenuRef}>
                          <Tooltip
                            content='Actions'
                            disabled={isActionsMenuOpen}
                            position='left'
                          >
                            <button
                              aria-expanded={isActionsMenuOpen}
                              aria-label='Open actions menu'
                              type='button'
                              className={`grid size-8 place-items-center rounded-[9px] border transition-all duration-150 ${
                                isActionsMenuOpen
                                  ? 'border-[var(--spark1)] bg-[var(--purple-light)] text-[var(--purple)] shadow-xs'
                                  : 'border-[var(--border2)] bg-[var(--bg)] text-[var(--text2)] shadow-2xs hover:border-[var(--spark1)] hover:bg-[var(--purple-light)] hover:text-[var(--purple)] active:scale-95'
                              }`}
                              onClick={() =>
                                setIsActionsMenuOpen((prev) => !prev)
                              }
                            >
                              <Plus
                                strokeWidth={2.2}
                                className={`size-4 transition-transform duration-200 ${
                                  isActionsMenuOpen ? 'rotate-45' : ''
                                }`}
                              />
                            </button>
                          </Tooltip>

                          <AnimatePresence>
                            {isActionsMenuOpen && (
                              <motion.div
                                animate={{ opacity: 1, scale: 1, y: 0 }}
                                className='absolute right-0 bottom-full z-30 mb-2 w-56 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg)] p-1.5 shadow-xl shadow-black/10'
                                exit={{ opacity: 0, scale: 0.96, y: 4 }}
                                initial={{ opacity: 0, scale: 0.96, y: 4 }}
                                transition={{ duration: 0.15, ease: 'easeOut' }}
                              >
                                <div className='flex flex-col gap-0.5'>
                                  <button
                                    className='group flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] font-medium text-[var(--text1)] transition-colors hover:bg-[var(--purple-light)] hover:text-[var(--purple)]'
                                    type='button'
                                    onClick={() => {
                                      setIsActionsMenuOpen(false)
                                      fileInputRef.current?.click()
                                    }}
                                  >
                                    <Paperclip
                                      className='size-4 shrink-0 text-[var(--text2)] transition-colors group-hover:text-[var(--purple)]'
                                      strokeWidth={1.8}
                                    />
                                    <span className='truncate'>
                                      Attach a file
                                    </span>
                                  </button>
                                  {suggestions.map((item) => {
                                    const IconComp = item.icon
                                    return (
                                      <button
                                        className='group flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] font-medium text-[var(--text1)] transition-colors hover:bg-[var(--purple-light)] hover:text-[var(--purple)]'
                                        key={item.label}
                                        type='button'
                                        onClick={() => {
                                          setIsActionsMenuOpen(false)
                                          sendMessage(item.query)
                                        }}
                                      >
                                        <IconComp
                                          className='size-4 shrink-0 text-[var(--text2)] transition-colors group-hover:text-[var(--purple)]'
                                          strokeWidth={1.8}
                                        />
                                        <span className='truncate'>
                                          {item.label}
                                        </span>
                                      </button>
                                    )
                                  })}
                                </div>
                              </motion.div>
                            )}
                          </AnimatePresence>
                        </div>

                        {/* Down: Post Action. While the bot works it becomes Stop, like Claude. */}
                        {busy ? (
                          <button
                            aria-label='Stop'
                            className='grid size-8 place-items-center rounded-[9px] border border-[var(--spark1)] bg-[var(--spark1)] text-white shadow-xs transition hover:opacity-90 active:scale-95'
                            title='Stop (Esc)'
                            type='button'
                            onClick={() => requestAbortRef.current?.abort()}
                          >
                            <Square
                              className='size-3 fill-current'
                              strokeWidth={2.5}
                            />
                          </button>
                        ) : (
                          <button
                            disabled={!canSend}
                            title='Send'
                            type='button'
                            className={`grid size-8 place-items-center rounded-[9px] border transition ${
                              canSend
                                ? 'border-[var(--spark1)] bg-[var(--spark1)] text-white shadow-xs hover:opacity-90 active:scale-95'
                                : 'border-[var(--border2)] bg-[var(--bg3)] text-[var(--text3)] opacity-70'
                            }`}
                            onClick={() => sendMessage()}
                          >
                            <UiIcon
                              className='size-4'
                              name='mingcute:send-plane-line'
                            />
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                  <AiDisclaimer className='mt-2' />
                </div>
              )}
            </>
          )}
        </motion.aside>
      ) : null}
    </>
  )
}

const WelcomeView = () => (
  <div className='px-5 pt-6 pb-4'>
    <div className='mb-4 text-[var(--gray-7)]'>
      <Bot size={36} strokeWidth={1.75} />
    </div>
    <h2 className='mb-1.5 text-[18px] font-semibold tracking-[-.2px] text-[var(--text1)]'>
      How can I help you today?
    </h2>
    <p className='text-[13.5px] leading-[1.5] text-[var(--text2)]'>
      Submit requests, track progress, and find documents — all in one place.
    </p>
  </div>
)

const HistoryView = ({
  history,
  onClear,
  onLoad,
}: {
  history: HistoryItem[]
  onClear: () => void
  onLoad: (item: HistoryItem) => void
}) => (
  <div className='px-4 py-4'>
    {history.length === 0 ? (
      <div className='flex h-[calc(100vh-110px)] flex-col items-center justify-center text-center'>
        <div className='mb-4 text-[var(--text2)]'>
          <Bot size={28} strokeWidth={1.75} />
        </div>
        <div className='text-[15px] font-semibold text-[var(--text1)]'>
          No chat history yet
        </div>
        <p className='mt-1 max-w-[300px] text-[12.5px] leading-5 text-[var(--text2)]'>
          Start an AI conversation. Completed searches will appear here.
        </p>
        <button
          className='mt-4 rounded-lg bg-[var(--spark1)] px-4 py-2 text-xs font-semibold text-white'
          type='button'
          onClick={onClear}
        >
          Back to chat
        </button>
      </div>
    ) : (
      <div className='space-y-2'>
        <div className='mb-3 text-[12px] font-semibold tracking-[.4px] text-[var(--text3)] uppercase'>
          Recent conversations
        </div>
        {history.map((item) => (
          <button
            className='w-full rounded-[14px] border border-[var(--border)] bg-[var(--bg)] p-3 text-left transition hover:border-[var(--purple)] hover:bg-[var(--purple-light)]'
            key={item.id}
            type='button'
            onClick={() => onLoad(item)}
          >
            <div className='mb-1 flex items-center gap-2'>
              <UiIcon
                name={item.isWorkflow ? 'bot' : 'history'}
                size={15}
                className={
                  item.isWorkflow
                    ? 'text-[var(--primary-main)]'
                    : 'text-[var(--purple)]'
                }
              />
              <span className='min-w-0 flex-1 truncate text-[13px] font-semibold text-[var(--text1)]'>
                {item.title}
              </span>
            </div>
            <div className='line-clamp-2 text-[12px] leading-5 text-[var(--text2)]'>
              {item.subtitle}
            </div>
            <div className='mt-3 flex items-center justify-between gap-2'>
              <div className='text-[10.5px] text-[var(--text3)]'>
                {item.createdAt}
              </div>
              <div className='flex shrink-0 items-center gap-1 rounded-full border border-[var(--primary-4)] bg-[var(--primary-3)] px-2 py-1 text-[10.5px] font-semibold text-[var(--spark1)]'>
                <UiIcon className='size-3' name='mingcute:lightning-line' />
                {item.creditsUsed} credit{item.creditsUsed > 1 ? 's' : ''} used
              </div>
            </div>
            <div className='mt-1 text-[10.5px] text-[var(--text3)]'>
              {item.creditsRemaining} credits remaining after this chat
            </div>
          </button>
        ))}
      </div>
    )}
  </div>
)

const ChatMessage = ({
  msg,
  onActionClick,
  onCardClick,
  onGroupClick,
  onRepoSelect,
  onTypingComplete,
  onTypingProgress,
}: {
  msg: Message
  onActionClick?: () => void
  onCardClick?: (card: AskAiCard) => void
  onGroupClick?: (groupType: string, groupId: string, groupName: string) => void
  onRepoSelect?: (name: string) => void
  onTypingComplete?: () => void
  onTypingProgress?: () => void
}) => {
  if (msg.role === 'status') {
    return <CallingLoader />
  }

  if (msg.role === 'user') {
    return (
      <motion.div
        animate={{ opacity: 1, y: 0 }}
        className='px-[18px] py-3'
        initial={{ opacity: 0, y: 8 }}
        transition={{ duration: 0.22 }}
      >
        <div className='flex justify-end'>
          <div className='max-w-[88%] rounded-[16px_4px_16px_16px] bg-[var(--purple-light)] px-3.5 py-2 text-[13.5px] leading-[1.55] text-[var(--text1)]'>
            {msg.text}
          </div>
        </div>
      </motion.div>
    )
  }

  const blocks = Array.isArray(msg.blocks) ? msg.blocks : []
  const paragraphs = msg.text.split('\n').filter(Boolean)
  const showExtras = Boolean(msg.revealExtras)
  const richBlocks = blocks.filter((b) => b.type !== 'paragraph')
  const hasCards = blocks.some(
    (b) => b.type === 'card' || (b.type === 'cards' && b.items?.length),
  )

  return (
    <motion.div
      animate={{ opacity: 1, y: 0 }}
      className='px-[18px] py-2.5'
      initial={{ opacity: 0, y: 8 }}
      transition={{ duration: 0.22 }}
    >
      <div className='flex items-start gap-3'>
        <div className='mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--purple-light)] text-[var(--purple)] shadow-xs'>
          <Bot size={18} strokeWidth={1.75} />
        </div>
        <div className='min-w-0 flex-1 rounded-2xl rounded-tl-sm border border-[var(--border)] bg-[var(--bg2)] px-4 py-3 text-[13.5px] leading-relaxed text-[var(--text1)] shadow-xs'>
          {msg.isTyping ? (
            <p className='whitespace-pre-wrap'>
              <TypewriterReply
                text={stripTags(msg.text)}
                onComplete={onTypingComplete}
                onProgress={onTypingProgress}
              />
            </p>
          ) : (
            paragraphs.map((p, i) => (
              <p
                className={i < paragraphs.length - 1 ? 'mb-2.5' : ''}
                key={`${p}-${i}`}
              >
                <RichText text={p} />
              </p>
            ))
          )}

          {showExtras && richBlocks.length > 0 && (
            <div className='mt-3 border-t border-[var(--border)] pt-3'>
              <StaggeredCards
                items={richBlocks.map((block, index) => (
                  <AnswerBlock
                    block={block}
                    ctaMode={msg.ctaMode}
                    hasCards={hasCards}
                    key={`${block.type}-${index}`}
                    onActionClick={onActionClick}
                    onCardClick={onCardClick}
                    onGroupClick={onGroupClick}
                    onRepoSelect={onRepoSelect}
                  />
                ))}
                onProgress={onTypingProgress}
              />
            </div>
          )}
        </div>
      </div>
    </motion.div>
  )
}

const AnswerCardGroup = ({
  actionLabel,
  canApply,
  group,
  isApply,
  onCardClick,
  onGroupClick,
  onRepoSelect,
}: {
  actionLabel: string
  canApply: boolean
  group: { cards: AskAiCard[]; id: string; name: string; type: string }
  isApply: boolean
  onCardClick?: (card: AskAiCard) => void
  onGroupClick?: (groupType: string, groupId: string, groupName: string) => void
  onRepoSelect?: (name: string) => void
}) => {
  const [isExpanded, setIsExpanded] = useState(true)
  const [limit, setLimit] = useState(3)
  const isRestricted = useGeoStore((state) => state.isRestricted)

  const iconName =
    group.type === 'form' || group.type.includes('master')
      ? 'fileText'
      : group.type === 'ticket' || group.type === 'request'
        ? 'workflow'
        : 'folder'

  return (
    <div className='overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg)] transition-colors'>
      <div
        role='button'
        tabIndex={0}
        className={`group flex w-full cursor-pointer items-center justify-between px-4 py-4 focus-visible:outline-none ${
          isExpanded ? 'border-b border-[var(--border)]' : ''
        }`}
        onClick={() => setIsExpanded(!isExpanded)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            setIsExpanded(!isExpanded)
          }
        }}
      >
        <div className='flex min-w-0 flex-1 items-center gap-2 pr-2'>
          <UiIcon
            className='shrink-0 text-[var(--purple)]'
            name={iconName}
            size={15}
          />
          <span className='truncate text-[11.5px] font-bold tracking-[.4px] text-[var(--text1)] uppercase group-hover:whitespace-normal'>
            {group.type === 'workflow'
              ? group.name
              : `${group.name} (${group.cards?.length || 0})`}
          </span>
        </div>

        <div className='flex shrink-0 items-center gap-2'>
          {canApply && !isRestricted && (
            <Tooltip content={actionLabel} position='top'>
              <button
                className='grid place-items-center text-[var(--secondary-7)] transition-colors hover:text-[var(--primary-9)] focus-visible:outline-none'
                type='button'
                onClick={(e) => {
                  e.stopPropagation()
                  onGroupClick?.(group.type, group.id, group.name)
                }}
              >
                {isApply ? (
                  <Filter className='size-4' strokeWidth={2} />
                ) : (
                  <Menu className='size-4' strokeWidth={2} />
                )}
              </button>
            </Tooltip>
          )}
          <ChevronDown
            className={`size-4 text-[var(--text2)] transition-transform duration-200 ${
              isExpanded ? 'rotate-180' : ''
            }`}
          />
        </div>
      </div>

      {isExpanded && (
        <div className='flex flex-col divide-y divide-[var(--border)]'>
          {group.cards.slice(0, limit).map((card, index) => (
            <div className='mt-2 mr-2 mb-2 ml-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] shadow-md'>
              <AnswerCard
                card={card}
                key={`${card.title || 'card'}-${index}`}
                nested
                onCardClick={onCardClick}
              />
            </div>
          ))}

          {(limit < group.cards.length || (canApply && !isRestricted)) && (
            <div className='flex items-center justify-between border-t border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[12px]'>
              <div>
                {limit < group.cards.length && (
                  <button
                    className='font-medium text-[var(--purple)] hover:underline focus-visible:outline-none'
                    type='button'
                    onClick={(e) => {
                      e.stopPropagation()
                      setLimit(limit + 2)
                    }}
                  >
                    View more
                  </button>
                )}
              </div>
              {canApply && !isRestricted && (
                <button
                  className='font-medium text-[var(--purple)] hover:underline focus-visible:outline-none'
                  type='button'
                  onClick={(e) => {
                    e.stopPropagation()
                    onGroupClick?.(group.type, group.id, group.name)
                  }}
                >
                  {actionLabel}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

const AnswerBlock = ({
  block,
  ctaMode,
  hasCards,
  onActionClick,
  onCardClick,
  onGroupClick,
  onRepoSelect,
}: {
  block: TextBlock
  ctaMode?: AskAiCtaMode | null
  hasCards?: boolean
  onActionClick?: () => void
  onCardClick?: (card: AskAiCard) => void
  onGroupClick?: (groupType: string, groupId: string, groupName: string) => void
  onRepoSelect?: (name: string) => void
}) => {
  const isMaximized = useAskAIStore((state: any) => state.isMaximized)

  if (block.type === 'repo_picker') {
    const items = block.items ?? []
    if (!items.length) return null
    return (
      <div className='mb-2.5 overflow-hidden rounded-[14px] border border-[var(--border)] bg-[var(--bg)]'>
        <div className='border-b border-[var(--border)] bg-[var(--bg2)] px-3 py-2 text-[10.5px] font-medium tracking-[.4px] text-[var(--text2)] uppercase'>
          {block.title || 'Choose a repository'}
        </div>
        <div className='flex flex-col divide-y divide-[var(--border)]'>
          {items.map((item, index) => (
            <button
              className='group flex w-full items-center justify-between px-3 py-2.5 text-left transition-colors hover:bg-[var(--purple-light)] focus-visible:ring-2 focus-visible:ring-[var(--purple)] focus-visible:outline-none focus-visible:ring-inset disabled:cursor-default disabled:opacity-45 disabled:hover:bg-transparent'
              disabled={!onRepoSelect}
              key={`${item.repositoryId}-${index}`}
              type='button'
              onClick={() => onRepoSelect?.(item.name)}
            >
              <div className='flex items-center gap-2 pr-2'>
                <UiIcon
                  className='shrink-0 text-[var(--purple)]'
                  name='folder'
                  size={15}
                />
                <span className='truncate text-[13px] font-semibold text-[var(--text1)] group-hover:text-[var(--purple)]'>
                  {item.name}
                </span>
              </div>
              <ExternalLink
                className='size-3.5 shrink-0 text-[var(--text3)] opacity-0 transition-all group-hover:translate-x-0.5 group-hover:text-[var(--purple)] group-hover:opacity-100'
                strokeWidth={2}
              />
            </button>
          ))}
        </div>
      </div>
    )
  }

  if (block.type === 'paragraph') {
    return (
      <p className='mb-2.5'>
        <RichText text={block.text} />
      </p>
    )
  }

  if (block.type === 'choices') {
    const items = block.items ?? []
    if (!items.length) return null
    // A yes/no question is asked by the panel in place of the chat box.
    if (block.kind === 'confirm' && items.length === 2) return null
    return (
      <div className='mb-2.5 flex flex-wrap gap-2'>
        {items.map((item) => (
          <button
            className='rounded-[10px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px] font-semibold text-[var(--purple)] transition-colors hover:bg-[var(--purple-light)] active:scale-[.98] disabled:cursor-default disabled:opacity-45 disabled:hover:bg-[var(--bg)] disabled:active:scale-100'
            disabled={!onRepoSelect}
            key={item.label}
            type='button'
            onClick={() => onRepoSelect?.(item.label)}
          >
            {item.label}
          </button>
        ))}
      </div>
    )
  }

  if (block.type === 'link') {
    // Only the EZOFIS Help Center: a reply can never turn this into another link.
    if (!isHelpCenterUrl(block.url)) return null
    return (
      <a
        className='mb-2.5 inline-flex items-center gap-1.5 rounded-[10px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px] font-semibold text-[var(--purple)] transition-colors hover:bg-[var(--purple-light)] active:scale-[.98]'
        href={block.url}
        rel='noopener noreferrer'
        target='_blank'
      >
        {block.label || 'Open Help Center'}
        <ExternalLink className='size-3.5' strokeWidth={2} />
      </a>
    )
  }

  if (block.type === 'bullets') {
    if (block.title === 'Filters Applied') return null
    const bulletItems = block.items ?? []
    if (!bulletItems.length) return null

    const isClickable = Boolean(onActionClick && ctaMode && !hasCards)
    const isApply = ctaMode === 'apply'
    const actionLabel = isApply ? 'Apply filter' : 'View all'

    const content = (
      <>
        <div className='flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg2)] px-3 py-2'>
          <div className='flex min-w-0 items-center gap-1.5 text-[10.5px] font-medium tracking-[.4px] text-[var(--text2)] uppercase'>
            <Filter className='size-3.5 shrink-0' strokeWidth={2} />
            <span className='truncate'>{block.title || 'Filters Applied'}</span>
          </div>
          {isClickable ? (
            isApply ? (
              <Filter
                className='size-3.5 shrink-0 text-[var(--purple)]'
                strokeWidth={2}
              />
            ) : (
              <ExternalLink
                className='size-3.5 shrink-0 text-[var(--purple)] transition group-hover:translate-x-0.5'
                strokeWidth={2}
              />
            )
          ) : null}
        </div>

        <div className='flex flex-wrap gap-1.5 px-3 py-2.5'>
          {bulletItems.map((item, index) => (
            <span
              className='inline-flex max-w-full items-center gap-1 rounded-full border border-[var(--primary-4)] bg-[var(--primary-2)] px-2.5 py-1 text-[12px] text-[var(--text1)]'
              key={`${item.label}-${item.value}-${index}`}
            >
              <span className='shrink-0 font-medium whitespace-nowrap text-[var(--text2)]'>
                {item.label}
              </span>
              <span className='shrink-0 text-[var(--text3)]'>:</span>
              <span className='min-w-0 truncate font-semibold text-[var(--spark1)]'>
                {item.value}
              </span>
            </span>
          ))}
        </div>

        {isClickable ? (
          <div className='flex items-center justify-between gap-2 border-t border-[var(--primary-4)] bg-[var(--primary-2)] px-3 py-2.5'>
            <div className='text-[12.5px] font-semibold text-[var(--purple)] underline-offset-2 group-hover:underline'>
              {actionLabel}
            </div>
            {isApply ? (
              <Filter
                className='size-4 shrink-0 text-[var(--purple)]'
                strokeWidth={2}
              />
            ) : (
              <ExternalLink
                className='size-4 shrink-0 text-[var(--purple)]'
                strokeWidth={2}
              />
            )}
          </div>
        ) : null}
      </>
    )

    if (isClickable) {
      return (
        <button
          className='group mb-2.5 w-full overflow-hidden rounded-[14px] border border-[var(--border)] bg-[var(--bg)] text-left transition hover:border-[var(--primary-7)] hover:shadow-[0_6px_18px_rgba(124,58,237,0.12)] focus-visible:ring-2 focus-visible:ring-[var(--primary-7)] focus-visible:outline-none'
          type='button'
          onClick={onActionClick}
        >
          {content}
        </button>
      )
    }

    return (
      <div className='mb-2.5 overflow-hidden rounded-[14px] border border-[var(--border)]'>
        {content}
      </div>
    )
  }

  if (block.type === 'card') {
    return <AnswerCard card={block} onCardClick={onCardClick} />
  }

  if (block.type === 'cards') {
    const cards = block.items ?? []
    if (!cards.length) return null

    const groups = new Map<
      string,
      { cards: AskAiCard[]; id: string; name: string; type: string }
    >()

    cards.forEach((card) => {
      const type = String(card.type || '')
        .trim()
        .toLowerCase()
      const formId = pickCardIdValue(card.id, 'formId', 'masterFormId')
      const workflowId = pickCardIdValue(card.id, 'workflowId')
      const repoId = pickCardIdValue(card.id, 'repositoryId', 'repoId')

      const formName = pickCardIdValue(card.id, 'formName', 'masterFormName')
      const workflowName = pickCardIdValue(card.id, 'workflowName')
      const repoName = pickCardIdValue(card.id, 'repositoryName', 'repoName')

      let gId = ''
      let gName = ''
      if (type === 'workflow') {
        // A link to a workflow (e.g. under a count), not a list of its requests.
        gId = workflowId
        gName = 'Workflow'
      } else if (type === 'form' || type.includes('master') || formId) {
        gId = formId
        gName = formName || 'Forms'
      } else if (type === 'ticket' || type === 'request' || workflowId) {
        gId = workflowId
        gName = workflowName || 'Requests'
      } else {
        gId = repoId
        gName = repoName || 'Documents'
      }

      const key = `${type}-${gId}`
      if (!groups.has(key)) {
        groups.set(key, { cards: [], id: gId, name: gName, type })
      }
      groups.get(key)!.cards.push(card)
    })

    const isApply = ctaMode === 'apply'
    const actionLabel = isApply ? 'Apply filter' : 'View all'

    return (
      <div className='flex flex-col'>
        {block.title && (
          <div className='mb-2.5 text-[10.5px] font-medium tracking-[.4px] text-[var(--text2)] uppercase'>
            {block.title}
          </div>
        )}
        <div
          className={
            isMaximized
              ? 'grid grid-cols-1 items-start gap-2.5 md:grid-cols-3'
              : 'flex flex-col gap-2.5'
          }
        >
          {Array.from(groups.values()).map((group) => {
            const hasMultiple = group.cards.length > 1
            const canApply = hasMultiple && Boolean(onGroupClick)

            return (
              <AnswerCardGroup
                actionLabel={actionLabel}
                canApply={canApply}
                group={group}
                isApply={isApply}
                key={`${group.type}-${group.id}`}
                onCardClick={onCardClick}
                onGroupClick={onGroupClick}
                onRepoSelect={onRepoSelect}
              />
            )
          })}
        </div>
      </div>
    )
  }

  return null
}

const AnswerCard = ({
  card,
  nested,
  onCardClick,
}: {
  card: AskAiCard
  nested?: boolean
  onCardClick?: (card: AskAiCard) => void
}) => {
  const fields = card.fields ?? []
  const description = getCardBodyText(card)
  const truncatedDescription =
    description.length > 180 ? `${description.slice(0, 177)}…` : description
  const typeLabel = getCardTypeLabel(card.type)
  const clickable = Boolean(onCardClick && isCardNavigable(card))

  const content = (
    <>
      <div
        className={`px-3 ${
          nested && (fields.length > 0 || truncatedDescription)
            ? 'pt-3 pb-1'
            : 'py-2.5'
        } ${nested ? '' : 'border-b border-[var(--border)]'}`}
      >
        <div className='flex items-start justify-between gap-2'>
          <div className='flex min-w-0 flex-1 flex-col'>
            <div className='truncate text-[13.5px] font-semibold text-[var(--text1)] group-hover:whitespace-normal'>
              {card.title}
            </div>
            {card.subtitle && (
              <div className='mt-0.5 truncate text-[11.5px] leading-snug text-[var(--text3)] group-hover:whitespace-normal'>
                {card.subtitle}
              </div>
            )}
          </div>
          <div className='flex shrink-0 items-center gap-1.5'>
            {clickable ? (
              <ExternalLink
                className='size-3.5 text-[var(--purple)] opacity-70 transition group-hover:translate-x-0.5 group-hover:opacity-100'
                strokeWidth={2}
              />
            ) : null}
          </div>
        </div>
      </div>

      {fields.length > 0 ? (
        <div className='grid grid-cols-2'>
          {fields.map((field, index) => (
            <div
              key={`${field.label}-${index}`}
              className={`border-b border-[var(--border)] px-3 py-2 ${
                index % 2 === 0 ? 'border-r' : ''
              } ${
                fields.length % 2 === 1 && index === fields.length - 1
                  ? 'col-span-2 border-r-0'
                  : ''
              }`}
            >
              <div className='mb-0.5 text-[10px] tracking-[.3px] text-[var(--text3)] uppercase'>
                {field.label}
              </div>
              <div className='text-xs font-medium text-[var(--text1)]'>
                {field.value}
              </div>
            </div>
          ))}
        </div>
      ) : truncatedDescription ? (
        <div
          className={`px-3 text-xs leading-relaxed text-[var(--text2)] ${
            nested ? 'pb-3' : 'py-2.5'
          }`}
        >
          {truncatedDescription}
        </div>
      ) : null}
    </>
  )

  if (clickable) {
    return (
      <button
        type='button'
        className={
          nested
            ? 'group flex w-full cursor-pointer flex-col rounded-lg text-left transition hover:bg-[var(--bg2)] focus-visible:ring-2 focus-visible:ring-[var(--primary-7)] focus-visible:outline-none'
            : 'group mb-2.5 w-full cursor-pointer overflow-hidden rounded-[14px] border border-[var(--border)] bg-[var(--bg)] text-left transition hover:border-[var(--primary-7)] hover:shadow-[0_6px_18px_rgba(124,58,237,0.12)] focus-visible:ring-2 focus-visible:ring-[var(--primary-7)] focus-visible:outline-none active:scale-[0.995]'
        }
        onClick={() => onCardClick?.(card)}
      >
        {content}
      </button>
    )
  }

  return (
    <div
      className={
        nested
          ? 'group flex flex-col'
          : 'group mb-2.5 overflow-hidden rounded-[14px] border border-[var(--border)] bg-[var(--bg)]'
      }
    >
      {content}
    </div>
  )
}

AskAI.displayName = 'AskAI'
export default AskAI
