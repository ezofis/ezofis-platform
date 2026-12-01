import { useLingui } from '@lingui/react/macro'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import useRequestDemoStore from '@/layouts/app/stores/useRequestDemoStore'

/** Starter list price per user / month, the annual discount and what Starter includes (same as the License page). */
const STARTER_PRICE = 21
const ANNUAL_DISCOUNT = 0.15
const STARTER_USERS = 10
const STARTER_CREDITS = 1500

/** Systems named on the Business & Enterprise card (product names are not translated). */
const ENTERPRISE_SYSTEMS = ['SAP', 'Oracle', 'Microsoft Dynamics', 'Salesforce']

const money = (n: number) =>
  new Intl.NumberFormat('en-US', {
    currency: 'USD',
    maximumFractionDigits: n % 1 ? 2 : 0,
    minimumFractionDigits: n % 1 ? 2 : 0,
    style: 'currency',
  }).format(n)

/**
 * License page Plan → Upgrade plan: the same plan cards as the License page before payment. Starter is the current
 * plan; Business and Enterprise go to the Talk to sales form.
 */
export default function UpgradePlans({ yearly }: { yearly: boolean }) {
  const { t } = useLingui()
  const openDemoForm = useRequestDemoStore((s) => s.openDemoForm)
  const talkToSales = () =>
    openDemoForm({
      category: 'support',
      focusDescription: true,
      priority: 'high',
    })
  const perUser = yearly
    ? +(STARTER_PRICE * (1 - ANNUAL_DISCOUNT)).toFixed(2)
    : STARTER_PRICE
  const credits = STARTER_CREDITS.toLocaleString('en-US')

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
                t`${STARTER_USERS} users`,
                t`${credits} AI credits / month`,
                t`Agentic workflows`,
                t`AI document management`,
              ].map((f) => (
                <li key={f}>
                  <Icon name='lucide:check' />
                  {f}
                </li>
              ))}
            </ul>
          </div>
          <div className='pln-price'>
            {yearly && <s>{money(STARTER_PRICE)}</s>}
            <b>{money(perUser)}</b>
            <span>
              {yearly
                ? t`per user / month, billed yearly`
                : t`per user / month, billed monthly`}
            </span>
            <button className='pln-link' type='button' onClick={talkToSales}>
              {t`Need more than ${STARTER_USERS} users?`}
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
            onClick={talkToSales}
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
