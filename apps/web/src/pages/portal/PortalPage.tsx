import { useLingui } from '@lingui/react/macro'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  deleteWorkflowRequestDraft,
  listWorkflowRequestDrafts,
  type WorkflowRequestDraftSummary,
} from '@/api/v6/workflowRequestDrafts'
import showToast from '@/components/base/toast/showToast'
import { AnimateSlideUp } from '@/components/common/animations'
import {
  getPortalConfig,
  type PortalConfig,
} from '@/pages/settings/helpers/portalConfigStorage'
import type { DraftSaveStatus } from './hooks/usePortalDraftAutoSave'
import PortalDetail from './components/PortalDetail'
import PortalDraftLanding from './components/PortalDraftLanding'
import PortalHome from './components/PortalHome'
import PortalHomePages from './components/PortalHomePages'
import { PortalWizardSkeleton } from './components/PortalLayoutSkeleton'
import PortalLogin from './components/PortalLogin'
import PortalPicker from './components/PortalPicker'
import PortalShell, { type PortalHeaderInfo } from './components/PortalShell'
import PortalSuccessCelebration, {
  notifyPortalSuccess,
} from './components/PortalSuccessCelebration'
import PortalWizard from './components/PortalWizard'
import { applyPortalBranding } from './helpers/portalBranding'
import {
  getLastActionLabel,
  lastActionTone,
  listPortalSubmissions,
  type PortalSubmission,
} from './helpers/portalSubmissions'
import {
  listPortalWorkflowSummaries,
  portalWorkflowLabel,
  type PortalWorkflowSummary,
} from './helpers/portalWorkflows'
import usePortalSessionStore, {
  type PortalAuthUser,
} from './stores/usePortalSessionStore'

type PortalPageProps = {
  portalId: string
}

type PortalView = 'detail' | 'home' | 'picker' | 'wizard'

const readPortalJsonIdsFromUrl = () => {
  if (typeof window === 'undefined') return {}
  const params = new URLSearchParams(window.location.search)
  const tenantId = params.get('tenantId') || undefined
  const userId = params.get('userId') || undefined
  return {
    tenantId: tenantId || undefined,
    userId: userId || undefined,
  }
}

// A signed, one-hour link that also shows an unpublished portal
const readPreviewFromUrl = () =>
  typeof window === 'undefined'
    ? undefined
    : new URLSearchParams(window.location.search).get('preview') || undefined

