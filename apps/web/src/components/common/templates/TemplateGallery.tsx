import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useRef, useState } from 'react'
import {
  type BuildStep,
  createFromTemplate,
  listSystemTemplates,
  type SystemTemplate,
  type TemplateModule,
} from '@/api/v6/templates'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import EmptyState from '@/components/base/EmptyState'
import Menu from '@/components/base/menu/Menu'
import MenuItem from '@/components/base/menu/MenuItem'
import Skeleton from '@/components/base/Skeleton'
import showToast from '@/components/base/toast/showToast'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import CustomFilter from '@/components/common/CustomFilter'
import BuildingDialog from './BuildingDialog'
import { type NewActions, templatesQueryKey } from './moduleTemplates'
import TemplateCard from './TemplateCard'
import useModuleTemplateText from './useModuleTemplateText'
import UseTemplateDialog from './UseTemplateDialog'

interface Props {
  module: TemplateModule
  /** A copy was made: open it in the module's builder. */
  onCopied: (id: string) => void
  /** Back to the module's own list (the "My ..." tab). */
  onGoMine?: () => void
  /** The + button in the filter bar (opens the builder from scratch). */
  onNew?: NewActions
}

type Run = {
  name: string
  names?: Record<string, string>
  template: SystemTemplate
}

const matches = (tpl: SystemTemplate, q: string) =>
  !q ||
  [tpl.title, tpl.description, tpl.category, tpl.strip, ...tpl.tags]
    .filter(Boolean)
    .some((s) => String(s).toLowerCase().includes(q))

/** Category chips, search, the New button and a responsive card grid of the module's templates. */
const TemplateGallery = ({ module, onCopied, onGoMine, onNew }: Props) => {
  const { t } = useLingui()
  const text = useModuleTemplateText(module)
  const queryClient = useQueryClient()
  const [category, setCategory] = useState<null | string>(null)
  const [query, setQuery] = useState('')
  const [confirm, setConfirm] = useState<null | SystemTemplate>(null)
  const [building, setBuilding] = useState<null | {
    name: string
    template: SystemTemplate
  }>(null)
  const [madeId, setMadeId] = useState<null | string>(null)
  const [buildSteps, setBuildSteps] = useState<BuildStep[]>([])

  const templates = useQuery({
    queryKey: templatesQueryKey(module),
    retry: false,
    queryFn: () => listSystemTemplates(module),
  })
  // A copy keeps being made after its window is closed, so each run is told apart from the one on screen.
  const shownRun = useRef<null | Run>(null)
  const use = useMutation({
    mutationFn: (run: Run) =>
      createFromTemplate(run.template, run.name, run.names, (next) => {
        if (shownRun.current === run) setBuildSteps(next)
      }),
    onError: (e, run) => {
      if (shownRun.current === run) setBuilding(null)
      const body = (e as { response?: { data?: { error?: string } } })?.response
        ?.data
      showToast({
        message: body?.error ?? t`We could not finish your copy.`,
        variant: 'error',
      })
    },
    onSuccess: (id, run) => {
      void queryClient.invalidateQueries({ queryKey: ['agents-overview'] })
      if (shownRun.current === run) setMadeId(id)
      else {
        const { name } = run
        showToast({ message: t`${name} is ready.`, variant: 'success' })
      }
    },
  })

  const all = useMemo(() => templates.data ?? [], [templates.data])
  const categories = useMemo(
    () => [...new Set(all.map((x) => x.category))],
    [all],
  )
  const q = query.trim().toLowerCase()
  const shown = all.filter(
    (x) => (!category || x.category === category) && matches(x, q),
  )

  return (
    <section
      aria-label={text.heading}
      className='flex min-h-0 flex-1 flex-col gap-5'
    >
      <div className='shrink-0'>
        <CustomFilter
          activeFilters={category ? { category } : {}}
          searchPlaceholder={text.search}
          searchQuery={query}
          showReset={Boolean(category || query)}
          addButton={
            onNew && !onNew.ai
              ? { tooltip: text.newLabel, onClick: onNew.manual }
              : undefined
          }
          afterSearchActions={
            onNew?.ai ? (
              <Menu
                position='bottom-end'
                width={200}
                withinPortal
                target={
                  <IconButton
                    ariaLabel={text.newLabel}
                    color='primary'
                    icon='lucide:plus'
                    size='md'
                    tooltip={text.newLabel}
                    variant='solid'
                  />
                }
              >
                <MenuItem
                  icon='lucide:wrench'
                  label={t`Manual builder`}
                  onClick={onNew.manual}
                />
                <MenuItem
                  label={t`AI builder`}
                  leftSection={
                    <AiBrandIcon className='size-4' variant='outline-purple' />
                  }
                  onClick={onNew.ai}
                />
              </Menu>
            ) : undefined
          }
          filters={[
            {
              id: 'category',
              label: t`Category`,
              options: categories.map((c) => ({ label: c, value: c })),
            },
          ]}
          onFilterChange={(_, value) => setCategory(value || null)}
          onReset={() => {
            setCategory(null)
            setQuery('')
          }}
          onSearchChange={setQuery}
        />
      </div>
      <div className='-m-2 flex min-h-0 flex-1 flex-col gap-5 overflow-x-hidden overflow-y-auto p-2'>
        <div className='space-y-1.5 px-1'>
          <h2 className='text-16 font-semibold text-gray-13'>{text.heading}</h2>
          <p className='text-13 leading-5 text-gray-11'>{text.subtext}</p>
        </div>

        {templates.isLoading ? (
          <div className='grid gap-5 pb-4 sm:grid-cols-2 xl:grid-cols-3'>
            {[0, 1, 2].map((i) => (
              <Skeleton className='h-60 rounded-xl' key={i} />
            ))}
          </div>
        ) : templates.isError ? (
          <div className='space-y-2'>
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
        ) : shown.length === 0 ? (
          <div className='flex justify-center py-10'>
            <EmptyState
              description={t`Try a different search or category.`}
              icon='lucide:layout-template'
              title={t`No templates match`}
            />
          </div>
        ) : (
          <div className='grid gap-5 pb-4 sm:grid-cols-2 xl:grid-cols-3'>
            {shown.map((tpl, i) => (
              <TemplateCard
                index={i}
                key={tpl.id}
                template={tpl}
                useLabel={text.useLabel}
                onUse={setConfirm}
              />
            ))}
          </div>
        )}
      </div>
      {confirm ? (
        <UseTemplateDialog
          template={confirm}
          onCancel={() => setConfirm(null)}
          onConfirm={(name, names) => {
            const tpl = confirm
            setConfirm(null)
            setMadeId(null)
            setBuildSteps([])
            setBuilding({ name, template: tpl })
            const run = { name, names, template: tpl }
            shownRun.current = run
            use.mutate(run)
          }}
        />
      ) : null}
      {building ? (
        <BuildingDialog
          done={madeId !== null}
          name={building.name}
          steps={buildSteps}
          template={building.template}
          onGoMine={() => {
            setBuilding(null)
            showToast({ message: t`Your copy is ready.`, variant: 'success' })
            onGoMine?.()
          }}
          onHide={() => {
            shownRun.current = null
            setBuilding(null)
          }}
          onOpen={() => {
            const id = madeId
            setBuilding(null)
            if (id) onCopied(id)
          }}
        />
      ) : null}
    </section>
  )
}

export default TemplateGallery
