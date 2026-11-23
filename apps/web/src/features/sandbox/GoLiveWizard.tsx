import { useLingui } from '@lingui/react/macro'
import { useEffect, useMemo, useState } from 'react'
import { getRepositorys } from '@/api/v6/folder/folder'
import { getUsersUncancelled } from '@/api/v6/user'
import workflowsApiV6 from '@/api/v6/workflows'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import Modal from '@/components/base/Modal'
import showToast from '@/components/base/toast/showToast'
import authUserStore from '@/stores/authUserStore'
import cn from '@/utils/cn'
import type { GoLivePlan } from './api'
import { moveToApp } from './api'
import useSandboxStore from './useSandboxStore'

type Named = { id: string; name: string }
type Person = { email: string; name: string; role: string }

const PLAN_MIN: Record<GoLivePlan, number> = {
  Business: 25,
  Enterprise: 100,
  Starter: 1,
}

type RawFolder = Record<string, unknown>

const toList = (raw: unknown): RawFolder[] => {
  if (Array.isArray(raw)) return raw
  const r = raw as { data?: unknown; items?: unknown } | null
  if (Array.isArray(r?.items)) return r.items
  if (Array.isArray(r?.data)) return r.data
  return []
}

/** Move to App (self-serve go-live): 1 What moves, 2 Users, 3 Connections, 4 Plan, 5 Review → Move to App now. */
const GoLiveWizard = () => {
  const { t } = useLingui()
  const setOpen = useSandboxStore((s) => s.setOpen)
  const session = authUserStore((s) => s.session)
  const myEmail = (session?.email ?? '').toLowerCase()

  const [step, setStep] = useState(0)
  const [workflows, setWorkflows] = useState<Named[]>([])
  const [folders, setFolders] = useState<Named[]>([])
  const [people, setPeople] = useState<Person[]>([])
  const [selW, setSelW] = useState<Record<string, boolean>>({})
  const [selF, setSelF] = useState<Record<string, boolean>>({})
  const [selU, setSelU] = useState<Record<string, boolean>>({})
  const [ack, setAck] = useState(false)
  const [plan, setPlan] = useState<GoLivePlan>('Starter')
  const [users, setUsers] = useState(1)
  const [sending, setSending] = useState(false)

  useEffect(() => {
    void (async () => {
      const [w, f, u] = await Promise.all([
        workflowsApiV6.getWorkflows(),
        getRepositorys(),
        getUsersUncancelled(),
      ])
      const wf = (w.data?.items ?? []).map((x) => ({
        id: String(x.id),
        name: x.name || t`Untitled workflow`,
      }))
      setWorkflows(wf)
      setSelW(Object.fromEntries(wf.map((x) => [x.id, true])))
      setFolders(
        toList(f.data).map((x) => ({
          id: String(x.id ?? x.repositoryId ?? x.name),
          name: String(x.name ?? x.repositoryName ?? x.title ?? ''),
        })),
      )
      const ppl = (u.data ?? []).map((x) => ({
        email: x.email,
        name:
          x.displayName ||
          [x.firstName, x.lastName].filter(Boolean).join(' ') ||
          x.email,
        role: x.role,
      }))
      setPeople(ppl)
      setSelU(Object.fromEntries(ppl.map((p) => [p.email.toLowerCase(), true])))
    })()
  }, [t])

  const chosenW = workflows.filter((w) => selW[w.id])
  const chosenF = folders.filter((f) => selF[f.id])
  const chosenU = people.filter(
    (p) => selU[p.email.toLowerCase()] || p.email.toLowerCase() === myEmail,
  )
  useEffect(
    () => setUsers((n) => Math.max(n, chosenU.length, 1)),
    [chosenU.length],
  )

  const planError = useMemo(() => {
    if (plan === 'Starter' && users > 10)
      return t`Starter allows up to 10 users. Choose Business for more.`
    if (users < PLAN_MIN[plan])
      return t`${plan} starts at ${PLAN_MIN[plan]} users.`
    return ''
  }, [plan, users, t])

  const close = () => setOpen({ wizardOpen: false })

  const send = async () => {
    setSending(true)
    const { data, error } = await moveToApp({
      folders: chosenF.map((f) => f.name),
      inviteEmails: chosenU.map((u) => u.email),
      plan,
      users,
      workflows: chosenW.map((w) => w.name),
    })
    setSending(false)
    if (!data) {
      showToast({ message: error, variant: 'error' })
      return
    }
    setOpen({ moveOpen: true, viewOnly: false, wizardOpen: false })
  }

  const steps = [
    { icon: 'lucide:workflow', label: t`What moves to App` },
    { icon: 'lucide:users', label: t`Users` },
    { icon: 'lucide:arrow-left-right', label: t`Connections` },
    { icon: 'lucide:badge-check', label: t`Plan` },
    { icon: 'lucide:eye', label: t`Review` },
  ]
  const canNext =
    (step !== 0 || chosenW.length + chosenF.length > 0) &&
    (step !== 2 || ack) &&
    (step !== 3 || !planError)

  const connections = [
    {
      icon: 'lucide:mail',
      name: t`Email inboxes`,
      use: t`Workflows that read documents from mail`,
    },
    {
      icon: 'lucide:cloud',
      name: t`Cloud storage (OneDrive, Google Drive, GCP)`,
      use: t`Folders stored outside EZOFIS`,
    },
    {
      icon: 'lucide:arrow-left-right',
      name: t`ERP connections`,
      use: t`Workflows that post to or read from an ERP`,
    },
    {
      icon: 'lucide:key-round',
      name: t`API keys and webhooks`,
      use: t`Integrations`,
    },
  ]

  return (
    <Modal closeOnInteractOutside={false} width={980} opened onClose={close}>
      <div className='flex h-[min(640px,calc(100dvh-7rem))] flex-col'>
        <div className='flex items-start justify-between gap-4 px-5 py-3.5'>
          <div>
            <h1 className='text-18 font-semibold text-gray-13'>{t`Move to App`}</h1>
            <p className='text-12.5 text-gray-10'>
              {t`Copy your setup to your new App. Test documents stay in the sandbox.`}
            </p>
          </div>
          <Button
            color='gray'
            icon='lucide:x'
            label={t`Cancel`}
            size='md'
            variant='outline'
            onClick={close}
          />
        </div>

        <nav aria-label={t`Move to App steps`} className='gl-steps'>
          {steps.map((s, k) => (
            <button
              aria-current={k === step ? 'step' : undefined}
              className={cn('gl-st', k < step && 'done', k === step && 'cur')}
              disabled={k >= step}
              key={s.label}
              type='button'
              onClick={() => setStep(k)}
            >
              <span className='dot'>
                <Icon name={k < step ? 'lucide:check' : s.icon} />
              </span>
              <b>{s.label}</b>
            </button>
          ))}
        </nav>

        <div className='grid min-h-0 flex-1 content-start gap-3 overflow-auto px-6 py-5'>
          {step === 0 && (
            <>
              <p className='text-13 text-gray-11'>{t`Pick the workflows and folders to move to App.`}</p>
              <div className='gl-sec'>{t`Workflows`}</div>
              {workflows.length === 0 && (
                <p className='text-13 text-gray-10'>{t`No workflows yet.`}</p>
              )}
              {workflows.map((w) => (
                <div className={cn('gl-wf', selW[w.id] && 'on')} key={w.id}>
                  <label className='gl-row'>
                    <input
                      checked={!!selW[w.id]}
                      type='checkbox'
                      onChange={(e) =>
                        setSelW({ ...selW, [w.id]: e.target.checked })
                      }
                    />
                    <Icon className='text-gray-10' name='lucide:workflow' />
                    <b>{w.name}</b>
                    <span className='gl-tag'>{t`workflow`}</span>
                  </label>
                </div>
              ))}
              <div className='gl-sec'>{t`Folders`}</div>
              {folders.map((f) => (
                <label className='gl-row' key={f.id}>
                  <input
                    checked={!!selF[f.id]}
                    type='checkbox'
                    onChange={(e) =>
                      setSelF({ ...selF, [f.id]: e.target.checked })
                    }
                  />
                  <Icon className='text-gray-10' name='lucide:folder' />
                  {t`Folder: ${f.name}`}
                </label>
              ))}
            </>
          )}

          {step === 1 && (
            <>
              <p className='text-13 text-gray-11'>{t`Who should get access to App? They sign in with the same email and password as in the sandbox.`}</p>
              <table className='gl-tbl'>
                <thead>
                  <tr>
                    <th>{t`Add to App`}</th>
                    <th>{t`Name`}</th>
                    <th>{t`Email`}</th>
                    <th>{t`Role`}</th>
                  </tr>
                </thead>
                <tbody>
                  {people.map((p) => {
                    const key = p.email.toLowerCase()
                    const me = key === myEmail
                    return (
                      <tr key={key}>
                        <td>
                          <input
                            checked={me || !!selU[key]}
                            disabled={me}
                            type='checkbox'
                            onChange={(e) =>
                              setSelU({ ...selU, [key]: e.target.checked })
                            }
                          />
                        </td>
                        <td className='font-medium'>{p.name}</td>
                        <td>{p.email}</td>
                        <td>{p.role}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </>
          )}

          {step === 2 && (
            <>
              <div className='sbx-callout'>
                <b>{t`Not copied to App.`}</b>{' '}
                {t`Connect these again after the move.`}
              </div>
              {connections.map((c) => (
                <div className='gl-conn' key={c.name}>
                  <Icon className='text-gray-10' name={c.icon} />
                  <div>
                    <b>{c.name}</b>
                    <small>{c.use}</small>
                  </div>
                  <span className='st'>{t`Set up again in App`}</span>
                </div>
              ))}
              <label className={cn('gl-ack', ack && 'ok')}>
                <input
                  checked={ack}
                  type='checkbox'
                  onChange={(e) => setAck(e.target.checked)}
                />
                {t`I will connect these again in App.`}
              </label>
            </>
          )}

          {step === 4 && (
            <>
              <p className='text-13 text-gray-11'>{t`This is what your App gets:`}</p>
              <div className='gl-sum'>
                <div>
                  <b>{chosenF.length}</b>
                  <span>{t`Folders`}</span>
                </div>
                <div>
                  <b>{chosenW.length}</b>
                  <span>{t`Workflows`}</span>
                </div>
                <div>
                  <b>{chosenU.length}</b>
                  <span>{t`Users`}</span>
                </div>
                <div>
                  <b>{connections.length}</b>
                  <span>{t`Connections to set up`}</span>
                </div>
              </div>
              <div className='grid gap-1 rounded-lg border border-gray-3 p-3 text-13'>
                <div>
                  <span className='text-gray-10'>{t`Plan`}: </span>
                  <b>
                    {plan} · {users} {t`users`}
                  </b>
                </div>
                <div>
                  <span className='text-gray-10'>{t`Workflows`}: </span>
                  <b>{chosenW.map((w) => w.name).join(', ') || '—'}</b>
                </div>
                <div>
                  <span className='text-gray-10'>{t`Folders`}: </span>
                  <b>{chosenF.map((f) => f.name).join(', ') || '—'}</b>
                </div>
                <div>
                  <span className='text-gray-10'>
                    {t`Documents and test requests`}:{' '}
                  </span>
                  <b>{t`Stay in sandbox`}</b>
                </div>
              </div>
            </>
          )}

          {step === 3 && (
            <>
              <div className='pc-head'>
                <div>
                  <h2>{t`Choose your plan`}</h2>
                  <p>{t`Pick what fits your team today. You can change it any time.`}</p>
                </div>
                <span className='pc-free'>
                  <Icon name='lucide:shield-check' />
                  {t`No payment needed now`}
                </span>
              </div>
              <div aria-label={t`Plan`} className='pc-grid' role='radiogroup'>
                {(
                  [
                    {
                      credits: t`1,500 AI credits / month`,
                      desc: t`For small teams`,
                      features: [
                        t`Folders, forms and workflows`,
                        t`AI document processing`,
                        t`Credits shared by all users`,
                      ],
                      icon: 'lucide:sparkles',
                      id: 'Starter',
                      users: t`Up to 10 users`,
                    },
                    {
                      credits: t`60,000+ AI credits / year`,
                      desc: t`For growing teams`,
                      features: [
                        t`Everything in Starter`,
                        t`Multi-agent workflows`,
                        t`API access and ERP connectors`,
                        t`1 external portal`,
                      ],
                      icon: 'lucide:briefcase-business',
                      id: 'Business',
                      popular: true,
                      users: t`From 25 users`,
                    },
                    {
                      credits: t`300,000+ AI credits / year`,
                      desc: t`For large or regulated teams`,
                      features: [
                        t`Everything in Business`,
                        t`SSO / SAML`,
                        t`Advanced audit and retention`,
                        t`Cloud, hybrid or on-premise`,
                      ],
                      icon: 'lucide:building-2',
                      id: 'Enterprise',
                      users: t`From 100 users`,
                    },
                  ] as {
                    credits: string
                    desc: string
                    features: string[]
                    icon: string
                    id: GoLivePlan
                    popular?: boolean
                    users: string
                  }[]
                ).map((c) => (
                  <label
                    key={c.id}
                    className={cn(
                      'pc-card',
                      plan === c.id && 'on',
                      c.popular && 'pop',
                    )}
                  >
                    <input
                      checked={plan === c.id}
                      name='glPlan'
                      type='radio'
                      onChange={() => {
                        setPlan(c.id)
                        setUsers((n) => Math.max(n, PLAN_MIN[c.id]))
                      }}
                    />
                    {c.popular && (
                      <span className='pc-badge'>{t`Most popular`}</span>
                    )}
                    <div className='pc-top'>
                      <span className='pc-ic'>
                        <Icon name={c.icon} />
                      </span>
                      <span className='pc-title'>
                        <b className='pc-name'>{c.id}</b>
                        <span className='pc-desc'>{c.desc}</span>
                      </span>
                      <span aria-hidden='true' className='pc-radio'>
                        {plan === c.id && <Icon name='lucide:check' />}
                      </span>
                    </div>
                    <div className='pc-stats'>
                      <span>
                        <Icon name='lucide:users' />
                        {c.users}
                      </span>
                      <span>
                        <Icon name='lucide:zap' />
                        {c.credits}
                      </span>
                    </div>
                    <ul className='pc-feat'>
                      {c.features.map((f) => (
                        <li key={f}>
                          <Icon name='lucide:check' />
                          {f}
                        </li>
                      ))}
                    </ul>
                  </label>
                ))}
              </div>
              <div className='pc-users'>
                <div>
                  <b>{t`Number of users`}</b>
                  <span>{t`${chosenU.length} people are added in step 2. You can add more later.`}</span>
                </div>
                <div className='pc-step'>
                  <button
                    aria-label={t`Fewer users`}
                    disabled={users <= 1}
                    type='button'
                    onClick={() => setUsers((n) => Math.max(1, n - 1))}
                  >
                    <Icon name='lucide:minus' />
                  </button>
                  <input
                    aria-label={t`Number of users`}
                    min={1}
                    type='number'
                    value={users}
                    onChange={(e) =>
                      setUsers(Math.max(1, Number(e.target.value) || 1))
                    }
                  />
                  <button
                    aria-label={t`More users`}
                    type='button'
                    onClick={() => setUsers((n) => n + 1)}
                  >
                    <Icon name='lucide:plus' />
                  </button>
                </div>
              </div>
              {planError && (
                <div
                  className='sbx-callout'
                  style={{
                    background: 'var(--bad-soft)',
                    borderColor: '#fca5a5',
                  }}
                >
                  {planError}
                </div>
              )}
              <p className='pc-note'>
                {t`Your App is created right away. The plan is saved for your license and can be changed later in License & Subscription.`}
              </p>
            </>
          )}
        </div>

        <div className='flex items-center justify-between border-t border-gray-3 px-5 py-2.5'>
          <span className='text-12 text-gray-10'>{t`Step ${step + 1} of ${steps.length}`}</span>
          <span className='flex gap-2'>
            {step > 0 ? (
              <Button
                color='gray'
                label={t`Back`}
                size='lg'
                variant='outline'
                onClick={() => setStep(step - 1)}
              />
            ) : (
              <Button
                color='gray'
                label={t`Cancel`}
                size='lg'
                variant='outline'
                onClick={close}
              />
            )}
            <Button
              disabled={!canNext}
              label={step < steps.length - 1 ? t`Next` : t`Move to App now`}
              loading={sending}
              size='lg'
              variant='solid'
              onClick={() =>
                step < steps.length - 1 ? setStep(step + 1) : send()
              }
            />
          </span>
        </div>
      </div>
    </Modal>
  )
}

export default GoLiveWizard
