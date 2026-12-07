import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { useEffect, useState } from 'react'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputCheckboxCard from '@/components/base/inputs/InputCheckboxCard'
import InputText from '@/components/base/inputs/InputText'
import cn from '@/utils/cn'
import useBuildWithCodeStore from '../../stores/useBuildWithCodeStore'
import useWorkflowStore from '../../stores/useWorkflowStore'
import {
  CODING_APPS,
  type CodingApp,
  MCP_FILES,
  MCP_SCOPES,
  MCP_SNIPPETS,
  MCP_TOOLS,
  type McpScope,
  SAMPLE_KEY,
  SKILL_SNIPPETS,
} from '../../utils/buildWithCode'
import showNotConnected from '../ask-ai/showNotConnected'

type StepNo = 1 | 2 | 3 | 4 | 5

/**
 * "Build with code": a five-step guide to connecting a coding agent (Claude
 * Code, Cursor, Copilot…) to this workflow through the EZOFIS MCP server.
 * UI only for now: Create key, Test connection and Revoke show a "not
 * connected yet" toast, and the key shown is a sample.
 */
export default function BuildWithCodePanel() {
  const { t } = useLingui()
  const close = useBuildWithCodeStore((s) => s.close)
  const [step, setStep] = useState<StepNo>(1)
  const [app, setApp] = useState<CodingApp>('claude')
  const appName = CODING_APPS.find((a) => a.id === app)?.name ?? ''
  const workflowLabel =
    useWorkflowStore((s) => s.workflowName) || t`this workflow`
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close])

  const steps: { lead: string; short: string; sub: string; title: string }[] = [
    {
      lead: t`Pick where you write code. The next steps show the exact setup for it.`,
      short: t`Tool`,
      sub: t`Claude, Cursor, Copilot…`,
      title: t`Choose your tool`,
    },
    {
      lead: t`The key lets your tool act as you, with only the rights you tick.`,
      short: t`Key`,
      sub: t`Scoped, shown once`,
      title: t`Create an API key`,
    },
    {
      lead: t`Add the server to ${appName}, then test the connection.`,
      short: t`Connect`,
      sub: t`Copy the config`,
      title: t`Connect the MCP server`,
    },
    {
      lead: t`A skill file teaches your agent EZOFIS step types, settings and rules, so it builds valid workflows.`,
      short: t`Skill`,
      sub: t`How workflows are built`,
      title: t`Add the EZOFIS skill`,
    },
    {
      lead: t`Ask your agent in plain words. Changes come back here as a draft.`,
      short: t`Build`,
      sub: t`Prompts and the review flow`,
      title: t`Start building`,
    },
  ]
  const current = steps[step - 1]

  return (
    <div
      className='animate-in fade-in fixed inset-0 z-[200] flex items-center justify-center bg-gray-13/40 p-4 duration-200'
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div
        aria-label={t`Build with code`}
        aria-modal='true'
        className='animate-in zoom-in-95 flex h-[720px] max-h-[92vh] w-[960px] max-w-[95vw] overflow-hidden rounded-2xl bg-surface font-inter text-wf-ink shadow-2xl duration-200'
        role='dialog'
      >
        <nav
          aria-label={t`Setup steps`}
          className='flex w-[260px] shrink-0 flex-col gap-3.5 border-r border-wf-line bg-wf-surface px-4 py-5.5'
        >
          <div className='flex items-center gap-2.5'>
            <span className='flex size-8.5 shrink-0 items-center justify-center rounded-[10px] bg-wf-ink text-white'>
              <Icon className='size-4' name='lucide:code-xml' />
            </span>
            <span className='flex min-w-0 flex-col'>
              <span className='flex items-center gap-1.5'>
                <span className='font-poppins text-15 font-semibold'>
                  {t`Build with code`}
                </span>
                <Badge
                  className='h-5 rounded-full px-1.5 text-11 font-semibold'
                  color='orange'
                  label={t`Preview`}
                />
              </span>
              <span className='text-11 text-wf-muted'>{t`EZOFIS API and MCP`}</span>
            </span>
          </div>
          <span className='text-12 leading-normal text-wf-body'>
            {t`Let your coding agent read and edit ${workflowLabel}. Its changes arrive here as a draft for you to review.`}
          </span>
          <div className='flex flex-col gap-1'>
            {steps.map((s, i) => {
              const n = (i + 1) as StepNo
              const selected = n === step
              const done = n < step
              return (
                <button
                  aria-current={selected ? 'step' : undefined}
                  key={s.title}
                  type='button'
                  className={cn(
                    'flex items-center gap-2.5 rounded-[10px] px-2.5 py-2.25 text-left transition-colors duration-150 active:scale-[0.98]',
                    selected ? 'bg-wf-brand-tint' : 'hover:bg-gray-2',
                  )}
                  onClick={() => setStep(n)}
                >
                  <span
                    className={cn(
                      'flex size-6 shrink-0 items-center justify-center rounded-full text-11 font-bold',
                      done && 'bg-wf-success-bg text-wf-success',
                      selected && 'bg-wf-brand text-white',
                      !done && !selected && 'bg-wf-neutral-bg text-wf-label',
                    )}
                  >
                    {done ? (
                      <Icon className='size-3.5' name='lucide:check' />
                    ) : (
                      n
                    )}
                  </span>
                  <span className='flex min-w-0 flex-col'>
                    <span
                      className={cn(
                        'truncate text-13 font-semibold',
                        selected ? 'text-wf-brand-deep' : 'text-wf-ink',
                      )}
                    >
                      {s.title}
                    </span>
                    <span className='truncate text-11 text-wf-muted'>
                      {s.sub}
                    </span>
                  </span>
                </button>
              )
            })}
          </div>
          <span className='flex-1' />
          <div className='flex items-center gap-2 rounded-[10px] border border-wf-line bg-surface px-3 py-2.5 text-12 text-wf-body'>
            <span className='size-2 shrink-0 rounded-full bg-gray-7' />
            {t`Not connected yet`}
          </div>
        </nav>

        <div className='flex min-w-0 flex-1 flex-col'>
          <header className='flex shrink-0 items-start gap-3 px-7 pt-6 pb-4'>
            <div className='flex min-w-0 flex-1 flex-col gap-1'>
              <span className='text-11 font-semibold tracking-wider text-wf-muted uppercase'>
                {t`Step ${step} of 5`}
              </span>
              <h2 className='font-poppins text-17 font-semibold text-wf-ink'>
                {current.title}
              </h2>
              <p className='text-13 text-wf-body'>{current.lead}</p>
            </div>
            <IconButton
              ariaLabel={t`Close Build with code`}
              color='gray'
              icon='lucide:x'
              tooltip={t`Close`}
              variant='ghost'
              onClick={close}
            />
          </header>

          <div
            className='animate-in fade-in flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-7 pb-6 duration-200'
            key={step}
          >
            {step === 1 && <ChooseTool app={app} onPick={setApp} />}
            {step === 2 && <CreateKey appName={appName} />}
            {step === 3 && <ConnectServer app={app} appName={appName} />}
            {step === 4 && <AddSkill app={app} />}
            {step === 5 && <StartBuilding />}
          </div>

          <footer className='flex shrink-0 items-center justify-end gap-2.5 border-t border-wf-line px-7 py-3.5'>
            {step > 1 && (
              <Button
                color='gray'
                variant='outline'
                onClick={() => setStep((step - 1) as StepNo)}
              >
                {t`Back`}
              </Button>
            )}
            <Button
              color='primary'
              onClick={() =>
                step === 5 ? close() : setStep((step + 1) as StepNo)
              }
            >
              {step === 5 ? t`Done` : t`Next`}
            </Button>
          </footer>
        </div>
      </div>
    </div>
  )
}

