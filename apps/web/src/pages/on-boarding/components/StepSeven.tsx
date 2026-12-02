import { useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { savePreQuestions } from '@/api/apiRouter'
import { refreshUserSession } from '@/api/v6/auth'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import IconIllustrated from '@/components/base/icon/IconIllustrated'
import showToast from '@/components/base/toast/showToast'
import { getSandboxJob, getSandboxStatus, goLive } from '@/features/sandbox/api'
import {
  flag,
  launchSetup,
  PENDING_SETUP_KEY,
  type SetupChoice,
} from '@/features/sandbox/startInSandbox'
import useSandboxStore from '@/features/sandbox/useSandboxStore'
import authUserStore from '@/stores/authUserStore'
import { useIsWhiteLabel } from '@/utils/whiteLabel'
import { createAccount } from '../createAccount'
import onBoardingStore from '../stores/onBoardingStore'
import LaunchScreen from './LaunchScreen'
import SetupNav from './SetupNav'
import './onboarding-choice.css'

const SETUP_QUESTION = 'What would you like to set up?'
const WHERE_QUESTION = 'Where do you want to start?'

type Env = 'app' | 'sandbox'

const SETUPS: {
  answer: string
  desc: string
  example?: string
  icon: string
  id: SetupChoice
  tag?: string
  title: string
}[] = [
  {
    answer: 'Accounts Payable Setup',
    desc: 'AI agents read documents, run checks and route approvals for you, end to end.',
    example: 'Accounts Payable',
    icon: 'lucide:bot',
    id: 'ap',
    tag: 'AI agents',
    title: 'Agentic Workflow',
  },
  {
    answer: 'DMS Folder Setup',
    desc: 'AI classifies every upload, extracts index fields and makes it instantly searchable.',
    icon: 'lucide:folder-cog',
    id: 'dms',
    title: 'AI Document Management',
  },
]

/** Creates the live App from the sign-up sandbox (go live) and waits for it. Returns an error text or ''. */
const createAppNow = async (): Promise<string> => {
  const started = await goLive()
  if (!started.data) return started.error
  // Up to 5 minutes; it usually takes a few seconds.
  for (let i = 0; i < 150; i += 1) {
    await new Promise((r) => setTimeout(r, 2000))
    const { data: job } = await getSandboxJob()
    if (!job || job.kind !== 'go-live') continue
    if (job.status === 'failed')
      return job.error || 'Could not create your App. Please try again.'
    if (job.status === 'done') return ''
  }
  return 'Creating your App is taking longer than usual. Refresh the page in a few minutes.'
}

/**
 * Last onboarding step, one page: what to set up (Agentic Workflow, e.g. Accounts Payable, or Document Management) and
 * where to start (Sandbox, recommended, or the live App). Sandbox: the sandbox is started now and the chosen setup
 * begins inside it (features/sandbox/SandboxOverlays); App: the setup starts in the App as before.
 */
const StepSeven = () => {
  const navigate = useNavigate()
  const isWhiteLabel = useIsWhiteLabel()
  const answers = onBoardingStore((state) => state.answers)
  const back = onBoardingStore((state) => state.back)
  const setAnswer = onBoardingStore((state) => state.setAnswer)

  // Agentic Workflow is the default. It is saved when the user continues, also if they never touch the cards.
  const [setup, setSetup] = useState<null | SetupChoice>(
    SETUPS.find((s) => s.answer === answers[SETUP_QUESTION])?.id ?? 'ap',
  )
  // "Sandbox activation" switch: on (default) starts in the Sandbox, off starts in the live App.
  const [env, setEnv] = useState<Env>(
    answers[WHERE_QUESTION] === 'App' ? 'app' : 'sandbox',
  )
  const sandboxOn = env === 'sandbox'
  const toggleSandbox = () => {
    const next: Env = sandboxOn ? 'app' : 'sandbox'
    setEnv(next)
    setAnswer(WHERE_QUESTION, next === 'app' ? 'App' : 'Sandbox')
  }
  const [loading, setLoading] = useState(false)
  // While the workspace is being created the page header must not offer "Sign Out": leaving now cuts the setup short.
  const setIsLaunching = onBoardingStore((state) => state.setIsLaunching)
  useEffect(() => {
    setIsLaunching(loading)
    return () => setIsLaunching(false)
  }, [loading, setIsLaunching])
  // Everything is ready and the next page opens now: the launch screen's bar fills.
  const [done, setDone] = useState(false)
  const chooseSetup = (id: SetupChoice) => {
    setSetup(id)
    setAnswer(SETUP_QUESTION, SETUPS.find((s) => s.id === id)!.answer)
  }

  const handleSubmit = async () => {
    // One run at a time: the button keeps spinning until the next page is open, so a second click does nothing.
    if (!setup || loading) return
    // True once we are moving to the next page: the spinner stays on until that page replaces this one.
    let leaving = false
    try {
      setLoading(true)
      // Both answers are saved, also when the defaults were not touched.
      setAnswer(SETUP_QUESTION, SETUPS.find((s) => s.id === setup)!.answer)
      setAnswer(WHERE_QUESTION, env === 'app' ? 'App' : 'Sandbox')

      // The workspace is created here, at the very end, so Back could change every detail until now. "Create
      // account" saved only the details. Activate creates the App database (7-day trial); with Sandbox activation
      // on, the sandbox database is created right after it (below) and the workspace opens in the sandbox.
      const accountError = await createAccount(isWhiteLabel, env === 'sandbox')
      if (accountError) {
        showToast({ message: accountError, variant: 'error' })
        return
      }
      // Older model (API setting Sandbox:SignupStartsInSandbox): sign-up made only a sandbox. Asked now, because the
      // account did not exist before.
      const { data: sbx } = await getSandboxStatus()
      const startedInSandbox = sbx?.environment === 'sandbox'
      // Keep it in the app's sandbox store now, so the Sandbox banner shows as soon as the workspace opens.
      if (sbx) useSandboxStore.getState().setStatus(sbx)

      const currentAnswers = onBoardingStore.getState().answers
      const formattedPayload = {
        questions: Object.entries(currentAnswers).map(([qText, qAns]) => ({
          answer: qAns,
          question: qText,
        })),
      }

      // Ask the API who is signed in: a session saved earlier in this browser can belong to another
      // organization (signed up again after the old one was removed) and carry a user id that no longer exists.
      const fresh = await refreshUserSession()
      const userId = fresh.data?.id ?? authUserStore.getState().session?.id
      if (!userId) {
        throw new Error('User session not found')
      }

      const response = await savePreQuestions(userId, formattedPayload)
      if (response.error) {
        showToast({ message: response.error, variant: 'error' })
        return
      }

      const goHome = () => void navigate({ replace: true, to: '/' })
      if (startedInSandbox && env === 'app') {
        // Live App: create it from this sandbox (same setup and users), then open it and start the setup there.
        const error = await createAppNow()
        if (error) {
          showToast({ message: error, variant: 'error' })
          return
        }
        flag.set(PENDING_SETUP_KEY, setup)
        const switchError = await useSandboxStore.getState().switchTo('live')
        if (switchError) showToast({ message: switchError, variant: 'error' })
        else leaving = true
        return
      }
      // Sandbox activation off: only the App exists. The setup starts in the App, with the user's own PO data (no
      // demo data there). A sandbox can be opened later from the profile menu.
      if (env === 'sandbox' && !startedInSandbox) {
        // Build the (empty) sandbox now while this page keeps its "workspace is active" screen, then open it
        // straight away: no extra "getting your sandbox ready" screen. The chosen setup starts there, with the
        // demo data and sample invoices.
        flag.set(PENDING_SETUP_KEY, setup)
        const sandboxError = await useSandboxStore
          .getState()
          .createAndOpenSandbox()
        if (!sandboxError) {
          leaving = true
          return
        }
        // The sandbox could not be made: carry on in the App (Open Sandbox in the profile menu tries again).
        flag.set(PENDING_SETUP_KEY, null)
        showToast({ message: sandboxError, variant: 'error' })
      }
      leaving = true
      // Fill the bar, give it a moment to show, then open the setup (Sandbox). In the App the first-setup popup asks
      // instead, so nothing is forced or locked there.
      setDone(true)
      await new Promise((r) => setTimeout(r, 500))
      if (startedInSandbox) launchSetup(setup, goHome)
      else goHome()
    } catch (e: unknown) {
      console.error(e)
      showToast({
        message:
          (e as Error | undefined)?.message ??
          'Failed to save onboarding answers',
        variant: 'error',
      })
    } finally {
      if (!leaving) setLoading(false)
    }
  }

  const company = authUserStore((st) => st.signUpUserData.organisation)

  // While the workspace opens: "Your workspace is active".
  if (loading) return <LaunchScreen done={done} env={env} setup={setup} />

  // Look follows the sign-up design's "Activate your workspace" step.
  return (
    <div className='flex flex-col gap-6'>
      <div className='text-center'>
        <IconIllustrated className='mb-5.5' icon='lucide:rocket' />
        <h1 className='text-20/7 font-semibold text-gray-13'>
          Activate your workspace
        </h1>
        <p className='mt-1.5 text-13/5 text-gray-11'>
          {company ? `${company} is ready. ` : ''}Choose what your first AI
          agent should work on.
        </p>
      </div>
      <SetupNav active={3} />

      <div aria-label='Setup type' className='sf-act-grid' role='radiogroup'>
        {SETUPS.map((s) => (
          <button
            aria-checked={setup === s.id}
            className='sf-act-tile'
            key={s.id}
            role='radio'
            type='button'
            onClick={() => chooseSetup(s.id)}
          >
            <span className='sf-act-top'>
              <span className='sf-act-ico'>
                <Icon name={s.icon} />
              </span>
              <span className='sf-act-title'>
                <span className='sf-act-t'>{s.title}</span>
                <span className='sf-act-badge'>
                  <Icon
                    name={
                      s.id === 'ap' ? 'lucide:sparkles' : 'lucide:scan-text'
                    }
                  />
                  {s.id === 'ap' ? 'AI agents' : 'AI extraction'}
                </span>
              </span>
              <span aria-hidden='true' className='sf-act-radio' />
            </span>
            <span className='sf-act-d'>{s.desc}</span>
            <span className='sf-act-foot'>
              <Icon
                name={s.id === 'ap' ? 'lucide:workflow' : 'lucide:file-text'}
              />
              <span>
                <span className='sf-act-k'>Start with</span>{' '}
                {s.id === 'ap'
                  ? 'Accounts Payable agent'
                  : 'AI folder setup for your team'}
              </span>
            </span>
          </button>
        ))}
      </div>

      <div className='sf-act-switch'>
        <button
          aria-checked={sandboxOn}
          aria-describedby='sf-sandbox-hint'
          aria-label='Sandbox activation'
          className={sandboxOn ? 'sf-sw on' : 'sf-sw'}
          role='switch'
          type='button'
          onClick={toggleSandbox}
        />
        <span>
          <b>Sandbox activation</b>{' '}
          <span className='sf-tag-ok'>Recommended</span>
          <br />
          <span className='sf-act-hint' id='sf-sandbox-hint'>
            {sandboxOn
              ? 'On: we also create a Sandbox with sample documents to practise in. Nothing there touches live data.'
              : 'Off: you start in your live workspace. You can open a Sandbox later from your profile menu.'}
          </span>
        </span>
      </div>

      {/* The main action is full width; Back sits under it, centred, as a quiet button with the same arrow. */}
      <div className='flex flex-col items-center gap-2'>
        <Button
          className='h-10 w-full justify-center text-14'
          disabled={setup === null}
          label='Activate workspace'
          loading={loading}
          suffixIcon='lucide:arrow-right'
          onClick={() => void handleSubmit()}
        />
        <Button
          color='gray'
          icon='lucide:arrow-left'
          label='Back'
          variant='ghost'
          onClick={back}
        />
      </div>
    </div>
  )
}

StepSeven.displayName = 'StepSeven'
export default StepSeven
