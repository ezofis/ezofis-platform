import { useEffect, useState } from 'react'
import Icon from '@/components/base/icon/Icon'
import useSandboxStore from '@/features/sandbox/useSandboxStore'
import authUserStore from '@/stores/authUserStore'
import './setupFlow.css'

interface Props {
  /** Where the workspace opens: the Sandbox or the live App. */
  env: 'app' | 'sandbox'
  /** The work has finished and the next page opens now: the bar fills to 100%. */
  done?: boolean
  /** Agentic Workflow (ap) or Document Management (dms). */
  setup: 'ap' | 'dms' | null
  /** Shown in preview only: closes the screen again. */
  onClose?: () => void
}

const RECS = [
  [
    'lucide:circle-play',
    '2-minute guided tour',
    'Upload, search and automate your first task.',
  ],
  [
    'lucide:file-text',
    'Upload your first documents',
    'Drag & drop — AI auto-tags and indexes them.',
  ],
  [
    'lucide:notepad-text',
    'Build a smart form',
    'Collect data with AI-assisted forms.',
  ],
]

/** "Your workspace is active" (sign-up design): shown while the workspace opens after Activate workspace. */
const LaunchScreen = ({ done = false, env, setup, onClose }: Props) => {
  // Read once when the screen opens: signing in to the new account can clear the sign-up details.
  const [{ company, first }] = useState(() => {
    const data = authUserStore.getState().signUpUserData
    return {
      company: String(data.organisation || ''),
      first: String(data.firstName || ''),
    }
  })
  // Follows the real work: creeps towards 92% while the workspace is being set up (never "done" early);
  // the page moves on when the API finishes.
  const [creep, setCreep] = useState(6)
  useEffect(() => {
    const id = setInterval(
      () => setCreep((p) => (p >= 92 ? p : p + (92 - p) * 0.045)),
      400,
    )
    return () => clearInterval(id)
  }, [])
  // The work is done and the page is about to open (the sandbox store is switching workspace, or the caller says so):
  // fill the bar, so it ends full instead of being cut off part-way.
  const switching = useSandboxStore((s) => s.switching)
  const pct = done || switching ? 100 : creep

  const what =
    setup === 'dms' ? 'Smart document repository' : 'Accounts Payable agent'

  return (
    <div className='sf-launch'>
      <div className='sf-launch-ring'>
        <Icon name='lucide:check' />
      </div>
      <h1 className='text-20/7 font-semibold text-gray-13'>
        Your workspace is active{first ? `, ${first}` : ''}!
      </h1>
      <p className='mt-1.5 text-13/5 text-gray-11'>
        Opening the <b className='font-semibold text-gray-13'>{what}</b> in your{' '}
        {env === 'app' ? 'live workspace' : 'Sandbox'}
        {company ? ` for ${company}` : ''}…
      </p>
      <div className='sf-launch-bar'>
        <i style={{ width: `${pct}%` }} />
      </div>
      <div className='sf-launch-recs'>
        {RECS.map(([icon, title, desc]) => (
          <div className='sf-rec' key={title}>
            <span className='sf-rec-head'>
              <span className='sf-rec-ico'>
                <Icon name={icon} />
              </span>
              <b>{title}</b>
            </span>
            <span className='sf-rec-d'>{desc}</span>
          </div>
        ))}
      </div>
      {onClose && (
        <button
          className='mt-5 text-13 font-medium text-primary-9 transition-colors hover:text-primary-10'
          type='button'
          onClick={onClose}
        >
          Close preview
        </button>
      )}
    </div>
  )
}

LaunchScreen.displayName = 'LaunchScreen'
export default LaunchScreen