function AddSkill({ app }: { app: CodingApp }) {
  const { t } = useLingui()
  const topics = [
    {
      d: t`Email, AI agent, Human task, Data sync, Create task, End`,
      h: t`Step types`,
    },
    {
      d: t`What is required and what each option does`,
      h: t`Settings for each step`,
    },
    { d: t`How steps connect and route`, h: t`Lines and outcomes` },
    { d: t`Match keys and column mapping`, h: t`Tables and Data sync` },
    { d: t`Validate the draft before asking you to review`, h: t`Rules` },
  ]
  return (
    <>
      <Card
        description={t`One file your agent reads before it changes a workflow.`}
        title={t`Get the skill`}
      >
        <Button
          className='self-start'
          color='primary'
          icon='lucide:download'
          variant='outline'
          onClick={showNotConnected}
        >
          {t`Download ezofis-workflows.zip`}
        </Button>
        <CodeBlock code={SKILL_SNIPPETS[app]} label={t`Then add it`} />
      </Card>
      <Card title={t`What the skill covers`}>
        <ul className='flex flex-col gap-2'>
          {topics.map((topic) => (
            <li className='flex items-start gap-2.5' key={topic.h}>
              <Icon
                className='mt-0.5 size-4 shrink-0 text-green-9'
                name='lucide:circle-check'
              />
              <span className='flex flex-col'>
                <span className='text-13 font-semibold text-gray-13'>
                  {topic.h}
                </span>
                <span className='text-12 text-gray-10'>{topic.d}</span>
              </span>
            </li>
          ))}
        </ul>
      </Card>
    </>
  )
}

