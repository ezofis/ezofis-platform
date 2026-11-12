export type AskAiActionContext = {
  [key: string]: unknown
  repositoryId?: number | string
  workflowId?: number | string
  workspaceId?: number | string
}

export type AskAiActionTo = 'Repository' | 'Workflow' | string

export type AskAiAnswer = {
  action?: {
    [key: string]: unknown
    browse_request?: AskAiBrowseRequest
  }
  actionContext?: AskAiActionContext
  actionTo?: AskAiActionTo
  /** Auto mode: run the drafted action without waiting for Confirm. */
  autoConfirm?: boolean
  conversation_id?: string
  conversationId?: string
  /** A step for the open Dashboard Designer (widgets, Apply & Preview, Save, cancel). */
  dashboardCommand?: Omit<
    import('@/pages/dashboard/stores/useDashboardStore').DashboardChatCommand,
    'id'
  >
  /** The chat asks the app to open a file on an agent's own screen (e.g. AI Summary). */
  openView?: AskAiOpenView
  /** An action the chatbot drafted; it runs only after the user confirms. */
  pendingAction?: AskAiDraftAction
  /** Next step for the Report Builder while the chat guides a report. */
  reportBuilder?: import('./chatReport').ChatReportInstruction
  /** The chat's mode after this message (the user can switch it by typing). */
  runMode?: 'auto' | 'manual'
  text: { blocks: AskAiTextBlock[] }
  /** A step for the open upload screen (proceed, set fields, index, cancel). */
  uploadCommand?: Omit<
    import('./stores/useChatUploadStore').ChatUploadCommand,
    'id'
  >
}

export type AskAiBrowseFilter = {
  arrayValue?: string[]
  condition?: string
  criteria?: string
  criteriaArray?: string[]
  dataType?: string
  id?: string
  value?: string
}

export type AskAiBrowseFilterGroup = {
  filters?: AskAiBrowseFilter[]
  groupCondition?: string
  id?: string
}

export type AskAiBrowseRequest = {
  contentSearchValue?: string
  currentPage?: number
  filterBy?: AskAiFilterBy
  fuzzy?: number
  groupBy?: string
  itemsPerPage?: number
  level?: number
  mode?: string
  parentNodeId?: number | string
  repositoryId?: number | string
  searchType?: number
  sortBy?: {
    criteria?: string
    order?: string
  }
}

export type AskAiCard = {
  description?: string
  fields?: AskAiField[]
  id?: Record<string, unknown> | string | number
  matchSource?: string | null
  subtitle?: string
  title?: string
  type?: string
}

export type AskAiCtaMode = 'navigate' | 'apply'

export type AskAiDraftAction = {
  actionId: string
  title: string
  tool: string
}

export type AskAiField = {
  label: string
  value: string | number
}

/** cloud.ezofis.com filter groups or flat key→value map */
export type AskAiFilterBy =
  | AskAiBrowseFilterGroup[]
  | Record<string, string | number | boolean | null | undefined>

/** A real screen the chat opens; that screen does the work (agent, report, dashboard). */
export type AskAiOpenView =
  | {
      itemId: string
      itemName?: string
      repositoryId: string
      view: 'aiSummary'
    }
  | {
      instanceId: string
      view: 'ticket'
      workflowId: string
    }
  | {
      view: 'newRequest'
      workflowId: string
      workflowName?: string
    }
  | {
      folderName?: string
      mode: 'index' | 'intelligent'
      repositoryId: string
      repositoryName?: string
      view: 'upload'
    }
  | {
      prompt: string
      sourceId: string
      sourceKind: 'repository' | 'workflow'
      sourceName: string
      view: 'dashboard' | 'reportBuilder'
    }

export type AskAiPageContext = {
  actionFrom: string
  specificId: string
}

export type AskAiPendingAction = {
  /** When true, clear filters/search on leaving the target page (Ask AI only). */
  ephemeral?: boolean
  fileSearch?: string
  filters: Record<string, string>
  itemName?: string
  openItemId?: string
  /** Open Upload (with index) or Intelligent Upload with the chat's attached file. */
  openUpload?: 'index' | 'intelligent'
  /** Screen to show for openItemId instead of the details view. */
  openView?: 'aiSummary'
  repositoryId?: string
  repositoryLabel?: string
  target: 'Repository' | 'Workflow'
  /** Folder (by name) to upload into, inside repositoryId. */
  uploadFolderName?: string
  workflowId?: string
}

export type AskAiResultRow = {
  id?: Record<string, unknown> | string | number
  subtitle?: string
  title?: string
  type?: string
}

export type AskAiTextBlock =
  | {
      text: string
      type: 'paragraph'
    }
  | {
      items?: AskAiField[]
      title?: string
      type: 'bullets'
      variant?: 'dot' | string
    }
  | ({
      type: 'card'
    } & AskAiCard)
  | {
      items?: AskAiCard[]
      title?: string
      type: 'cards'
    }
  | {
      items?: AskAiResultRow[]
      total?: number
      type: 'result_list'
      viewAll?: boolean
    }
  | {
      items?: string[]
      type: 'suggestions'
    }
  | {
      items?: { name: string; repositoryId: string }[]
      title?: string
      type: 'repo_picker'
    }
  | {
      /** Buttons that send their label as the next message. */
      items?: { label: string }[]
      /** confirm: a yes/no question; items are [the yes label, the no label]. */
      kind?: 'confirm'
      type: 'choices'
    }
  | {
      /** Button text, e.g. Open Help Center. */
      label?: string
      type: 'link'
      url: string
    }

/** File attached in the chat input, sent with the next message. */
export type AskAiUploadFile = {
  contentBase64: string
  contentType: string
  fileName: string
}