const PortalPage = ({ portalId }: PortalPageProps) => {
  const { t } = useLingui()
  const session = usePortalSessionStore((state) => state.sessions[portalId])
  const setSession = usePortalSessionStore((state) => state.setSession)
  const clearSession = usePortalSessionStore((state) => state.clearSession)

  const [portal, setPortal] = useState<PortalConfig | null>(null)
  const [loadingPortal, setLoadingPortal] = useState(true)
  const hasMultipleWorkflows = (portal?.workflows.length || 0) > 1
  const [view, setView] = useState<PortalView>('home')
  const [selectedWorkflowId, setSelectedWorkflowId] = useState<string | null>(
    null,
  )
  const [submissions, setSubmissions] = useState<PortalSubmission[]>([])
  const [loadingSubmissions, setLoadingSubmissions] = useState(false)
  const [workflowSummaries, setWorkflowSummaries] = useState<
    PortalWorkflowSummary[]
  >([])
  const [loadingWorkflows, setLoadingWorkflows] = useState(false)
  const [selectedSubmission, setSelectedSubmission] =
    useState<PortalSubmission | null>(null)
  const [submissionsTick, setSubmissionsTick] = useState(0)
  // "New Submission Only" portals land on the user's drafts, not the dashboard
  const isNewSubmissionOnly = portal?.landingPageMode === 'newSubmissionOnly'
  const [drafts, setDrafts] = useState<WorkflowRequestDraftSummary[]>([])
  const [draftsState, setDraftsState] = useState<{
    error: string
    loaded: boolean
    loading: boolean
  }>({ error: '', loaded: false, loading: false })
  // Draft reopened in the wizard (undefined = a new submission)
  const [wizardDraftId, setWizardDraftId] = useState<string | undefined>()
  // Shown in the list with a Retry action, so a failed load is not
  // mistaken for "no submissions".
  const [submissionsError, setSubmissionsError] = useState<string | null>(null)
  // Stage trail + budget for the wizard / detail header (set by the page).
  const [headerInfo, setHeaderInfo] = useState<PortalHeaderInfo | null>(null)
  const handleHeaderInfoChange = useCallback(
    (info: PortalHeaderInfo | null) => {
      setHeaderInfo((prev) =>
        JSON.stringify(prev) === JSON.stringify(info) ? prev : info,
      )
    },
    [],
  )
  const [wizardChrome, setWizardChrome] = useState<{
    canDiscard: boolean
    canSubmit: boolean
    draftStatus: DraftSaveStatus
    isFormInitiated: boolean
    stageLabel?: string
    submitLabel: string
    submitting: boolean
    title: string
  } | null>(null)
  const wizardSubmitRef = useRef<() => void>(() => {})
  const wizardDiscardRef = useRef<() => Promise<void>>(async () => {})
  // Changes after a discard so the form starts again, blank
  const [wizardRun, setWizardRun] = useState(0)
  // The wizard's Attachments / Comments drawer opener (set by the wizard)
  const wizardOpenPanelRef = useRef<
    ((panel: 'attachments' | 'comments') => void) | undefined
  >(undefined)
  // Attachment / comment counts for the header shortcuts on the wizard and
  // the request detail
  const [sectionCounts, setSectionCounts] = useState({
    attachments: 0,
    comments: 0,
  })
  const handleSectionCountsChange = useCallback(
    (counts: { attachments: number; comments: number }) => {
      setSectionCounts((prev) =>
        prev.attachments === counts.attachments &&
        prev.comments === counts.comments
          ? prev
          : counts,
      )
    },
    [],
  )
  const handleWizardChromeChange = useCallback(
    (
      chrome: {
        canDiscard: boolean
        canSubmit: boolean
        draftStatus: DraftSaveStatus
        isFormInitiated: boolean
        stageLabel?: string
        submitLabel: string
        submitting: boolean
        title: string
        onDiscard: () => Promise<void>
        onOpenPanel?: (panel: 'attachments' | 'comments') => void
        onSubmit: () => void
      } | null,
    ) => {
      if (chrome) {
        wizardSubmitRef.current = chrome.onSubmit
        wizardDiscardRef.current = chrome.onDiscard
        wizardOpenPanelRef.current = chrome.onOpenPanel
      }
      setWizardChrome((prev) => {
        if (!chrome) return prev ? null : prev
        if (
          prev?.canDiscard === chrome.canDiscard &&
          prev?.canSubmit === chrome.canSubmit &&
          prev?.draftStatus === chrome.draftStatus &&
          prev?.isFormInitiated === chrome.isFormInitiated &&
          prev?.stageLabel === chrome.stageLabel &&
          prev?.submitLabel === chrome.submitLabel &&
          prev?.submitting === chrome.submitting &&
          prev?.title === chrome.title
        ) {
          return prev
        }
        return {
          canDiscard: chrome.canDiscard,
          canSubmit: chrome.canSubmit,
          draftStatus: chrome.draftStatus,
          isFormInitiated: chrome.isFormInitiated,
          stageLabel: chrome.stageLabel,
          submitLabel: chrome.submitLabel,
          submitting: chrome.submitting,
          title: chrome.title,
        }
      })
    },
    [],
  )
  const [detailChrome, setDetailChrome] = useState<{
    acting: boolean
    actions: { label: string; value: string }[]
  } | null>(null)
  const detailActionRef = useRef<(value: string) => void>(() => {})
  const handleDetailChromeChange = useCallback(
    (
      chrome: {
        acting: boolean
        actions: { label: string; value: string }[]
        onAction: (value: string) => void
      } | null,
    ) => {
      if (chrome) detailActionRef.current = chrome.onAction
      setDetailChrome((prev) => {
        if (!chrome) return prev ? null : prev
        if (
          prev?.acting === chrome.acting &&
          prev.actions.length === chrome.actions.length &&
          prev.actions.every(
            (action, index) =>
              action.label === chrome.actions[index]?.label &&
              action.value === chrome.actions[index]?.value,
          )
        ) {
          return prev
        }
        return { acting: chrome.acting, actions: chrome.actions }
      })
    },
    [],
  )

  const selectedWorkflow = useMemo(
    () =>
      portal?.workflows.find(
        (workflow) => String(workflow.id) === String(selectedWorkflowId),
      ) || null,
    [portal, selectedWorkflowId],
  )

  useEffect(() => {
    let cancelled = false
    setLoadingPortal(true)
    setPortal(null)

    void getPortalConfig(
      portalId,
      readPortalJsonIdsFromUrl(),
      readPreviewFromUrl(),
    )
      .then((result) => {
        if (cancelled) return
        setPortal(result.data)
        if (result.data) {
          const multiple = result.data.workflows.length > 1
          setSelectedWorkflowId(
            !multiple && result.data.workflows[0]
              ? String(result.data.workflows[0].id)
              : null,
          )
        }
        if (result.error) {
          showToast({ message: result.error, variant: 'error' })
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPortal(false)
      })

    return () => {
      cancelled = true
    }
  }, [portalId])

  useEffect(() => {
    if (!portal) return
    applyPortalBranding(portal.branding)
    const title = portal.branding?.brandName || portal.name || 'EZOFIS Portal'
    document.title = title
  }, [portal])

  useEffect(() => {
    if (!portal || !session) return

    let cancelled = false
    setLoadingWorkflows(true)
    void listPortalWorkflowSummaries({
      tenantId: portal.tenantId,
      userId: session.userId,
      workflows: portal.workflows,
    })
      .then((summaries) => {
        if (!cancelled) setWorkflowSummaries(summaries)
      })
      .finally(() => {
        if (!cancelled) setLoadingWorkflows(false)
      })

    return () => {
      cancelled = true
    }
  }, [portal, session])

  useEffect(() => {
    if (!portal || !session || !selectedWorkflow) {
      setSubmissions([])
      return
    }

    let cancelled = false
    setLoadingSubmissions(true)
    setSubmissionsError(null)
    void listPortalSubmissions({
      tenantId: portal.tenantId,
      workflows: [selectedWorkflow],
    })
      .then((result) => {
        if (cancelled) return
        if (result.error) {
          showToast({ message: result.error, variant: 'error' })
          setSubmissionsError(result.error)
        }
        setSubmissions(result.submissions)
      })
      .catch(() => {
        if (cancelled) return
        const message = t`Unable to load submissions for the selected workflows.`
        showToast({ message, variant: 'error' })
        setSubmissionsError(message)
        setSubmissions([])
      })
      .finally(() => {
        if (!cancelled) setLoadingSubmissions(false)
      })

    return () => {
      cancelled = true
    }
  }, [portal, selectedWorkflow, session, submissionsTick, t])

  const handleAuthenticated = (user: PortalAuthUser) => {
    setSession(portalId, user)
    // Phones only — larger screens had no sign-in toast before
    notifyPortalSuccess({
      icon: 'tabler:user-check',
      message: t`Signed in as ${user.displayName || user.username}.`,
      title: t`Welcome back!`,
      toastOnDesktop: false,
    })
    setSelectedSubmission(null)
    setView('home')
    setSelectedWorkflowId(
      (portal?.workflows.length || 0) > 1
        ? null
        : portal?.workflows[0]
          ? String(portal.workflows[0].id)
          : null,
    )
  }

  const startNewSubmission = (workflowId?: string) => {
    if (!portal) return
    const allowed = (
      workflowSummaries.length > 0
        ? workflowSummaries
        : portal.workflows.map((workflow) => ({
            canCreate: true,
            id: String(workflow.id),
            name: portalWorkflowLabel(workflow),
          }))
    ).filter((workflow) => workflow.canCreate !== false)

    // '' = no preselected workflow (the New Submission Only landing)
    const targetId = workflowId ?? selectedWorkflowId
    const target =
      allowed.find((workflow) => String(workflow.id) === String(targetId)) ||
      (allowed.length === 1 ? allowed[0] : null)

    setWizardDraftId(undefined)
    if (target) {
      setSelectedWorkflowId(String(target.id))
      setSelectedSubmission(null)
      setView('wizard')
      return
    }

    if (!allowed.length) return
    setView('picker')
  }

  useEffect(() => {
    if (!isNewSubmissionOnly || !session || !portal || view !== 'home') return
    let cancelled = false
    setDraftsState((state) => ({ ...state, error: '', loading: true }))
    // Drafts are kept under the portal's number, so changing its link keeps them
    void listWorkflowRequestDrafts({ portalId: String(portal.id) }).then(
      (result) => {
        if (cancelled) return
        // Only drafts of workflows this portal still offers
        const offered = new Set(portal.workflows.map((wf) => String(wf.id)))
        setDrafts(
          result.data.filter((draft) => offered.has(String(draft.workflowId))),
        )
        setDraftsState({ error: result.error, loaded: true, loading: false })
      },
    )
    return () => {
      cancelled = true
    }
  }, [isNewSubmissionOnly, portal, portalId, session, submissionsTick, view])

  // Leaving the landing page makes the list stale: it is fetched again on return
  // before anything is decided from it
  useEffect(() => {
    if (view === 'home') return
    setDraftsState((state) =>
      state.loaded ? { ...state, loaded: false } : state,
    )
  }, [view])

  const deleteDraft = async (draft: WorkflowRequestDraftSummary) => {
    const result = await deleteWorkflowRequestDraft(draft.id)
    if (result.error) {
      showToast({ message: result.error, variant: 'error' })
      return
    }
    setDrafts((list) => list.filter((item) => item.id !== draft.id))
    showToast({ message: t`Draft deleted.`, variant: 'success' })
  }

  const openDraft = (draft: WorkflowRequestDraftSummary) => {
    setSelectedWorkflowId(String(draft.workflowId))
    setSelectedSubmission(null)
    setWizardDraftId(draft.id)
    setView('wizard')
  }

  const startNewSubmissionRef = useRef(startNewSubmission)
  startNewSubmissionRef.current = startNewSubmission
  const openDraftRef = useRef(openDraft)
  openDraftRef.current = openDraft
  useEffect(() => {
    // New Submission Only has no landing page: once signed in, the form opens
    // by itself. The latest saved draft is reopened; with none, a new
    // submission starts (on first visit, after a submit, and when leaving a
    // form without typing anything)
    if (!isNewSubmissionOnly || view !== 'home') return
    if (!draftsState.loaded || draftsState.loading || draftsState.error) return
    const unfinished = drafts.filter((draft) => draft.status === 'DRAFT')
    if (unfinished.length > 0) {
      const latest = unfinished.reduce((a, b) =>
        new Date(b.updatedAt).getTime() > new Date(a.updatedAt).getTime()
          ? b
          : a,
      )
      openDraftRef.current(latest)
      return
    }
    startNewSubmissionRef.current('')
  }, [drafts, draftsState, isNewSubmissionOnly, view])

  const openWorkflow = (workflowId: string) => {
    setSelectedWorkflowId(workflowId)
    setSelectedSubmission(null)
    setView('home')
  }

  const backToWorkflows = () => {
    setSelectedWorkflowId(null)
    setSelectedSubmission(null)
    setSubmissions([])
    setView('home')
  }

  if (loadingPortal) {
    return (
      <div className='flex min-h-svh flex-col items-center justify-center gap-2 bg-surface px-6 text-center'>
        <p className='text-15 font-semibold text-gray-13'>{t`Loading portal`}</p>
        <p className='max-w-sm text-13 text-gray-10'>
          {t`Fetching the latest portal configuration.`}
        </p>
      </div>
    )
  }

  if (!portal) {
    return (
      <div className='flex min-h-svh flex-col items-center justify-center gap-2 bg-surface px-6 text-center'>
        <p className='text-15 font-semibold text-gray-13'>{t`Portal not found`}</p>
        <p className='max-w-sm text-13 text-gray-10'>
          {t`This portal link is invalid or has not been published yet.`}
        </p>
      </div>
    )
  }

  const needsApplicationLogin =
    portal.loginType === 'applicationLogin' && !session?.accessToken

  if (!session || needsApplicationLogin) {
    return (
      <PortalLogin
        portal={portal}
        portalOwnerId={readPortalJsonIdsFromUrl().userId}
        onAuthenticated={handleAuthenticated}
      />
    )
  }

  const lastActionLabel = selectedSubmission
    ? getLastActionLabel(selectedSubmission.raw)
    : ''
  const selectedWorkflowName = portalWorkflowLabel(
    workflowSummaries.find(
      (workflow) => workflow.id === String(selectedWorkflowId),
    ) ||
      selectedWorkflow ||
      {},
  )

  const displayName = session.displayName || session.username
  const fallbackSummaries =
    workflowSummaries.length > 0
      ? workflowSummaries
      : portal.workflows.map((workflow) => ({
          canCreate: true,
          completedCount: 0,
          description: '',
          id: String(workflow.id),
          inboxCount: 0,
          name: portalWorkflowLabel(workflow),
          sentCount: 0,
          startActionLabel: 'Submit',
          total: 0,
          workflow: null,
        }))
  const selectedSummary = fallbackSummaries.find(
    (workflow) => workflow.id === String(selectedWorkflowId),
  )
  const canCreateSubmission = selectedWorkflowId
    ? selectedSummary?.canCreate !== false
    : fallbackSummaries.some((workflow) => workflow.canCreate !== false)

  const handleSignOut = () => {
    clearSession(portalId)
    setSelectedSubmission(null)
    setSelectedWorkflowId(
      hasMultipleWorkflows
        ? null
        : portal.workflows[0]
          ? String(portal.workflows[0].id)
          : null,
    )
    setSubmissions([])
    setView('home')
  }

  let content = (
    <PortalHome
      canCreateSubmission={canCreateSubmission}
      displayName={displayName}
      email={session.username}
      loadingSubmissions={loadingSubmissions}
      loadingWorkflows={loadingWorkflows}
      showWorkflowCards={hasMultipleWorkflows && !selectedWorkflowId}
      submissions={submissions}
      submissionsError={submissionsError}
      tenantId={portal.tenantId}
      workflowId={selectedWorkflowId ? String(selectedWorkflowId) : undefined}
      workflowName={selectedWorkflowName}
      workflows={fallbackSummaries}
      onBackToWorkflows={hasMultipleWorkflows ? backToWorkflows : undefined}
      onNewSubmission={() => startNewSubmission()}
      onOpenSubmission={(submission) => {
        setSelectedSubmission(submission)
        setView('detail')
      }}
      onOpenWorkflow={openWorkflow}
      onRefreshSubmissions={() => setSubmissionsTick((tick) => tick + 1)}
      onSignOut={handleSignOut}
    />
  )

  if (view === 'home' && isNewSubmissionOnly && !draftsState.error) {
    // Deciding what to open (latest draft or a new form): no landing page shown
    content = <PortalWizardSkeleton />
  } else if (view === 'home' && isNewSubmissionOnly) {
    // The drafts could not be loaded: the list is the way to retry
    content = (
      <PortalDraftLanding
        canCreate={fallbackSummaries.some((wf) => wf.canCreate !== false)}
        drafts={drafts}
        error={draftsState.error}
        loading={!draftsState.loaded || draftsState.loading}
        workflows={fallbackSummaries}
        workflowNames={
          new Map(fallbackSummaries.map((wf) => [String(wf.id), wf.name]))
        }
        onDeleteDraft={deleteDraft}
        onNewSubmission={() => startNewSubmission('')}
        onOpenDraft={openDraft}
        onStartWorkflow={(id) => startNewSubmission(id)}
      />
    )
  }

  if (view === 'picker') {
    content = (
      <PortalPicker
        loading={loadingWorkflows}
        workflows={fallbackSummaries}
        // Without drafts there is nothing behind New Submission to go back to
        onBack={
          isNewSubmissionOnly && drafts.length === 0
            ? undefined
            : () => setView('home')
        }
        onSelectWorkflow={(id) => startNewSubmission(id)}
      />
    )
  } else if (view === 'wizard' && selectedWorkflowId) {
    content = (
      <PortalWizard
        canTrackSubmissions={!isNewSubmissionOnly}
        draftId={wizardDraftId}
        key={wizardRun}
        portalId={String(portal.id)}
        viewFormat={portal?.workflowViewFormat}
        workflowId={selectedWorkflowId}
        workflowName={selectedWorkflowName}
        onCancel={() => setView('home')}
        onChromeChange={handleWizardChromeChange}
        onCountsChange={handleSectionCountsChange}
        onDiscarded={() => {
          setWizardDraftId(undefined)
          setWizardRun((run) => run + 1)
        }}
        onHeaderInfoChange={handleHeaderInfoChange}
        onSubmitted={() => {
          setSubmissionsTick((tick) => tick + 1)
          setView('home')
        }}
      />
    )
  } else if (view === 'detail' && selectedSubmission) {
    content = (
      <PortalDetail
        submission={selectedSubmission}
        userEmail={session.username}
        userId={session.userId}
        onChromeChange={handleDetailChromeChange}
        onCountsChange={handleSectionCountsChange}
        onHeaderInfoChange={handleHeaderInfoChange}
        onMoved={() => {
          setSubmissionsTick((tick) => tick + 1)
          setSelectedSubmission(null)
          setView('home')
        }}
      />
    )
  }

  return (
    <PortalShell
      email={session.username}
      fill={view === 'detail' || view === 'wizard'}
      headerInfo={view === 'detail' || view === 'wizard' ? headerInfo : null}
      portal={portal}
      detail={
        view === 'detail' && selectedSubmission
          ? {
              acting: Boolean(detailChrome?.acting),
              actions: detailChrome?.actions || [],
              attachmentCount: sectionCounts.attachments,
              commentCount: sectionCounts.comments,
              requestNo: selectedSubmission.requestNo,
              // Last action taken on the ticket, as on the list; empty when
              // none is recorded (no status fallback)
              status: lastActionLabel,
              statusClassName: lastActionLabel
                ? lastActionTone(lastActionLabel)
                : '',
              onAction: (value) => detailActionRef.current(value),
              onBack: () => {
                setSelectedSubmission(null)
                setView('home')
              },
            }
          : null
      }
      wizard={
        // No top bar until the form has loaded (wizardChrome is empty then)
        view === 'wizard' && wizardChrome
          ? {
              attachmentCount: sectionCounts.attachments,
              canSubmit: Boolean(wizardChrome?.canSubmit),
              commentCount: sectionCounts.comments,
              draftStatus: wizardChrome?.draftStatus,
              // Attachments / Comments always open from the top bar
              showSectionButtons: true,
              stageLabel: wizardChrome?.stageLabel,
              submitLabel: wizardChrome?.submitLabel,
              submitting: Boolean(wizardChrome?.submitting),
              title:
                wizardChrome?.title ||
                selectedWorkflowName ||
                t`New Submission`,
              // New Submission Only: the form is the landing page, so there
              // is nothing to go back to
              onCancel: isNewSubmissionOnly ? undefined : () => setView('home'),
              onDiscard: wizardChrome?.canDiscard
                ? () => wizardDiscardRef.current()
                : undefined,
              onOpenPanel: (panel) => wizardOpenPanelRef.current?.(panel),
              onSubmit: () => wizardSubmitRef.current(),
            }
          : null
      }
      onSignOut={handleSignOut}
    >
      <AnimateSlideUp
        key={view}
        className={
          view === 'detail' || view === 'wizard'
            ? 'flex h-full min-h-0 flex-1 flex-col'
            : undefined
        }
      >
        {view === 'home' && !isNewSubmissionOnly && (
          <PortalHomePages pages={portal.pages} />
        )}
        {content}
      </AnimateSlideUp>
      <PortalSuccessCelebration />
    </PortalShell>
  )
}

PortalPage.displayName = 'PortalPage'
export default PortalPage