function Card({
  children,
  description,
  title,
}: {
  children: ReactNode
  description?: string
  title: string
}) {
  return (
    <section className='flex flex-col gap-3 rounded-xl border border-gray-3 bg-surface p-4'>
      <div className='flex flex-col gap-0.5'>
        <span className='text-14 font-semibold text-gray-13'>{title}</span>
        {description && (
          <span className='text-12 text-gray-10'>{description}</span>
        )}
      </div>
      {children}
    </section>
  )
}

function ChooseTool({
  app,
  onPick,
}: {
  app: CodingApp
  onPick: (app: CodingApp) => void
}) {
  const { t } = useLingui()
  const how: Record<CodingApp, string> = {
    claude: t`Terminal agent`,
    copilot: t`VS Code, Agent mode`,
    cursor: t`AI code editor`,
    other: t`Any remote MCP client`,
    windsurf: t`AI code editor`,
  }
  return (
    <div className='grid grid-cols-1 gap-2 sm:grid-cols-2'>
      {CODING_APPS.map((a) => {
        const selected = a.id === app
        return (
          <button
            aria-pressed={selected}
            key={a.id}
            type='button'
            className={cn(
              'flex items-center gap-3 rounded-xl border p-3 text-left transition-colors duration-150 active:scale-[0.99]',
              selected
                ? 'border-primary-8 bg-primary-1'
                : 'border-gray-4 bg-surface hover:bg-gray-1',
            )}
            onClick={() => onPick(a.id)}
          >
            <span
              className={cn(
                'flex size-9 shrink-0 items-center justify-center rounded-lg border bg-surface text-gray-13',
                selected ? 'border-primary-6' : 'border-gray-4',
              )}
            >
              <Icon
                className={cn('size-5', a.mono && 'text-gray-13')}
                name={a.icon}
                aria-hidden
              />
            </span>
            <span className='flex min-w-0 flex-1 flex-col'>
              <span className='text-13 font-semibold text-gray-13'>
                {a.name}
              </span>
              <span className='text-12 text-gray-10'>{how[a.id]}</span>
            </span>
            {selected && (
              <Icon
                className='size-4 shrink-0 text-primary-9'
                name='lucide:circle-check'
              />
            )}
          </button>
        )
      })}
    </div>
  )
}

