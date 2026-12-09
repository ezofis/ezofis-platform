import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import {
  type AgentAccepts,
  checkAgentImport,
  createAgent,
  getAgentTemplates,
  importAgent,
  type ImportCheckResult,
  installAgentTemplate,
  lifecycleErrorText,
  suggestedSlugOf,
} from '@/api/v6/agentLifecycle'
import Alert from '@/components/base/Alert'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import Skeleton from '@/components/base/Skeleton'
import Title from '@/components/base/Title'
import showToast from '@/components/base/toast/showToast'
import useSettingsTopbar from '@/pages/settings/hooks/useSettingsTopbar'
import useAgentsModule from '../useAgentsModule'

export type NewAgentMode = 'blank' | 'import' | 'template'

interface Props {
  mode?: NewAgentMode
}

/** After any path: a draft on the detail page, never live. */
const useGoToDraft = () => {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  return (slug: string) => {
    queryClient.invalidateQueries({ queryKey: ['agents-overview'] })
    navigate({ params: { slug, tab: 'overview' }, to: '/agents/$slug/$tab' })
  }
}

const BlankForm = () => {
  const { t } = useLingui()
  const goToDraft = useGoToDraft()
  const [name, setName] = useState('')
  const [purpose, setPurpose] = useState('')
  const [accepts, setAccepts] = useState<AgentAccepts>('form')
  const [chat, setChat] = useState(false)
  const [error, setError] = useState('')
  const kinds = [
    { id: 'request', name: t`Works on a request` },
    { id: 'chat', name: t`Chat agent (fills a form)` },
  ]
  const options = [
    { id: 'form', name: t`A form (request details)` },
    { id: 'documents', name: t`Attached documents` },
    { id: 'both', name: t`Both` },
  ]
  const create = useMutation({
    mutationFn: () =>
      createAgent({
        accepts,
        kind: chat ? 'chat' : undefined,
        name: name.trim(),
        purpose,
      }),
    onError: (e) =>
      setError(
        lifecycleErrorText(
          e,
          t`We could not create the agent. Nothing was changed.`,
        ),
      ),
    onSuccess: (r) => {
      showToast({
        message: t`Draft created. Describe what it should do.`,
        variant: 'success',
      })
      goToDraft(r.slug)
    },
  })
  return (
    <div className='max-w-xl space-y-4 rounded-xl border border-gray-3 bg-surface p-4'>
      <InputText
        label={t`Name`}
        placeholder={t`For example: Supplier onboarding check`}
        value={name}
        onChange={setName}
      />
      <InputTextarea
        label={t`What should it do?`}
        placeholder={t`Describe the job in a sentence or two. You can write the details later.`}
        value={purpose}
        onChange={setPurpose}
      />
      <InputSegmentedControl
        label={t`What kind of agent?`}
        options={kinds}
        value={kinds[chat ? 1 : 0]}
        onChange={(o) => setChat(o.id === 'chat')}
      />
      {chat ? (
        <p className='text-12 text-gray-11'>
          {t`It chats briefly with the person and fills the form. It reads their messages and files.`}
        </p>
      ) : (
        <InputSegmentedControl
          label={t`What does it receive?`}
          options={options}
          value={options.find((o) => o.id === accepts) ?? options[0]}
          onChange={(o) => setAccepts(o.id as AgentAccepts)}
        />
      )}
      {error && <Alert text={error} variant='red' />}
      <div className='flex gap-2'>
        <Button
          disabled={!name.trim()}
          label={t`Create draft`}
          loading={create.isPending}
          onClick={() => create.mutate()}
        />
        <Link to='/agents'>
          <Button color='gray' label={t`Cancel`} variant='outline' />
        </Link>
      </div>
      <p className='text-12 text-gray-11'>
        {t`You can test and change everything before anyone uses it. Nothing goes live until it passes its evaluation.`}
      </p>
    </div>
  )
}

