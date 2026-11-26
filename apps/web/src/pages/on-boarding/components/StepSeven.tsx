import { useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { savePreQuestions } from '@/api/apiRouter'
import { refreshUserSession } from '@/api/v6/auth'
import Icon from '@/components/base/icon/Icon'
import InputRadioCard from '@/components/base/inputs/InputRadioCard'
import InputRadioIndicator from '@/components/base/inputs/InputRadioIndicator'
import showToast from '@/components/base/toast/showToast'
import {
  createSandbox,
  getSandboxJob,
  getSandboxStatus,
  goLive,
} from '@/features/sandbox/api'
import {
  flag,
  launchSetup,
  PENDING_SETUP_KEY,
  type SetupChoice,
  START_IN_SANDBOX_KEY,
} from '@/features/sandbox/startInSandbox'
import useSandboxStore from '@/features/sandbox/useSandboxStore'
import authUserStore from '@/stores/authUserStore'
import cn from '@/utils/cn'
import onBoardingStore from '../stores/onBoardingStore'
import StepFooter from './StepFooter'
import StepHeader from './StepHeader'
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
    desc: 'Automate a process end to end. AI agents read, check and route each step.',
    example: 'Accounts Payable',
    icon: 'lucide:bot',
    id: 'ap',
    tag: 'AI agents',
    title: 'Agentic Workflow',
  },
  {
    answer: 'DMS Folder Setup',
    desc: 'Set up folders, index fields and storage for your documents.',
    icon: 'lucide:folder-cog',
    id: 'dms',
    title: 'Document Management',
  },
]

/** The setup that is not `id`, named on a card as also available. */
const otherSetup = (id: SetupChoice) => SETUPS.find((o) => o.id !== id)!

/** One line under the Sandbox / App switch, instead of a card of its own (keeps the page short). */
const ENV_NOTES: Record<Env, string> = {
  app: 'Your live workspace, used by your team straight away (7-day free trial). A sandbox with the same setup is created too.',
  sandbox:
    'Practise safely with sample data. Nothing reaches your live data or your team.',
}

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
  const answers = onBoardingStore((state) => state.answers)
  const setAnswer = onBoardingStore((state) => state.setAnswer)

  // Agentic Workflow is the default. It is saved when the user continues, also if they never touch the cards.
  const [setup, setSetup] = useState<null | SetupChoice>(
    SETUPS.find((s) => s.answer === answers[SETUP_QUESTION])?.id ?? 'ap',
  )
  const [env, setEnv] = useState<Env>(
    answers[WHERE_QUESTION] === 'App' ? 'app' : 'sandbox',
  )
  const [loading, setLoading] = useState(false)
  // Sign-up starts in a sandbox (one workspace). Picking App here creates the live App now as well (two workspaces:
  // App + a sandbox with the same setup) and the chosen setup starts in the App.
  const [inSandbox, setInSandbox] = useState(false)
  useEffect(() => {
    void getSandboxStatus().then(({ data }) =>
      setInSandbox(data?.environment === 'sandbox'),
    )
  }, [])

  const chooseSetup = (id: SetupChoice) => {
    setSetup(id)
    setAnswer(SETUP_QUESTION, SETUPS.find((s) => s.id === id)!.answer)
  }
  const chooseEnv = (value: Env) => {
    setEnv(value)
    setAnswer(WHERE_QUESTION, value === 'app' ? 'App' : 'Sandbox')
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
      if (inSandbox && env === 'app') {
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
      if (!inSandbox && env === 'app') {
        // Already in a live App (older sign-ups): also create its sandbox with the same setup, in the background.
        void createSandbox()
      }
      if (env === 'sandbox' && !inSandbox) {
        // Start building the sandbox now; the App waits for it with a short loader, switches into it and starts
        // the chosen setup there.
        void createSandbox()
        flag.set(START_IN_SANDBOX_KEY, '1')
        flag.set(PENDING_SETUP_KEY, setup)
        leaving = true
        goHome()
        return
      }
      leaving = true
      launchSetup(setup, goHome)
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

  return (
    <div className='flex flex-col gap-4'>
      <StepHeader
        description='Choose where to start. You can set up the other later from settings.'
        icon='lucide:rocket'
        title='What would you like to set up?'
      />

      <div aria-label='Setup type' className='space-y-3' role='radiogroup'>
        {SETUPS.map((s) => (
          <InputRadioCard
            checked={setup === s.id}
            className='obc-card'
            key={s.id}
            onClick={() => chooseSetup(s.id)}
          >
            <div className='flex gap-3'>
              <div
                className={cn(
                  'obc-icbox flex size-10 shrink-0 items-center justify-center rounded-xl border transition-all',
                  setup === s.id
                    ? 'border-primary-3 bg-primary-2 text-primary-11'
                    : 'border-gray-2 bg-gray-1 text-gray-11',
                )}
              >
                <Icon className='size-5' name={s.icon} />
              </div>
              <div className='min-w-0 flex-1 space-y-1 text-13'>
                <div className='flex items-center gap-2 font-medium tracking-tight text-gray-13'>
                  {s.title}
                  {s.tag && <span className='obc-tag ai'>{s.tag}</span>}
                </div>
                <div className='text-13/5 text-pretty text-gray-10'>
                  {s.desc}
                </div>
                {s.example && (
                  <div className='obc-example'>
                    <Icon name='lucide:file-text' />
                    <span>
                      <b>Example:</b> {s.example}
                    </span>
                  </div>
                )}
                <div className='obc-also'>
                  <Icon name={otherSetup(s.id).icon} />
                  <span>
                    You can also configure <b>{otherSetup(s.id).title}</b>.
                  </span>
                </div>
              </div>
              <div className='flex size-5 items-center justify-center self-start'>
                <InputRadioIndicator checked={setup === s.id} />
              </div>
            </div>
          </InputRadioCard>
        ))}
      </div>

      <div className='obc-env'>
        <p className='obc-label'>{WHERE_QUESTION}</p>
        <div aria-label='Environment' className='obc-toggle' role='radiogroup'>
          <span
            className='obc-thumb'
            style={{
              transform: `translateX(${env === 'app' ? '100%' : '0'})`,
            }}
          />
          {(['sandbox', 'app'] as const).map((value) => (
            <button
              aria-checked={env === value}
              className='obc-envbtn'
              key={value}
              role='radio'
              type='button'
              onClick={() => chooseEnv(value)}
            >
              <Icon
                name={value === 'app' ? 'lucide:globe' : 'lucide:flask-conical'}
              />
              {value === 'app' ? 'App' : 'Sandbox'}
              {value === 'sandbox' && (
                <span className='obc-tag rec'>Recommended</span>
              )}
            </button>
          ))}
        </div>

        <p className='obc-envnote' key={env}>
          <Icon name='lucide:info' />
          <span>{ENV_NOTES[env]}</span>
        </p>
      </div>

      <StepFooter
        disabled={setup === null}
        loading={loading}
        onNext={handleSubmit}
      />
    </div>
  )
}

StepSeven.displayName = 'StepSeven'
export default StepSeven