/** A code block with a Copy button. Copying is local; nothing is sent. */
function CodeBlock({
  code,
  label,
  wrap,
}: {
  code: string
  label?: string
  /** Wrap long lines (plain sentences rather than config). */
  wrap?: boolean
}) {
  const { t } = useLingui()
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      setCopied(false)
    }
  }
  return (
    <div className='flex flex-col overflow-hidden rounded-lg border border-gray-4'>
      <div className='flex items-center gap-2 border-b border-gray-4 bg-gray-2 py-1 pr-1 pl-3'>
        <span className='flex-1 truncate text-12 font-medium text-gray-11'>
          {label}
        </span>
        <Button
          color='gray'
          icon={copied ? 'lucide:check' : 'lucide:copy'}
          size='xs'
          variant='ghost'
          onClick={copy}
        >
          {copied ? t`Copied` : t`Copy`}
        </Button>
      </div>
      <pre
        className={cn(
          'overflow-x-auto bg-gray-1 p-3 font-mono text-12 leading-relaxed text-gray-12',
          wrap ? 'whitespace-pre-wrap' : 'whitespace-pre',
        )}
      >
        {code}
      </pre>
    </div>
  )
}

function ConnectServer({ app, appName }: { app: CodingApp; appName: string }) {
  const { t } = useLingui()
  const file = MCP_FILES[app]
  const where =
    app === 'claude'
      ? t`Run in your terminal`
      : app === 'other'
        ? t`Server details`
        : t`Add to ${file}`
  const tools: Record<(typeof MCP_TOOLS)[number], string> = {
    add_step: t`Add a step after another`,
    create_draft: t`Start a draft to change`,
    list_agents: t`Find agents and versions`,
    list_tables: t`Read tables and columns`,
    list_workflows: t`Find workflows you can edit`,
    update_step: t`Change a step's settings`,
    validate_draft: t`Check what is missing`,
    get_workflow: t`Read steps, lines and settings`,
  }

  return (
    <>
      <Card
        description={t`Put your key in EZOFIS_API_KEY first. The config reads it from there.`}
        title={t`Add the server to ${appName}`}
      >
        <CodeBlock code={MCP_SNIPPETS[app]} label={where} />
        <div className='flex items-center gap-3 rounded-lg border border-gray-4 bg-surface p-3'>
          <span className='size-2.5 shrink-0 rounded-full bg-gray-7' />
          <span className='flex-1 text-13 text-gray-11'>
            {t`Not connected yet`}
          </span>
          <Button
            color='gray'
            icon='lucide:plug-zap'
            size='sm'
            variant='outline'
            onClick={showNotConnected}
          >
            {t`Test connection`}
          </Button>
        </div>
      </Card>

      <Card
        description={t`What your agent can do once it is connected.`}
        title={t`Tools on the server`}
      >
        <ul className='grid grid-cols-1 gap-1.5 sm:grid-cols-2'>
          {MCP_TOOLS.map((tool) => (
            <li
              className='flex flex-col rounded-lg border border-gray-3 bg-surface px-3 py-2'
              key={tool}
            >
              <span className='font-mono text-12 font-semibold text-gray-13'>
                {tool}
              </span>
              <span className='text-12 text-gray-10'>{tools[tool]}</span>
            </li>
          ))}
        </ul>
      </Card>
    </>
  )
}

