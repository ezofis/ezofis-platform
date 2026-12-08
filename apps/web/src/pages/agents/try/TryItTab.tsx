import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { Link, useSearch } from '@tanstack/react-router'
import { type ChangeEvent, useRef, useState } from 'react'
import type { StatusMap } from '@/pages/requests/components/request/components/agent-result/agentResultModel'
import formApi from '@/api/form/form'
import { getPublishedFormsByType } from '@/api/form/queries'
import {
  agentEvaluationApi,
  agentEvaluationKeys,
} from '@/api/v6/agentEvaluation'
import {
  agentTryApi,
  agentTryKeys,
  type TryErrorCode,
  type TryTarget,
} from '@/api/v6/agentTry'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import Tab from '@/components/base/tabs/Tab'
import Tabs from '@/components/base/tabs/Tabs'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import AgentActivityList from '@/pages/requests/components/request/components/agent-result/AgentActivityList'
import { humanize } from '@/pages/requests/components/request/components/agent-result/agentResultModel'
import AgentResultView from '@/pages/requests/components/request/components/agent-result/AgentResultView'
import type { AgentTabSearch } from './tryCaseSearch'
import useAgentsModule from '../useAgentsModule'
import ChatAnswer from './ChatAnswer'
import { toChatForm } from './chatForm'
import { TryAdminFacts, TryChecks, TrySteps } from './TryChecks'
import {
  fieldsFromValues,
  fieldsToShow,
  hasInput,
  toEnvelope,
  valuesFromFields,
} from './tryItModel'
import TrySaveCase from './TrySaveCase'
import useTrySession from './useTrySession'

type View = 'conversation' | 'result'

/**
 * The Try it tab (design 3.3a): give the agent one input, read its answer and
 * which checks passed, follow up in the same short session, save a turn as a
 * test case. Runs the draft by default; nothing reaches live requests.
 * `?case=<id>` fills the inputs from that test case (the Evaluation tab links
 * a failed case here); the case is read through the evaluation API.
 */
