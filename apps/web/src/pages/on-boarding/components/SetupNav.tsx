import Icon from '@/components/base/icon/Icon'
import authUserStore from '@/stores/authUserStore'
import cn from '@/utils/cn'
import './setupFlow.css'

interface Props {
  /** 0 Email verified · 1 Account · 2 Personalize · 3 Activate */
  active: number
  /** "Google" / "Microsoft" when the email came from that sign-in. */
  provider?: string
  /** Personalize was skipped with nothing answered. */
  skipped?: boolean
}

/** Sign-up progress in the EZOFIS workflow style: ✓ done › ② current › ③ next. */
const PROVIDERS: Record<string, string> = {
  GOOGLE: 'Google',
  MICROSOFT: 'Microsoft',
}

const SetupNav = ({ active, provider: given, skipped }: Props) => {
  // The same first step on every screen, also where the caller does not pass the provider.
  const loginType = authUserStore((s) => s.signUpUserData.loginType)
  const provider = given ?? PROVIDERS[String(loginType || '').toUpperCase()]
  const items: { done?: string; label: string; note?: string }[] = [
    { label: provider ? `Signed in with ${provider}` : 'Email verified' },
    { label: 'Account', note: 'Required' },
    {
      done: skipped ? 'Personalize · skipped' : 'Personalized',
      label: 'Personalize',
      note: 'Optional',
    },
    { label: 'Activate' },
  ]

  return (
    <nav aria-label='Setup progress' className='sf-wf'>
      {items.map((it, i) => {
        const state = i < active ? 'done' : i === active ? 'cur' : 'next'
        return (
          <span className='contents' key={it.label}>
            {i > 0 && (
              <span className='sf-wf-sep'>
                <Icon name='lucide:chevron-right' />
              </span>
            )}
            <span
              aria-current={state === 'cur' ? 'step' : undefined}
              className={cn('sf-wf-i', state)}
            >
              <span className={cn('sf-wf-dot', state === 'done' && 'ok')}>
                {state === 'done' ? <Icon name='lucide:check' /> : i + 1}
              </span>
              {state === 'done' ? (it.done ?? it.label) : it.label}
              {state === 'cur' && it.note && (
                <span className='sf-wf-m'>· {it.note}</span>
              )}
            </span>
          </span>
        )
      })}
    </nav>
  )
}

SetupNav.displayName = 'SetupNav'
export default SetupNav