function CreateKey({ appName }: { appName: string }) {
  const { t } = useLingui()
  const [name, setName] = useState(t`${appName} · my laptop`)
  const [scopes, setScopes] = useState<Record<McpScope, boolean>>({
    'drafts:write': true,
    'requests:read': false,
    'tables:read': true,
    'workflows:read': true,
  })
  const [showSample, setShowSample] = useState(false)
  const scopeText: Record<McpScope, string> = {
    'drafts:write': t`Create and edit drafts (never publishes)`,
    'requests:read': t`Read past requests to test with`,
    'tables:read': t`Read table columns for Data sync mapping`,
    'workflows:read': t`Read workflows, steps and their settings`,
  }
  const picked = MCP_SCOPES.filter((s) => scopes[s]).join(', ')

  return (
    <>
      <Card
        description={t`Tick only what your agent needs. Drafts are never published by a key.`}
        title={t`New key`}
      >
        <InputText label={t`Key name`} value={name} onChange={setName} />
        <div className='flex flex-col gap-2'>
          {MCP_SCOPES.map((scope) => (
            <InputCheckboxCard
              checked={scopes[scope]}
              className='p-3'
              description={scopeText[scope]}
              key={scope}
              label={scope}
              value={scope}
              onClick={() => setScopes((s) => ({ ...s, [scope]: !s[scope] }))}
            />
          ))}
        </div>
        <Button
          className='self-start'
          color='primary'
          disabled={!name.trim() || !picked}
          icon='lucide:key-round'
          onClick={() => {
            showNotConnected()
            setShowSample(true)
          }}
        >
          {t`Create key`}
        </Button>
      </Card>

      <Card
        description={t`A key is shown once, when you create it. Store it in an environment variable, never in code.`}
        title={t`Your keys`}
      >
        {showSample ? (
          <div className='animate-in fade-in flex items-center gap-3 rounded-lg border border-gray-4 bg-surface p-3'>
            <Icon
              className='size-4 shrink-0 text-gray-10'
              name='lucide:key-round'
            />
            <span className='flex min-w-0 flex-1 flex-col gap-0.5'>
              <span className='flex items-center gap-1.5'>
                <span className='truncate text-13 font-semibold text-gray-13'>
                  {name}
                </span>
                <Badge
                  className='h-5 rounded-full px-1.5 text-11 font-medium'
                  label={t`Sample`}
                />
              </span>
              <span className='font-mono text-12 text-gray-11'>
                {SAMPLE_KEY}
              </span>
              <span className='truncate text-12 text-gray-10'>{picked}</span>
            </span>
            <Button
              color='red'
              size='xs'
              variant='outline'
              onClick={showNotConnected}
            >
              {t`Revoke`}
            </Button>
          </div>
        ) : (
          <span className='text-13 text-gray-10'>{t`No keys yet.`}</span>
        )}
      </Card>
    </>
  )
}

function StartBuilding() {
  const { t } = useLingui()
  const workflowName = useWorkflowStore((s) => s.workflowName)
  const prompts = [
    t`In “${workflowName}”, add a Data sync step after the approver that posts the record to SAP`,
    t`Explain what happens in “${workflowName}” when the AI agent is not sure`,
    t`Add a Create task step for the AP team when a request in “${workflowName}” is rejected`,
  ]
  const flow = [
    { className: 'bg-gray-2 text-gray-12', label: t`Your agent edits` },
    { className: 'bg-primary-2 text-primary-11', label: t`Draft in EZOFIS` },
    {
      className: 'bg-orange-2 text-orange-11',
      label: t`You review on the canvas`,
    },
    { className: 'bg-green-2 text-green-11', label: t`You publish` },
  ]
  return (
    <>
      <Card
        description={t`Copy one into your agent to try it.`}
        title={t`Try asking`}
      >
        {prompts.map((prompt) => (
          <CodeBlock code={prompt} key={prompt} wrap />
        ))}
      </Card>
      <Card
        description={t`Your agent never publishes. Every change waits for you.`}
        title={t`How changes come back`}
      >
        <div className='flex flex-wrap items-center gap-1.5'>
          {flow.map((f, i) => (
            <span className='flex items-center gap-1.5' key={f.label}>
              <span
                className={cn(
                  'rounded-lg px-2.5 py-1 text-12 font-medium',
                  f.className,
                )}
              >
                {f.label}
              </span>
              {i < flow.length - 1 && (
                <Icon
                  className='size-3.5 text-gray-9'
                  name='lucide:arrow-right'
                />
              )}
            </span>
          ))}
        </div>
      </Card>
    </>
  )
}
