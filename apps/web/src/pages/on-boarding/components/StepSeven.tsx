import { useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { savePreQuestions } from '@/api/apiRouter'
import { refreshUserSession } from '@/api/v6/auth'
import Icon from '@/components/base/icon/Icon'
import InputRadioCard from '@/components/base/inputs/InputRadioCard'
import InputRadioIndicator from '@/components/base/inputs/InputRadioIndicator'
import showToast from '@/components/base/toast/showToast'
import { createSandbox } from '@/features/sandbox/api'
import {
  flag,
  launchSetup,
  PENDING_SETUP_KEY,
  type SetupChoice,
  START_IN_SANDBOX_KEY,
} from '@/features/sandbox/startInSandbox'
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
  icon: string
  id: SetupChoice
  lines: {
    bold?: string
    icon: string
    kind: 'ex' | 'ok' | 'pt'
    text: string
  }[]
  tag?: string
  title: string
}[] = [
  {
    answer: 'Accounts Payable Setup',
    desc: 'Automate a process end to end. AI agents read, check and route each step.',
    icon: 'lucide:bot',
    id: 'ap',
    lines: [
      {
        bold: 'Example:',
        icon: 'lucide:file-text',
        kind: 'ex',
        text: 'Accounts Payable',
      },
      {
        bold: 'Document Management included.',
        icon: 'lucide:folder-lock',
        kind: 'ok',
        text: 'Every file is kept in secure folders.',
      },
    ],
    tag: 'AI agents',
    title: 'Agentic Workflow',
  },
  {
    answer: 'DMS Folder Setup',
    desc: 'Set up repositories, index fields and storage for your documents.',
    icon: 'lucide:folder-cog',
    id: 'dms',
    lines: [
      {
        icon: 'lucide:circle-check',
        kind: 'pt',
        text: 'Versions, access rights, full-text search, sharing and e-signatures',
      },
      {
        bold: 'Agentic workflows stay available',
        icon: 'lucide:sparkles',
        kind: 'ok',
        text: 'once sign-up is complete.',
      },
    ],
    title: 'Document Management',
  },
]

/**
 * Last onboarding step, one page: what to set up (Agentic Workflow, e.g. Accounts Payable, or Document Management) and
 * where to start (Sandbox, recommended, or the live App). Sandbox: the sandbox is started now and the chosen setup
 * begins inside it (features/sandbox/SandboxOverlays); App: the setup starts in the App as before.
 */
const StepSeven = () => {
  const navigate = useNavigate()
  const answers = onBoardingStore((state) => state.answers)
  const setAnswer = onBoardingStore((state) => state.setAnswer)

  const [setup, setSetup] = useState<null | SetupChoice>(
    SETUPS.find((s) => s.answer === answers[SETUP_QUESTION])?.id ?? null,
  )
  const [env, setEnv] = useState<Env>(
    answers[WHERE_QUESTION] === 'App' ? 'app' : 'sandbox',
  )
  const [loading, setLoading] = useState(false)

  const chooseSetup = (id: SetupChoice) => {
    setSetup(id)
    setAnswer(SETUP_QUESTION, SETUPS.find((s) => s.id === id)!.answer)
  }
  const chooseEnv = (value: Env) => {
    setEnv(value)
    setAnswer(WHERE_QUESTION, value === 'app' ? 'App' : 'Sandbox')
  }

  const what = setup === 'dms' ? 'folders' : 'workflows and folders'
  const envCard =
    env === 'app'
      ? {
          desc: 'Your live workspace. Everything you set up is used by your team straight away.',
          icon: 'lucide:globe',
          points: [
            'Real users, real documents and real approvals',
            'Notifications and emails go to your team',
            'Switch to the Sandbox any time to test a change first',
          ],
          tag: 'Live',
          title: 'App',
        }
      : {
          desc: 'A safe practice space. Nothing reaches your live data or your team.',
          icon: 'lucide:flask-conical',
          points: [
            `Build and try ${what} with sample data`,
            'Run test requests and see how AI agents respond',
            'When you are happy, move your setup to the App in one step',
          ],
          tag: 'Recommended',
          title: 'Sandbox',
        }

  const handleSubmit = async () => {
    if (!setup) return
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
      if (env === 'sandbox') {
        // Start building the sandbox now; the App waits for it with a short loader, switches into it and starts
        // the chosen setup there.
        void createSandbox()
        flag.set(START_IN_SANDBOX_KEY, '1')
        flag.set(PENDING_SETUP_KEY, setup)
        goHome()
        return
      }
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
      setLoading(false)
    }
  }

  return (
    <>
      <StepHeader
        description='Choose where you want to start. You can always set up the other later from settings.'
        icon='lucide:rocket'
        title='What would you like to set up?'
      />

      <div aria-label='Setup type' className='space-y-3' role='radiogroup'>
        {SETUPS.map((s) => (
          <InputRadioCard
            checked={setup === s.id}
            key={s.id}
            onClick={() => chooseSetup(s.id)}
          >
            <div className='flex gap-3'>
              <div
                className={cn(
                  'flex size-10 shrink-0 items-center justify-center rounded-xl border transition-all',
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
                <div className='text-13/6 text-pretty text-gray-10'>
                  {s.desc}
                </div>
                <div className='obc-lines'>
                  {s.lines.map((l) => (
                    <span className={cn('obc-line', l.kind)} key={l.text}>
                      <Icon name={l.icon} />
                      <span>
                        {l.bold && <b>{l.bold}</b>} {l.text}
                      </span>
                    </span>
                  ))}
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
            style={{ transform: `translateX(${env === 'app' ? '100%' : '0'})` }}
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
            </button>
          ))}
        </div>

        <div className='obc-envcard' key={env}>
          <span className='obc-ic'>
            <Icon name={envCard.icon} />
          </span>
          <span className='obc-body'>
            <span className='flex items-center gap-2 text-13 font-medium tracking-tight text-gray-13'>
              {envCard.title}
              <span className={cn('obc-tag', env === 'app' ? 'live' : 'rec')}>
                {envCard.tag}
              </span>
            </span>
            <span className='text-13/6 text-pretty text-gray-10'>
              {envCard.desc}
            </span>
            <span className='obc-lines'>
              {envCard.points.map((p) => (
                <span className='obc-line pt' key={p}>
                  <Icon name='lucide:circle-check' />
                  <span>{p}</span>
                </span>
              ))}
            </span>
          </span>
        </div>

        <p className='obc-hint'>
          <Icon name='lucide:info' />
          <span>
            New to EZOFIS? Start in the <b>Sandbox</b>, then move your setup to
            the <b>App</b> when it is ready.
          </span>
        </p>
      </div>

      <StepFooter
        disabled={setup === null}
        loading={loading}
        onNext={handleSubmit}
      />
    </>
  )
}

StepSeven.displayName = 'StepSeven'
export default StepSeven