const ImportForm = () => {
  const { t } = useLingui()
  const goToDraft = useGoToDraft()
  const [text, setText] = useState('')
  const [result, setResult] = useState<ImportCheckResult | null>(null)
  const [error, setError] = useState('')
  const onText = (v: string) => {
    setText(v)
    setResult(null)
  }
  const check = useMutation({
    mutationFn: () => checkAgentImport(text),
    onError: (e) =>
      setError(
        lifecycleErrorText(
          e,
          t`We could not check the definition. Nothing was changed.`,
        ),
      ),
    onMutate: () => setError(''),
    onSuccess: setResult,
  })
  const create = useMutation({
    mutationFn: () => importAgent(text),
    onError: (e) =>
      setError(
        lifecycleErrorText(
          e,
          t`We could not create the agent. Nothing was changed.`,
        ),
      ),
    onSuccess: (r) => goToDraft(r.slug),
  })
  const onFile = async (file?: File) => {
    if (file) onText(await file.text())
  }
  return (
    <div className='max-w-3xl space-y-3 rounded-xl border border-gray-3 bg-surface p-4'>
      <InputTextarea
        label={t`Definition (YAML or JSON)`}
        minRows={10}
        value={text}
        onChange={onText}
      />
      <div className='flex flex-wrap items-center gap-2'>
        <Button
          color='gray'
          disabled={!text.trim()}
          label={t`Check definition`}
          loading={check.isPending}
          variant='outline'
          onClick={() => check.mutate()}
        />
        <label className='cursor-pointer text-13 text-primary-11'>
          {t`Choose a file`}
          <input
            accept='.yaml,.yml,.json'
            className='hidden'
            type='file'
            onChange={(e) => onFile(e.target.files?.[0])}
          />
        </label>
      </div>
      {error && <Alert text={error} variant='red' />}
      {result && (
        <div className='space-y-2'>
          <Alert
            variant={result.ok ? 'green' : 'red'}
            text={
              result.ok
                ? result.summary || t`Looks good.`
                : t`This definition has problems.`
            }
          />
          <ul className='list-disc pl-5 text-13 text-gray-11'>
            {result.errors.map((m) => (
              <li key={`e-${m}`}>{m}</li>
            ))}
            {result.warnings.map((m) => (
              <li key={`w-${m}`}>{m}</li>
            ))}
          </ul>
          {result.ok && (
            <Button
              label={t`Create draft`}
              loading={create.isPending}
              onClick={() => create.mutate()}
            />
          )}
        </div>
      )}
    </div>
  )
}

const ByLine = ({ name }: { name?: string }) => {
  const { t } = useLingui()
  return name ? t`By ${name}` : null
}

