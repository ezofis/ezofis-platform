import { useLingui } from '@lingui/react/macro'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import talkToSales from '@/components/common/ask-ai/talkToSales'
import { formatPlanMoney, useStarterPlan } from '@/features/license/api'

/** Systems named on the Business & Enterprise card (product names are not translated). */
const ENTERPRISE_SYSTEMS = ['SAP', 'Oracle', 'Microsoft Dynamics', 'Salesforce']

/**
 * License page Plan → Upgrade plan: the same plan cards as the License page before payment. Starter is the current
 * plan; Business and Enterprise go to Talk to sales (the AI Assistant).
 */
export default function UpgradePlans({ yearly }: { yearly: boolean }) {
  const { t } = useLingui()
  // Business and Enterprise are quoted by EZOFIS: Talk to sales opens the AI Assistant with the question in its box.
  const askAboutPlans = () =>
    talkToSales(
      t`I'd like to talk to sales about a Business or Enterprise plan.`,
    )
  const askAboutMoreUsers = () =>
    talkToSales(
      t`We need more users than Starter includes. What are our options?`,
    )
  // Price, users and credits as Stripe holds them (api/license/billing/plan).
  const plan = useStarterPlan(true)
  const sp = plan.data
  const money = (cents: number) => {
    if (sp) return formatPlanMoney(cents, sp.currency)
    return plan.isError ? '—' : '…'
  }
  // The Stripe prices are per user.
  const monthlyPerUser = sp?.monthlyPerUser ?? 0
  const showYearly = yearly && sp?.annualPerUser != null
  const perUser =
    showYearly && sp?.annualPerUser ? sp.annualPerUser / 12 : monthlyPerUser
  const users = sp?.users ?? 0
  const credits = sp?.credits?.toLocaleString('en-US')

  return (
    <>
      <section className='pln-card'>
        <div className='pln-top'>
          <div className='pln-main'>
            <div className='pln-name'>
              <span className='pln-ic'>
                <Icon name='lucide:sparkles' variant='outline-white' />
              </span>
              <div>
                <h3>
                  Starter
                  <span className='pln-tag ok'>{t`Current plan`}</span>
                </h3>
                <p>{t`For teams starting with AI automation`}</p>
              </div>
            </div>
            <ul className='pln-feats'>
              {[
                sp ? t`${users} users` : null,
                credits ? t`${credits} AI credits / month` : null,
                t`Agentic workflows`,
                t`AI document management`,
              ]
                .filter((f): f is string => Boolean(f))
                .map((f) => (
                  <li key={f}>
                    <Icon name='lucide:check' />
                    {f}
                  </li>
                ))}
            </ul>
          </div>
          <div className='pln-price'>
            {showYearly && <s>{money(monthlyPerUser)}</s>}
            <b>{money(perUser)}</b>
            <span>
              {showYearly
                ? t`per user / month, billed yearly`
                : t`per user / month, billed monthly`}
            </span>
            <button
              className='pln-link'
              type='button'
              onClick={askAboutMoreUsers}
            >
              {sp ? t`Need more than ${users} users?` : t`Need more users?`}
            </button>
          </div>
        </div>
        <div className='pln-foot'>
          <p className='pln-due-note'>{t`This workspace is on Starter.`}</p>
          <Button
            className='pln-cta'
            label={t`Your current plan`}
            size='md'
            disabled
          />
        </div>
      </section>

      <section className='pln-ent'>
        <div className='pln-ent-top'>
          <span className='pln-ic'>
            <Icon name='lucide:building-2' />
          </span>
          <div className='pln-ent-text'>
            <h3>{t`Business & Enterprise plans`}</h3>
            <p>{t`For 25+ users, enterprise integrations and custom configuration.`}</p>
          </div>
          <Button
            className='pln-cta'
            icon='lucide:phone'
            label={t`Talk to sales`}
            size='md'
            onClick={askAboutPlans}
          />
        </div>
        <ul className='pln-chips'>
          {[
            ...ENTERPRISE_SYSTEMS,
            'Active Directory',
            t`Custom APIs`,
            t`Private cloud / on-premise`,
            t`Dedicated success manager`,
          ].map((chip) => (
            <li key={chip}>{chip}</li>
          ))}
        </ul>
      </section>
    </>
  )
}
