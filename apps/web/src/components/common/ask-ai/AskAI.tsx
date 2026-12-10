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
  CheckCircle2,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  File,
  FileCheck2,
  FileText,
  Filter,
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
  Store,
  Table2,
  Trash2,
  Workflow,
  X,
} from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import {
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { WorkflowHistoryData } from '@/pages/workflow-chat/WorkflowChatPage'
import Icon from '@/components/base/icon/Icon'
import Tooltip from '@/components/base/Tooltip'
import { WorkflowChatPage } from '@/pages/workflow-chat/WorkflowChatPage'
import authUserStore from '@/stores/authUserStore'
import useGeoStore from '@/stores/useGeoStore'
import type {
  AskAiActionContext,
  AskAiAnswer,
  AskAiBrowseRequest,
  AskAiCard,
  AskAiCtaMode,
  AskAiTextBlock as TextBlock,
} from './types'
import AiBrandIcon from '../AiBrandIcon'
import AiDisclaimer from '../AiDisclaimer'
import {
  browseFilterByToUiFiltersAndSearch,
  hasBrowsableAction,
  postChatbotMessage,
  resolveAskAiPageContext,
  resolveChatbotAuth,
} from './chatbotApi'
import useAskAiActionStore from './stores/useAskAiActionStore'
import { detectWorkflowIntent } from './workflowIntent'
import useAskAIStore from './stores/useAskAIStore'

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
  revealExtras?: boolean
  role: Role
  text: string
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

const HISTORY_LIMIT = 20

function chatHistoryKey() {
  const { tenantId } = resolveChatbotAuth()
  const email = String(authUserStore.getState().session?.email || '')
  return `askAiHistory:v1:${tenantId || '_'}:${email || '_'}`
}

/** Chat history survives closing the panel, navigating and reloading. */
function loadChatHistory(): HistoryItem[] {
  try {
    const raw = window.localStorage.getItem(chatHistoryKey())
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed.slice(0, HISTORY_LIMIT) : []
  } catch {
    return []
  }
}

function saveChatHistory(items: HistoryItem[]) {
  try {
    window.localStorage.setItem(
      chatHistoryKey(),
      JSON.stringify(items.slice(0, HISTORY_LIMIT)),
    )
  } catch {
    // Storage can be full or blocked; history then lasts for this session only.
  }
}

async function fetchAskAIAnswer(
  question: string,
  pageContext: { actionFrom: string; specificId: string },
  sessionId: string,
): Promise<AskAiAnswer> {
  return postChatbotMessage(question, pageContext, sessionId)
}

function getCardBodyText(card: AskAiCard) {
  const description = String(card.description || '').trim()
  const type = String(card.type || '')
    .trim()
    .toLowerCase()

  // Ticket descriptions are often raw form_data JSON — prefer stage/request info.
  if (
    (type === 'ticket' || type === 'request') &&
    (description.startsWith('{') || description.startsWith('['))
  ) {
    const stage = pickCardIdValue(card.id, 'stage')
    const requestNo = pickCardIdValue(card.id, 'requestNo')
    const workflowName = pickCardIdValue(card.id, 'workflowName')
    return [requestNo, workflowName, stage].filter(Boolean).join(' · ')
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

const CallingLoader = () => (
  <div className='px-[18px] py-4'>
    <div className='flex items-center gap-2.5'>
      <div className='shrink-0 text-[var(--text2)]'>
        <Bot size={16} strokeWidth={1.75} />
      </div>
      <div className='flex items-center gap-1.5'>
        {[0, 1, 2].map((dot) => (
          <motion.span
            animate={{ opacity: [0.35, 1, 0.35], y: [0, -3, 0] }}
            className='size-2 rounded-full bg-[var(--text3)]'
            key={dot}
            transition={{
              delay: dot * 0.16,
              duration: 0.7,
              ease: 'easeInOut',
              repeat: Infinity,
            }}
          />
        ))}
      </div>
    </div>
  </div>
)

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
  const [history, setHistory] = useState<HistoryItem[]>(() => loadChatHistory())
  const [currentHistoryId, setCurrentHistoryId] = useState<string | null>(null)
  // Stable id for this chat so the assistant keeps context between questions.
  const chatSessionRef = useRef<string>(uid())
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

  // A question handed over when the panel opens (Talk to sales): put it in the box, ready to send or change.
  // Closed without sending or changing it: it does not come back the next time Ask AI opens.
  const suggestion = useAskAIStore((state) => state.suggestion)
  const handedOver = useRef('')
  useEffect(() => {
    if (!isOpen || !suggestion) return
    setView('chat')
    setInput(suggestion)
    handedOver.current = suggestion
    useAskAIStore.getState().setSuggestion('')
    requestAnimationFrame(() => textareaRef.current?.focus())
  }, [isOpen, suggestion])
  useEffect(() => {
    if (isOpen || !handedOver.current) return
    const unsent = handedOver.current
    handedOver.current = ''
    setInput((current) => (current === unsent ? '' : current))
  }, [isOpen])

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
  const canSend = input.trim().length > 0 && !busy
  const aiStatusWord = useAiStatusWord(busy && view === 'chat')
  const resolvedPageContext = useMemo(
    () => resolveAskAiPageContext(pathname, pageContext),
    [pageContext, pathname],
  )

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, busy, view])

  useEffect(() => {
    saveChatHistory(history)
  }, [history])

  const saveHistory = (
    nextMessages: Message[],
    creditsUsed: number,
    creditsRemaining: number,
  ) => {
    const firstUser = nextMessages.find((m) => m.role === 'user')
    const lastAi = [...nextMessages].reverse().find((m) => m.role === 'ai')
    if (!firstUser || !lastAi) return

    const sessionId = currentHistoryId || chatSessionRef.current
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
    chatSessionRef.current = uid()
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
      chatSessionRef.current = item.id
      setIsWorkflowMode(true)
      setView('chat')
      return
    }

    setMessages(
      item.messages.map((m) => ({ ...m, isTyping: false, revealExtras: true })),
    )
    setCurrentHistoryId(item.id)
    chatSessionRef.current = item.id
    setIsWorkflowMode(false)
    setCurrentWorkflowHistoryData(undefined)
    setView('chat')
  }

  const saveWorkflowHistory = (workflowState: WorkflowHistoryData) => {
    const sessionId = currentHistoryId || chatSessionRef.current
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
        void navigate({
          search: {
            processId: instanceId,
            workflowId,
          },
          to: '/requests',
        })
      } else {
        void navigate({ to: '/requests' })
      }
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

    if (type === 'ticket' || type === 'request') {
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

    if (type === 'document' || type === 'file') {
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

  const sendMessage = async (value?: string) => {
    const text = (value ?? input).trim()
    if (!text || busy) return
    if (credits <= 0) return

    const lowerText = text.toLowerCase()
    // "start a new workflow", "raise new request", "my requests" ... open the
    // in-chat workflow form instead of searching for those words.
    const workflowIntent = detectWorkflowIntent(text)
    if (workflowIntent) {
      setInitialWorkflowAction(workflowIntent)
      setIsWorkflowMode(true)
      setInput('')
      setView('chat')
      return
    }

    const isSearchDocuments =
      lowerText === 'search my documents' ||
      lowerText === 'find open documents and requests'

    const userMessage: Message = { id: uid(), role: 'user', text }
    const baseMessages = [
      ...messages.filter((m) => m.role !== 'status'),
      userMessage,
    ]

    setMessages(baseMessages)
    setInput('')
    setBusy(true)
    setView('chat')

    try {
      const answer = await fetchAskAIAnswer(
        text,
        resolvedPageContext,
        currentHistoryId || chatSessionRef.current,
      )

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
      setBusy(false)
    }
  }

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
              ? 'top-[calc(56px+var(--sbx-h,0px))] left-0 w-auto max-w-none border-l border-[var(--border)] xl:left-[56px]'
              : // Below 900px it covers the page (the page is not squeezed beside it): same as AppLayout.
                'sbx-aside top-[var(--sbx-h,0px)] w-full border-l border-[var(--border)] shadow-[-8px_0_24px_rgba(0,0,0,.06)] min-[900px]:w-[420px] min-[900px]:max-w-[calc(100vw-16px)]'
          } ${isOpen ? '' : 'pointer-events-none invisible'}`}
        >
          {/* Same height as the top bar (56px), so the two bottom lines line up when the panel is docked. */}
          <div className='flex h-14 shrink-0 items-center gap-2 border-b border-[var(--border)] px-4'>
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
              {aiStatusWord && (
                <AnimatePresence mode='wait'>
                  <motion.div
                    animate={{ opacity: 1, y: 0 }}
                    className='text-[11.5px] text-[var(--text2)]'
                    exit={{ opacity: 0, y: -3 }}
                    initial={{ opacity: 0, y: 3 }}
                    key={aiStatusWord}
                    transition={{ duration: 0.2 }}
                  >
                    {aiStatusWord}
                  </motion.div>
                </AnimatePresence>
              )}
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
                      <ChatMessage
                        key={msg.id}
                        msg={msg}
                        onActionClick={() => applyAnswerAction(msg)}
                        onCardClick={openResultCard}
                        onGroupClick={(type, id, name) =>
                          openResultGroup(type, id, name, msg)
                        }
                        onRepoSelect={(name) => sendMessage(name)}
                        onTypingComplete={() => finishTyping(msg.id)}
                        onTypingProgress={() =>
                          bottomRef.current?.scrollIntoView({
                            behavior: 'auto',
                          })
                        }
                      />
                    ))}
                    {busy && <CallingLoader />}
                    <div ref={bottomRef} />
                  </div>
                )}
              </div>

              {view === 'chat' && (
                <div className='relative shrink-0 border-t border-[var(--border)] bg-[var(--bg)] px-4 py-3.5'>
                  <div
                    className='flex items-stretch rounded-[14px] border border-[var(--border2)] bg-[var(--bg2)] p-2 transition-all focus-within:border-[var(--purple)] focus-within:shadow-[0_0_0_3px_rgba(131,0,230,.07)]'
                    onClick={() => textareaRef.current?.focus()}
                  >
                    {/* Text input area - takes up the entire space to the left of the right action column */}
                    <div className='flex min-w-0 flex-1 flex-col'>
                      <textarea
                        ref={textareaRef}
                        className='max-h-[140px] min-h-[72px] w-full resize-none bg-transparent px-2 py-1 text-[13.5px] leading-[1.5] text-[var(--text1)] outline-none placeholder:text-[var(--text3)]'
                        placeholder='Ask me anything about your documents or requests...'
                        rows={2}
                        value={input}
                        onChange={(e) => setInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault()
                            sendMessage()
                          }
                        }}
                      />
                    </div>

                    {/* Right column: top allocated for plus action, down allocated for post action */}
                    <div
                      className='flex shrink-0 flex-col items-center justify-between gap-2 self-stretch pl-1.5'
                      onClick={(e) => e.stopPropagation()}
                    >
                      {/* Top: Plus Action */}
                      <div className='relative' ref={actionsMenuRef}>
                        <Tooltip
                          content='Actions'
                          disabled={isActionsMenuOpen}
                          position='left'
                        >
                          <button
                            aria-expanded={isActionsMenuOpen}
                            aria-label='Open actions menu'
                            className={`grid size-8 place-items-center rounded-[9px] border transition-all duration-150 ${
                              isActionsMenuOpen
                                ? 'border-[var(--spark1)] bg-[var(--purple-light)] text-[var(--purple)] shadow-xs'
                                : 'border-[var(--border2)] bg-[var(--bg)] text-[var(--text2)] shadow-2xs hover:border-[var(--spark1)] hover:bg-[var(--purple-light)] hover:text-[var(--purple)] active:scale-95'
                            }`}
                            type='button'
                            onClick={() =>
                              setIsActionsMenuOpen((prev) => !prev)
                            }
                          >
                            <Plus
                              className={`size-4 transition-transform duration-200 ${
                                isActionsMenuOpen ? 'rotate-45' : ''
                              }`}
                              strokeWidth={2.2}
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

                      {/* Down: Post Action */}
                      <button
                        className={`grid size-8 place-items-center rounded-[9px] border transition ${
                          canSend
                            ? 'border-[var(--spark1)] bg-[var(--spark1)] text-white shadow-xs hover:opacity-90 active:scale-95'
                            : 'border-[var(--border2)] bg-[var(--bg3)] text-[var(--text3)] opacity-70'
                        }`}
                        disabled={!canSend}
                        title='Send'
                        type='button'
                        onClick={() => sendMessage()}
                      >
                        <UiIcon
                          className='size-4'
                          name='mingcute:send-plane-line'
                        />
                      </button>
                    </div>
                  </div>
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
                text={msg.text}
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
                {p}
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
            {group.name} ({group.cards?.length || 0})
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
              className='group flex w-full items-center justify-between px-3 py-2.5 text-left transition-colors hover:bg-[var(--purple-light)] focus-visible:ring-2 focus-visible:ring-[var(--purple)] focus-visible:outline-none focus-visible:ring-inset'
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
    return <p className='mb-2.5'>{block.text}</p>
  }

  if (block.type === 'result_list') {
    const rows = block.items ?? []
    if (!rows.length) return null
    const total = block.total ?? rows.length
    return (
      <div className='mt-2 mb-2.5 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg)]'>
        <div className='flex flex-col divide-y divide-[var(--border)]'>
          {rows.map((row, index) => {
            const isDoc = row.type === 'document'
            const RowIcon = isDoc ? FileText : Workflow
            return (
              <button
                key={`${row.title}-${index}`}
                className='group flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--purple-light)] focus-visible:ring-2 focus-visible:ring-[var(--purple)] focus-visible:outline-none focus-visible:ring-inset'
                type='button'
                onClick={() => onCardClick?.(row as AskAiCard)}
              >
                <RowIcon
                  className='size-3.5 shrink-0 text-[var(--text3)] group-hover:text-[var(--purple)]'
                  strokeWidth={1.8}
                />
                <span className='block min-w-0 flex-1 text-[12.5px] leading-tight'>
                  <span className='font-semibold text-[var(--text1)] group-hover:text-[var(--purple)]'>
                    {row.title}
                  </span>
                  {row.subtitle ? (
                    <span className='text-[var(--text3)]'>
                      {' · '}
                      {row.subtitle}
                    </span>
                  ) : null}
                </span>
                <ExternalLink
                  className='size-3 shrink-0 text-[var(--text3)] opacity-0 transition-opacity group-hover:opacity-100'
                  strokeWidth={2}
                />
              </button>
            )
          })}
        </div>
        {total > rows.length ? (
          <div className='flex items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--bg2)] px-2.5 py-1.5 text-[11.5px] text-[var(--text2)]'>
            <span>{`Showing ${rows.length} of ${total}`}</span>
            {block.viewAll && onActionClick ? (
              <button
                className='font-semibold text-[var(--purple)] underline-offset-2 hover:underline'
                type='button'
                onClick={onActionClick}
              >
                {`View all ${total}`}
              </button>
            ) : (
              <span>Ask me to narrow it down</span>
            )}
          </div>
        ) : null}
      </div>
    )
  }

  if (block.type === 'suggestions') {
    const items = block.items ?? []
    if (!items.length) return null
    return (
      <div className='mt-3 mb-2.5 flex flex-wrap gap-2'>
        {items.map((item) => (
          <button
            className='rounded-lg border border-[var(--border)] bg-transparent px-2.5 py-1.5 text-left text-[12px] font-medium text-[var(--text2)] transition-colors hover:border-[var(--primary-4)] hover:bg-[var(--primary-2)] hover:text-[var(--purple)] focus-visible:ring-2 focus-visible:ring-[var(--purple)] focus-visible:outline-none'
            key={item}
            type='button'
            onClick={() => onRepoSelect?.(item)}
          >
            {item}
          </button>
        ))}
      </div>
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
      if (type === 'form' || type.includes('master') || formId) {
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
            {clickable && !nested ? (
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
            ? 'group flex w-full flex-col text-left transition focus-visible:outline-none'
            : 'group mb-2.5 w-full overflow-hidden rounded-[14px] border border-[var(--border)] bg-[var(--bg)] text-left transition hover:border-[var(--primary-7)] hover:shadow-[0_6px_18px_rgba(124,58,237,0.12)] focus-visible:ring-2 focus-visible:ring-[var(--primary-7)] focus-visible:outline-none active:scale-[0.995]'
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