const TemplateGallery = () => {
  const { t } = useLingui()
  const goToDraft = useGoToDraft()
  const [picked, setPicked] = useState<string | null>(null)
  const [error, setError] = useState('')
  /** The name is taken: the server offers a free one; nothing is ever overwritten. */
  const [taken, setTaken] = useState<null | { id: string; slug: string }>(null)
  const templates = useQuery({
    queryFn: getAgentTemplates,
    queryKey: ['agent-templates'],
    retry: false,
  })
  const install = useMutation({
    mutationFn: (v: { id: string; slug?: string }) =>
      installAgentTemplate(v.id, undefined, v.slug),
    onError: (e, v) => {
      const free = suggestedSlugOf(e)
      if (free) {
        setTaken({ id: v.id, slug: free })
        return
      }
      setError(
        lifecycleErrorText(
          e,
          t`We could not add the template. Nothing was changed.`,
        ),
      )
    },
    onMutate: () => {
      setError('')
      setTaken(null)
    },
    onSuccess: (r) => {
      const tables = r.samples?.tables.length ?? 0
      const cases = r.samples?.testCases ?? 0
      showToast({
        message:
          tables || cases
            ? t`Your copy is ready, with ${tables} sample tables and ${cases} test cases. Try it, then run the evaluation.`
            : t`Your copy is ready. Try it, then add test cases.`,
        variant: 'success',
      })
      goToDraft(r.slug)
    },
  })
  const freeName = taken?.slug
  if (templates.isLoading) return <Skeleton className='h-32' />
  if (templates.isError)
    return (
      <Alert
        text={t`We could not load the templates. Nothing was changed. Try again in a moment.`}
        variant='red'
      />
    )
  return (
    <div className='space-y-3'>
      {error && <Alert text={error} variant='red' />}
      {templates.data?.length === 0 && (
        <Alert
          text={t`No templates are available yet. Start from blank instead; you can add rules and tables step by step.`}
          variant='primary'
        />
      )}
      <div className='grid gap-3 md:grid-cols-2'>
        {(templates.data ?? []).map((tpl) => (
          <div
            className='space-y-3 rounded-xl border border-gray-3 bg-surface p-4'
            key={tpl.id}
          >
            <div className='flex items-center justify-between gap-2'>
              <h3 className='text-15 font-semibold text-gray-13'>{tpl.name}</h3>
              <div className='flex gap-2'>
                {tpl.installed && <Badge color='gray' label={t`Already added`} />}
                {tpl.tag && <Badge color='violet' label={tpl.tag} />}
              </div>
            </div>
            <p className='text-13 text-gray-11'>{tpl.description}</p>
            {tpl.givesBack && tpl.givesBack.length > 0 && (
              <p className='text-12 text-gray-11'>
                <span className='font-medium text-gray-12'>{t`Gives back:`}</span>{' '}
                {tpl.givesBack.join(' · ')}
              </p>
            )}
            {taken?.id === tpl.id && freeName && (
              <div className='space-y-2'>
                <Alert
                  text={t`You already have an agent with this name. We never overwrite it. You can make the copy under the name ${freeName} instead.`}
                  variant='primary'
                />
                <Button
                  label={t`Create it as ${freeName}`}
                  loading={install.isPending}
                  size='sm'
                  onClick={() => install.mutate({ id: tpl.id, slug: freeName })}
                />
              </div>
            )}
            {picked === tpl.id ? (
              <div className='space-y-2'>
                <p className='text-13 text-gray-12'>
                  {t`This adds a copy to your account, with its sample rules, tables and test cases. It starts as a draft: nothing runs in your workflows until you publish it.`}
                </p>
                <div className='flex gap-2'>
                  <Button
                    label={t`Create my copy`}
                    loading={install.isPending}
                    size='sm'
                    onClick={() => install.mutate({ id: tpl.id })}
                  />
                  <Button
                    color='gray'
                    label={t`Cancel`}
                    size='sm'
                    variant='outline'
                    onClick={() => setPicked(null)}
                  />
                </div>
              </div>
            ) : (
              <div className='flex items-center justify-between'>
                <span className='text-12 text-gray-11'>
                  <ByLine name={tpl.by} />
                </span>
                {tpl.comingSoon ? (
                  <Badge color='gray' label={t`Coming soon`} />
                ) : (
                  <Button
                    label={t`Use this template`}
                    size='sm'
                    onClick={() => setPicked(tpl.id)}
                  />
                )}
              </div>
            )}
          </div>
        ))}
      </div>
      <p className='text-12 text-gray-11'>
        {t`Using a template makes your own copy. You own it and can change anything. If EZOFIS improves the template later, we offer the update. We never change your copy by ourselves.`}
      </p>
    </div>
  )
}

