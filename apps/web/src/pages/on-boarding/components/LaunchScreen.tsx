import { useEffect, useState } from 'react'
import Icon from '@/components/base/icon/Icon'
import authUserStore from '@/stores/authUserStore'
import './setupFlow.css'

interface Props {
  /** Agentic Workflow (ap) or Document Management (dms). */
  setup: 'ap' | 'dms' | null
  /** Shown in preview only: closes the screen again. */
  onClose?: () => void
}

/** "Your workspace is active" (sign-up design): shown while the workspace opens after Activate workspace. */
const LaunchScreen = ({ setup, onClose }: Props) => {
  const first = authUserStore((s) => s.signUpUserData.firstName) || ''
  const company = authUserStore((s) => s.signUpUserData.organisation) || ''
  // Follows the real work: creeps towards 92% while the workspace is being set up (never "done" early);
  // the page moves on when the API finishes.
  const [pct, setPct] = useState(6)
  useEffect(() => {
    const id = setInterval(
      () => setPct((p) => (p >= 92 ? p : p + (92 - p) * 0.045)),
      400,
    )
    return () => clearInterval(id)
  }, [])

  const what = setup === 'dms' ? 'AI Document Management' : 'Agentic Workflow'
  const recs =
    setup === 'dms'
      ? [
          [
            'lucide:folder-cog',
            'Smart document repository',
            'Folders with AI index fields, ready to fill.',
          ],
          [
            'lucide:scan-text',
            'AI extraction',
            'Every upload is classified and made searchable.',
          ],
          [
            'lucide:users',
            'Invite your team',
            'Share folders and set who sees what.',
          ],
        ]
      : [
          [
            'lucide:bot',
            'Accounts Payable agent',
            'Reads invoices, matches POs and routes approvals.',
          ],
          [
            'lucide:file-text',
            'Sample invoices',
            'Watch the agent work before using your own.',
          ],
          [
            'lucide:users',
            'Invite your team',
            'Add approvers when you are ready.',
          ],
        ]

  return (
    <div className='sf-launch'>
      <div className='sf-launch-ring'>
        <Icon name='lucide:check' />
      </div>
      <h1 className='text-20/7 font-semibold text-gray-13'>
        Your workspace is active{first ? `, ${first}` : ''}!
      </h1>
      <p className='mt-1.5 text-13/5 text-gray-11'>
        Opening <b className='font-semibold text-gray-13'>{what}</b> with sample
        data{company ? ` for ${company}` : ''}…
      </p>
      <div className='sf-launch-bar'>
        <i style={{ width: `${pct}%` }} />
      </div>
      <div className='sf-launch-recs'>
        {recs.map(([icon, title, desc]) => (
          <div className='sf-rec' key={title}>
            <span className='sf-rec-ico'>
              <Icon name={icon} />
            </span>
            <span>
              <b>{title}</b>
              <span>{desc}</span>
            </span>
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
