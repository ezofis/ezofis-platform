import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import {
  type AgentTemplateItem,
  getAgentTemplates,
  installAgentTemplate,
  lifecycleErrorText,
  suggestedSlugOf,
} from '@/api/v6/agentLifecycle'
import Alert from '@/components/base/Alert'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import EmptyState from '@/components/base/EmptyState'
import Icon from '@/components/base/icon/Icon'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import InputText from '@/components/base/inputs/InputText'
import Skeleton from '@/components/base/Skeleton'
import showToast from '@/components/base/toast/showToast'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import cn from '@/utils/cn'
import CopyPanel from './CopyPanel'
import useGoToDraft from './useGoToDraft'

interface Props {
  viewOnly?: boolean
}

const ALL = '__all__'

const matches = (tpl: AgentTemplateItem, query: string) => {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return [tpl.name, tpl.description, tpl.tag, ...(tpl.givesBack ?? [])]
    .filter(Boolean)
    .some((s) => String(s).toLowerCase().includes(q))
}

const ByLine = ({ name }: { name: string }) => {
  const { t } = useLingui()
  return t`By ${name}`
}

/** "From a template": EZOFIS's ready-made agents; using one makes the person's own draft copy. */
const TemplateGallery = ({ viewOnly }: Props) => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const goToDraft = useGoToDraft()
  const [query, setQuery] = useState('')
  const [tag, setTag] = useState(ALL)
  const [picked, setPicked] = useState<null | string>(null)
  const [error, setError] = useState('')
  /** The name is taken: the server offers a free one; nothing is ever overwritten. */
  const [taken, setTaken] = useState<null | { id: string; slug: string }>(null)

  const templates = useQuery({
    queryFn: getAgentTemplates,
    queryKey: ['agent-templates'],
    retry: false,
  })
  const install = useMutation({
    mutationFn: (v: { id: string; name?: string; slug?: string }) =>
      installAgentTemplate(v.id, v.name, v.slug),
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

  const readsLabel: Record<string, string> = {
    documents: t`Documents`,
    text: t`Form details`,
  }
  const all = useMemo(() => templates.data ?? [], [templates.data])
  const tags = useMemo(
    () => [...new Set(all.flatMap((x) => (x.tag ? [x.tag] : [])))],
    [all],
  )
  const tagOptions = [
    { id: ALL, name: t`All` },
    ...tags.map((x) => ({ id: x, name: x })),
  ]
  const shown = all.filter(
    (x) => matches(x, query) && (tag === ALL || x.tag === tag),
  )

  const count = shown.length
  const pick = (tpl: AgentTemplateItem) => {
    setPicked(tpl.id)
    setTaken(null)
    setError('')
  }
  const createCopy = (tpl: AgentTemplateItem, copyName: string) => {
    const name = copyName.trim()
    install.mutate({
      id: tpl.id,
      name: name && name !== tpl.name ? name : undefined,
    })
  }

  if (templates.isLoading)
    return (
      <div className='mx-auto grid w-full max-w-6xl gap-4 md:grid-cols-2 xl:grid-cols-3'>
        {[0, 1, 2].map((i) => (
          <Skeleton className='h-52 rounded-xl' key={i} />
        ))}
      </div>
    )
  if (templates.isError)
    return (
      <div className='mx-auto w-full max-w-6xl space-y-2'>
        <Alert
          text={t`We could not load the templates. Nothing was changed. Try again in a moment.`}
          variant='red'
        />
        <Button
          color='gray'
          icon='tabler:refresh'
          label={t`Try again`}
          size='sm'
          variant='outline'
          onClick={() => templates.refetch()}
        />
      </div>
    )
  if (all.length === 0)
    return (
      <div className='flex justify-center py-10'>
        <EmptyState
          description={t`No templates are available yet. Start from blank instead; you can add rules and tables step by step.`}
          icon='lucide:layout-template'
          primaryActionLabel={t`Start from blank`}
          title={t`No templates yet`}
          onPrimaryAction={() =>
            navigate({ params: { mode: 'blank' }, to: '/agents/new/$mode' })
          }
        />
      </div>
    )

  return (
    <div className='mx-auto w-full max-w-6xl space-y-4'>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div className='flex flex-wrap items-center gap-3'>
          <InputText
            className='w-72'
            placeholder={t`Search templates...`}
            value={query}
            leftSection={
              <Icon className='size-4 text-gray-10' name='lucide:search' />
            }
            onChange={setQuery}
          />
          {tags.length > 1 && (
            <InputSegmentedControl
              className='w-96'
              options={tagOptions}
              value={tagOptions.find((o) => o.id === tag) ?? tagOptions[0]}
              onChange={(o) => setTag(String(o.id))}
            />
          )}
        </div>
        <p className='text-12 text-gray-10'>
          {shown.length === 1 ? t`1 template` : t`${count} templates`}
        </p>
      </div>

      {error && <Alert text={error} variant='red' />}

      {shown.length === 0 ? (
        <div className='flex justify-center py-10'>
          <EmptyState
            description={t`Try another word, or clear the search.`}
            icon='lucide:search-x'
            primaryActionLabel={t`Clear search`}
            title={t`No templates match`}
            onPrimaryAction={() => {
              setQuery('')
              setTag(ALL)
            }}
          />
        </div>
      ) : (
        <div className='grid gap-4 md:grid-cols-2 xl:grid-cols-3'>
          {shown.map((tpl) => {
            const open = picked === tpl.id
            const freeName = taken?.id === tpl.id ? taken.slug : null
            const reads = (tpl.accepts ?? []).map((a) => readsLabel[a] ?? a)
            return (
              <article
                key={tpl.id}
                className={cn(
                  'animate-in fade-in slide-in-from-bottom-2 flex h-full flex-col overflow-hidden rounded-xl border border-gray-3 bg-surface-primary shadow-xs transition-all duration-300 hover:border-primary-6 hover:shadow-md',
                  open && 'border-primary-9',
                  tpl.comingSoon && 'opacity-70',
                )}
              >
                <div className='flex-1 space-y-3 p-5'>
                  <div className='flex items-start gap-3'>
                    <div className='flex size-10 shrink-0 items-center justify-center rounded-xl bg-purple-2 text-purple-11'>
                      <AiBrandIcon
                        className='size-5'
                        variant='outline-purple'
                      />
                    </div>
                    <div className='min-w-0 flex-1 space-y-1'>
                      <h3 className='text-15 font-semibold text-gray-13'>
                        {tpl.name}
                      </h3>
                      <div className='flex flex-wrap gap-1.5'>
                        {tpl.tag && <Badge color='violet' label={tpl.tag} />}
                        {tpl.installed && (
                          <Badge color='green' label={t`Already added`} />
                        )}
                        {tpl.comingSoon && (
                          <Badge color='gray' label={t`Coming soon`} />
                        )}
                      </div>
                    </div>
                  </div>
                  <p className='line-clamp-3 text-13 text-gray-11'>
                    {tpl.description}
                  </p>
                  {(reads.length > 0 || (tpl.givesBack?.length ?? 0) > 0) && (
                    <dl className='space-y-1.5 text-12'>
                      {reads.length > 0 && (
                        <div className='flex gap-2'>
                          <dt className='w-20 shrink-0 text-gray-10'>{t`Reads`}</dt>
                          <dd className='text-gray-12'>{reads.join(' · ')}</dd>
                        </div>
                      )}
                      {tpl.givesBack && tpl.givesBack.length > 0 && (
                        <div className='flex gap-2'>
                          <dt className='w-20 shrink-0 text-gray-10'>
                            {t`Gives back`}
                          </dt>
                          <dd className='text-gray-12'>
                            {tpl.givesBack.join(' · ')}
                          </dd>
                        </div>
                      )}
                    </dl>
                  )}
                </div>

                {open ? (
                  <CopyPanel
                    freeName={freeName}
                    pending={install.isPending}
                    templateName={tpl.name}
                    viewOnly={viewOnly}
                    onCancel={() => setPicked(null)}
                    onCreate={(name) => createCopy(tpl, name)}
                    onCreateAs={(slug) => install.mutate({ id: tpl.id, slug })}
                  />
                ) : (
                  <div className='flex items-center justify-between gap-2 border-t border-gray-3 px-5 py-3'>
                    <span className='truncate text-12 text-gray-10'>
                      {tpl.by ? <ByLine name={tpl.by} /> : null}
                    </span>
                    {!tpl.comingSoon && (
                      <Button
                        data-view-only={viewOnly || undefined}
                        disabled={viewOnly}
                        label={t`Use this template`}
                        size='sm'
                        variant={tpl.installed ? 'outline' : undefined}
                        onClick={() => pick(tpl)}
                      />
                    )}
                  </div>
                )}
              </article>
            )
          })}
        </div>
      )}
    </div>
  )
}

TemplateGallery.displayName = 'TemplateGallery'
export default TemplateGallery