export default function TryItTab({ slug }: { slug: string }) {
  const { t } = useLingui()
  const module = useAgentsModule()
  // Running needs `create`; the draft text is involved, so viewers without
  // `edit` see the tab read-only (design 3.3a).
  const canRun = module.can('create') && module.can('edit')
  const canSave = module.can('edit')
  const inputs = useQuery({
    queryKey: agentTryKeys.inputs(slug),
    staleTime: 60 * 1000,
    queryFn: () => agentTryApi.getInputs(slug),
  })
  const s = useTrySession(slug)
  const [message, setMessage] = useState('')
  const [values, setValues] = useState<Record<string, string>>({})
  const [files, setFiles] = useState<File[]>([])
  const [followUp, setFollowUp] = useState('')
  const [view, setView] = useState<View>('result')
  const [target, setTarget] = useState<TryTarget>('draft')
  const fileInput = useRef<HTMLInputElement>(null)
  const [formChoice, setFormChoice] = useState<null | {
    id: string
    name: string
  }>(null)

  // A chat agent fills a form, so its test needs one.
  const isChat = Boolean(inputs.data?.chat)
  const forms = useQuery({
    ...getPublishedFormsByType('WORKFLOW'),
    enabled: isChat,
  })
  const chatForm = useQuery({
    enabled: isChat && Boolean(formChoice),
    queryKey: ['agent-try-form', formChoice?.id],
    queryFn: async () => {
      const { data, error } = await formApi.getFormDataById(formChoice!.id)
      if (error) throw new Error(error)
      return toChatForm(data?.formJson ?? data)
    },
  })

  // A case's inputs are the draft's test data: reading them needs `edit`.
  const search = useSearch({ strict: false }) as AgentTabSearch
  const caseId = canSave ? search.case : undefined
  const fromCase = useQuery({
    enabled: Boolean(caseId),
    queryKey: agentEvaluationKeys.case(caseId ?? ''),
    retry: false,
    queryFn: () => agentEvaluationApi.getCase(caseId!),
  })
  // Fill once per case (adjusting state while rendering, not in an effect).
  const [filledFrom, setFilledFrom] = useState<null | string>(null)
  if (fromCase.data && filledFrom !== fromCase.data.id) {
    setFilledFrom(fromCase.data.id)
    setMessage(String(fromCase.data.inputs.message ?? ''))
    setValues(valuesFromFields(fromCase.data.inputs.fields))
  }
  const caseName = fromCase.data?.name ?? ''
  const caseUsesFiles = Boolean(
    fromCase.data?.inputs.files || fromCase.data?.inputs.ticket,
  )

  const fields = fieldsFromValues(values)
  const ready =
    hasInput({ fields, files: files.length, message }) &&
    (!isChat || Boolean(chatForm.data?.length))
  const last = s.turns[s.turns.length - 1]
  const fieldNames = fieldsToShow(inputs.data?.fields ?? [], values)
  const acceptsFiles = inputs.data?.acceptsFiles ?? false

  const run = (to: TryTarget = target) => {
    setTarget(to)
    void s.send(
      { fields, form: isChat ? chatForm.data : undefined, message },
      { files, target: to },
    )
  }

  const sendFollowUp = async () => {
    const text = followUp.trim()
    if (!text) return
    const answer = await s.send({ message: text }, { followUp: true })
    if (answer) setFollowUp('')
  }

  const clearAll = () => {
    s.clear()
    setMessage('')
    setValues({})
    setFiles([])
    setFollowUp('')
    setTarget('draft')
    if (fileInput.current) fileInput.current.value = ''
  }

  const errorText: Record<TryErrorCode, string> = {
    case_exists: t`A test case with this name already exists.`,
    forbidden: t`You do not have permission to try this agent.`,
    invalid: t`Add a message, a field or a file first.`,
    no_draft: t`There are no unpublished changes to try. You can try the published version instead.`,
    no_published_version: t`This agent has no published version yet. Try your draft instead.`,
    session_expired: t`This test session ended. Start a new one.`,
    too_many_tries: t`You have tried this agent many times in a short while. Wait a minute, then try again.`,
    unknown: t`The agent could not be tried just now. Try again in a moment.`,
  }

  const viewOptions = [
    { id: 'result', name: t`Result` },
    { id: 'conversation', name: t`Conversation` },
  ]

  const bannerText =
    last?.answer.ran.label ||
    (target === 'published'
      ? t`Runs the published version as a test. It never touches live requests.`
      : t`Runs on your draft only. It never touches live requests.`)

  return (
    <div className='space-y-4' data-testid='try-it-tab'>
      <div className='grid items-stretch gap-4 lg:grid-cols-2'>
        <section aria-label={t`Input`} className={boxClass}>
          <BoxHeader
            title={t`Try it`}
            subtitle={
              <span data-testid='try-banner' role='note'>
                {bannerText}
              </span>
            }
          />

          <div className='flex-1 space-y-3 p-4'>
            {!canRun && !module.isLoading ? (
              <p className='text-13 text-gray-10' data-testid='try-read-only'>
                {t`You can see this tab, but trying the agent needs permission to edit it.`}
              </p>
            ) : null}

            {caseId && fromCase.isError ? (
              <p
                className='text-13 text-red-11'
                data-testid='try-case-error'
                role='alert'
              >
                {t`That test case could not be loaded. It may have been deleted.`}
              </p>
            ) : null}
            {fromCase.data && filledFrom === fromCase.data.id ? (
              <p
                className='rounded-md border border-gray-4 bg-gray-2 p-2 text-13 text-gray-12'
                data-testid='try-from-case'
                role='status'
              >
                {t`Filled in from the test case "${caseName}". Change anything you like, then Run.`}
                {caseUsesFiles
                  ? ` ${t`This case uses sample files: add them again below.`}`
                  : ''}
              </p>
            ) : null}

            {isChat ? (
              <InputSelect
                disabled={!canRun}
                label={t`Form to fill`}
                loading={forms.isLoading || chatForm.isFetching}
                placeholder={t`Choose a form`}
                value={formChoice}
                searchable
                options={(forms.data ?? []).map((f) => ({
                  id: String(f.formId),
                  name: f.name,
                }))}
                onChange={(o) =>
                  setFormChoice(o ? { id: String(o.id), name: o.name } : null)
                }
              />
            ) : null}
            {isChat && chatForm.data && !chatForm.data.length ? (
              <p className='text-13 text-red-11' role='alert'>
                {t`This form has no fields a chat can fill.`}
              </p>
            ) : null}

            {fieldNames.map((name) => (
              <InputText
                disabled={!canRun}
                key={name}
                label={humanize(name)}
                value={values[name] ?? ''}
                onChange={(v) => setValues((prev) => ({ ...prev, [name]: v }))}
              />
            ))}

            {s.error ? (
              <div
                className='space-y-2 rounded-md border border-red-4 bg-red-2 p-3 text-13 text-red-12'
                data-testid={`try-error-${s.error.code}`}
                role='alert'
              >
                <p>{errorText[s.error.code]}</p>
                {s.error.code === 'no_draft' ? (
                  <Button
                    color='gray'
                    data-testid='try-published'
                    disabled={!ready}
                    label={t`Try the published version`}
                    size='sm'
                    variant='outline'
                    onClick={() => run('published')}
                  />
                ) : null}
                {s.error.code === 'no_published_version' ? (
                  <Button
                    color='gray'
                    disabled={!ready}
                    label={t`Try your draft`}
                    size='sm'
                    variant='outline'
                    onClick={() => run('draft')}
                  />
                ) : null}
                {s.error.code === 'session_expired' ? (
                  <Button
                    color='gray'
                    data-testid='try-restart'
                    disabled={!ready}
                    label={t`Start a new session`}
                    size='sm'
                    variant='outline'
                    onClick={() => run()}
                  />
                ) : null}
              </div>
            ) : null}
          </div>

          <div className='space-y-2 border-t border-gray-3 p-3'>
            {files.length > 0 ? (
              <ul
                aria-label={t`Attached files`}
                className='flex flex-wrap gap-2'
                data-testid='try-file-list'
              >
                {files.map((f, i) => {
                  const fileName = f.name
                  return (
                    <li
                      className='flex max-w-full items-center gap-2 rounded-lg border border-primary-4 bg-primary-2 py-1 pr-1 pl-2.5'
                      key={`${f.name}-${i}`}
                    >
                      <Icon
                        className='size-4 shrink-0 text-primary-11'
                        name='lucide:file-text'
                      />
                      <span
                        className='min-w-0 truncate text-13 font-medium text-gray-13'
                        title={f.name}
                      >
                        {f.name}
                      </span>
                      <span className='shrink-0 text-11 text-gray-10'>
                        {formatFileSize(f.size)}
                      </span>
                      <IconButton
                        ariaLabel={t`Remove ${fileName}`}
                        color='gray'
                        disabled={!canRun || s.pending}
                        icon='lucide:x'
                        size='xs'
                        title={t`Remove`}
                        variant='ghost'
                        onClick={() =>
                          setFiles((cur) => cur.filter((_, n) => n !== i))
                        }
                      />
                    </li>
                  )
                })}
              </ul>
            ) : null}
            <InputTextarea
              aria-label={t`Message`}
              disabled={!canRun}
              minRows={3}
              placeholder={t`Write what a person would send to the agent.`}
              value={message}
              autosize
              onChange={setMessage}
            />
            <div className='flex items-center justify-between gap-2'>
              <div className='flex min-w-0 items-center gap-2'>
                {acceptsFiles ? (
                  <>
                    <IconButton
                      ariaLabel={t`Sample files`}
                      color='gray'
                      disabled={!canRun}
                      icon='lucide:paperclip'
                      size='sm'
                      title={t`Sample files`}
                      variant='ghost'
                      onClick={() => fileInput.current?.click()}
                    />
                    <input
                      accept='.pdf,.png,.jpg,.jpeg,.tif,.tiff,.docx,.xlsx,.eml,.txt'
                      className='hidden'
                      data-testid='try-files'
                      disabled={!canRun}
                      id='try-files'
                      ref={fileInput}
                      type='file'
                      multiple
                      onChange={(e: ChangeEvent<HTMLInputElement>) =>
                        setFiles(Array.from(e.target.files ?? []).slice(0, 25))
                      }
                    />
                    <span className='truncate text-12 text-gray-9'>
                      {t`Files are deleted when the session ends, unless you save the case.`}
                    </span>
                  </>
                ) : null}
              </div>
              <div className='flex shrink-0 items-center gap-2'>
                <Button
                  color='gray'
                  data-testid='try-clear'
                  disabled={s.pending && !s.working}
                  label={s.working ? t`Stop` : t`Clear`}
                  size='sm'
                  variant='outline'
                  onClick={s.working ? s.clear : clearAll}
                />
                <Button
                  color='primary'
                  data-testid='try-run'
                  disabled={!canRun || !ready || s.pending}
                  icon='lucide:play'
                  label={t`Run`}
                  loading={s.pending && !s.turns.length}
                  size='sm'
                  onClick={() => run()}
                />
              </div>
            </div>
          </div>
        </section>

        <section aria-label={t`Answer`} className={boxClass}>
          <BoxHeader
            subtitle={t`What the agent decided, and which checks passed.`}
            title={t`Result`}
            action={
              last ? (
                <>
                  <Tabs
                    listClassName='gap-5'
                    tabClassName='h-8'
                    value={view}
                    onChange={(v) => v && setView(v as View)}
                  >
                    {viewOptions.map((o) => (
                      <Tab key={o.id} label={o.name} value={o.id} />
                    ))}
                  </Tabs>
                  <Link
                    className='text-13 text-primary-11 hover:underline'
                    data-testid='try-run-all'
                    params={{ slug, tab: 'evaluation' }}
                    to='/agents/$slug/$tab'
                  >
                    {t`Run all cases`}
                  </Link>
                </>
              ) : null
            }
          />
          <div className='flex-1 space-y-3 p-4'>
            {s.pending ? (
              <div className='space-y-3' data-testid='try-progress'>
                <AgentActivityList
                  icon='lucide:bot'
                  key={s.progress.startedAt}
                  name={t`The agent`}
                  startedAt={s.progress.startedAt}
                  steps={[
                    ...s.progress.steps.map((label) => ({
                      kind: 'done',
                      label,
                    })),
                    {
                      kind: 'current',
                      label: s.progress.steps.length
                        ? t`Working on the next step`
                        : t`Reading what you sent`,
                    },
                  ]}
                />
                {s.working ? (
                  <p
                    className='text-12 text-gray-9'
                    data-testid='try-working'
                    role='status'
                  >
                    {t`Large files can take a few minutes. Keep this page open.`}
                  </p>
                ) : null}
              </div>
            ) : null}
            {!last ? (
              s.pending ? null : (
                <p className='text-13 text-gray-10' data-testid='try-empty'>
                  {t`The agent's answer and its checks show here.`}
                </p>
              )
            ) : (
              <>
                {view === 'conversation' ? null : (
                  <p
                    className='text-13 font-medium text-gray-12'
                    data-testid='try-summary'
                  >
                    {last.answer.summary}
                  </p>
                )}
                {last.answer.status === 'needs_review' ? (
                  <p
                    className='rounded-md border border-orange-4 bg-orange-2 p-2 text-13 text-orange-12'
                    data-testid='try-needs-review'
                  >
                    {t`On a real request the agent would send this case to a person to review.`}
                  </p>
                ) : null}

                {view === 'result' ? (
                  last.answer.status === 'failed' ? null : last.answer.chat ? (
                    <ChatAnswer
                      form={s.turns[0].input.form ?? []}
                      view={last.answer.chat}
                    />
                  ) : (
                    <AgentResultView
                      run={toEnvelope(slug, last.answer)}
                      schema={
                        inputs.data?.outputSchema as Parameters<
                          typeof AgentResultView
                        >[0]['schema']
                      }
                      statusMap={
                        (inputs.data?.display as { status_map?: StatusMap })
                          ?.status_map
                      }
                    />
                  )
                ) : (
                  <ol
                    aria-label={t`Conversation`}
                    className='space-y-2'
                    data-testid='try-conversation'
                  >
                    {s.turns.map((turn) => (
                      <li className='space-y-2' key={turn.answer.turn}>
                        <div className='ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-sm bg-primary-3 px-3 py-2 text-13 text-primary-12'>
                          {turn.input.message ||
                            t`Sent fields and files without a message.`}
                          {turn.fileNames.length ? (
                            <span className='mt-1 block text-11 text-primary-11'>
                              {turn.fileNames.join(', ')}
                            </span>
                          ) : null}
                        </div>
                        <div className='w-fit max-w-[85%] rounded-2xl rounded-bl-sm bg-gray-3 px-3 py-2 text-13 text-gray-12'>
                          {turn.answer.chat?.reply || turn.answer.summary}
                        </div>
                      </li>
                    ))}
                  </ol>
                )}

                {(view === 'conversation' || last.answer.chat) &&
                last.answer.followUpAllowed ? (
                  <div className='flex items-end gap-2'>
                    <InputTextarea
                      className='flex-1'
                      disabled={!canRun || !s.hasSession()}
                      label={t`Follow up`}
                      minRows={2}
                      value={followUp}
                      autosize
                      onChange={setFollowUp}
                    />
                    <Button
                      color='primary'
                      data-testid='try-follow-up'
                      disabled={!canRun || !followUp.trim() || !s.hasSession()}
                      label={t`Send`}
                      loading={s.pending}
                      onClick={() => void sendFollowUp()}
                    />
                  </div>
                ) : null}

                {last.answer.chat ? null : <TryChecks answer={last.answer} />}
                <TrySteps steps={last.answer.steps} />
                <TryAdminFacts answer={last.answer} />
                {canSave &&
                s.hasSession() &&
                last.answer.status !== 'failed' ? (
                  <TrySaveCase
                    key={`${last.answer.session}-${last.answer.turn}`}
                    session={last.answer.session}
                    slug={slug}
                    turn={last}
                  />
                ) : null}
              </>
            )}
          </div>
        </section>
      </div>
    </div>
  )
}

const boxClass =
  'flex min-h-[26rem] flex-col overflow-hidden rounded-xl border border-gray-3 bg-surface'

/** The strip on top of a box: icon tile, a short title and one plain line. */
function BoxHeader({
  action,
  subtitle,
  title,
}: {
  action?: React.ReactNode
  subtitle: React.ReactNode
  title: string
}) {
  return (
    <div className='flex min-h-16 items-center gap-2.5 border-b border-gray-3 bg-primary-2/40 px-4 py-3'>
      <div className='flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary-3'>
        <AiBrandIcon className='size-4' />
      </div>
      <div className='min-w-0'>
        <h2 className='text-13 leading-5 font-semibold text-gray-13'>
          {title}
        </h2>
        <p className='mt-0.5 text-12 leading-4 text-gray-10'>{subtitle}</p>
      </div>
      {action ? (
        <div className='ml-auto flex shrink-0 items-center gap-4'>{action}</div>
      ) : null}
    </div>
  )
}

const formatFileSize = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${Math.round(bytes / 1024)} KB`
      : `${(bytes / (1024 * 1024)).toFixed(1)} MB`