const NewAgentPage = ({ mode }: Props) => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const { can, isLoading, visible } = useAgentsModule()

  const modeTitles: Record<NewAgentMode, string> = {
    blank: t`From blank`,
    import: t`Import a definition`,
    template: t`From a template`,
  }
  const modeHints: Record<NewAgentMode, string> = {
    blank: t`Describe what it should do and add rules step by step.`,
    import: t`Paste or upload a YAML or JSON definition exported from another agent.`,
    template: t`Ready-made agents from EZOFIS with rules and test cases.`,
  }
  // "Agents > New agent (> how)" in the top bar.
  const breadcrumbs = useMemo(
    () => ({
      items: [
        { key: 'agents', label: t`Agents` },
        ...(mode
          ? [{ key: 'new', label: t`New agent` }, { label: modeTitles[mode] }]
          : [{ label: t`New agent` }]),
      ],
      onNavigate: (key?: string) =>
        void navigate({ to: key === 'new' ? '/agents/new' : '/agents' }),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mode, navigate, t],
  )
  useSettingsTopbar(breadcrumbs)

  const goBack = () => void navigate({ to: mode ? '/agents/new' : '/agents' })

  const header = (
    <header className='flex flex-wrap items-center justify-between gap-3 border-b border-gray-3 bg-surface px-4 py-2.5 shadow-xs'>
      <div className='flex min-w-0 flex-1 items-center gap-3'>
        <IconButton
          ariaLabel={mode ? t`Back` : t`Back to agents`}
          color='gray'
          icon='lucide:arrow-left'
          size='sm'
          title={mode ? t`Back` : t`Back to agents`}
          variant='ghost'
          onClick={goBack}
        />
        <div className='min-w-0 space-y-0.5'>
          <Title level={3} title={mode ? modeTitles[mode] : t`New agent`} />
          <p className='text-12 text-gray-11'>
            {mode
              ? modeHints[mode]
              : t`Pick how you want to start. You can change everything later.`}
          </p>
        </div>
      </div>
    </header>
  )

  if (isLoading)
    return (
      <div>
        {header}
        <Skeleton className='m-4 h-40' />
      </div>
    )
  if (!visible)
    return (
      <div>
        {header}
        <div className='px-4 pt-3'>
          <Alert
            text={t`Agents are not enabled for your account.`}
            variant='primary'
          />
        </div>
      </div>
    )
  if (!can('create'))
    return (
      <div>
        {header}
        <div className='px-4 pt-3'>
          <Alert
            text={t`You can see agents but not create them. Ask an administrator for access.`}
            variant='primary'
          />
        </div>
      </div>
    )

  const cards: Array<{
    description: string
    icon: string
    mode: NewAgentMode
    title: string
  }> = [
    {
      description: t`Ready-made agents from EZOFIS with rules and test cases. Recommended.`,
      icon: 'lucide:file-text',
      mode: 'template',
      title: t`From a template`,
    },
    {
      description: t`Describe what it should do and add rules step by step.`,
      icon: 'lucide:plus',
      mode: 'blank',
      title: t`From blank`,
    },
    {
      description: t`Paste or upload a YAML or JSON definition exported from another agent.`,
      icon: 'lucide:upload',
      mode: 'import',
      title: t`Import a definition`,
    },
  ]

  return (
    <div>
      {header}
      <div className='space-y-3 px-4 pt-3 pb-6'>
        {!mode && (
          <div className='grid gap-3 md:grid-cols-3'>
            {cards.map((c) => (
              <Link
                className='block rounded-xl border border-gray-3 bg-surface p-4 transition-colors hover:bg-gray-2'
                key={c.mode}
                params={{ mode: c.mode }}
                to='/agents/new/$mode'
              >
                <h3 className='text-15 font-semibold text-gray-13'>
                  {c.title}
                </h3>
                <p className='mt-1 text-13 text-gray-11'>{c.description}</p>
              </Link>
            ))}
          </div>
        )}
        {mode === 'template' && <TemplateGallery />}
        {mode === 'blank' && <BlankForm />}
        {mode === 'import' && <ImportForm />}
      </div>
    </div>
  )
}

NewAgentPage.displayName = 'NewAgentPage'
export default NewAgentPage
