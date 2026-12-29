import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { getTemplatePlan, type SystemTemplate } from '@/api/v6/templates'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import Modal from '@/components/base/Modal'
import Skeleton from '@/components/base/Skeleton'
import { templateIcon } from './moduleTemplates'
import {
  MODULE_ICON,
  useTemplateOutcome,
  useTemplatePlan,
} from './useTemplatePlan'

interface Props {
  template: SystemTemplate
  useLabel: string
  loading?: boolean
  onClose: () => void
  onUse: (template: SystemTemplate) => void
}

const H = ({ children }: { children: string }) => (
  <h4 className='mt-5 mb-2 text-14 font-semibold text-gray-13'>{children}</h4>
)

const Timeline = ({ rows }: { rows: [string, string][] }) => (
  <ol className='space-y-3'>
    {rows.map(([title, note], i) => (
      <li className='flex gap-3' key={`${title}-${i}`}>
        <span className='flex size-6 shrink-0 items-center justify-center rounded-full bg-primary-3 text-12 font-semibold text-primary-11'>
          {i + 1}
        </span>
        <div className='min-w-0'>
          <p className='text-14 font-medium text-gray-13'>{title}</p>
          <p className='text-12 text-gray-10'>{note}</p>
        </div>
      </li>
    ))}
  </ol>
)

/** The "What this sets up" preview of a template, in a popup: how it works, what gets created, what to finish. */
const TemplatePreview = ({
  loading,
  template,
  useLabel,
  onClose,
  onUse,
}: Props) => {
  const { t } = useLingui()
  const title = template.title
  const { finish, how, module, steps } = useTemplatePlan(template)
  const pills = [
    ...steps,
    ...(steps.length > 0 ? [] : [template.badge]),
  ].filter((s): s is string => !!s)
  const outcome = useTemplateOutcome(module)
  const plan = useQuery({
    queryKey: ['template-plan', template.module, template.id],
    retry: false,
    queryFn: () => getTemplatePlan(template),
  })
  const hasDesign = plan.data?.hasDesign === true
  const items = plan.data?.items ?? []
  const typeLabel = {
    agent: t`AI agent`,
    folder: t`Folder`,
    form: t`Form`,
    table: t`Table`,
    workflow: t`Workflow`,
  }
  return (
    <Modal width={560} opened onClose={onClose}>
      <div className='flex max-h-[85vh] flex-col'>
        <div className='flex items-center gap-3 border-b border-gray-3 px-5 py-4'>
          <span className='flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary-3 text-primary-11'>
            <Icon className='size-5' name={templateIcon(template.icon)} />
          </span>
          <div className='min-w-0 flex-1'>
            <h3 className='truncate text-16 font-semibold text-gray-13'>
              {title}
            </h3>
            <p className='text-12 text-gray-10'>
              {template.category} {t`template`}
            </p>
          </div>
          <IconButton
            ariaLabel={t`Close`}
            color='gray'
            icon='lucide:x'
            variant='outline'
            onClick={onClose}
          />
        </div>

        <div className='min-h-0 flex-1 overflow-y-auto px-5 py-4'>
          <p className='text-14 text-gray-13'>{template.description}</p>

          {(module === 'folders' || how.length > 0 || pills.length > 0) && (
            <H>{hasDesign ? t`How it works` : t`Suggested setup`}</H>
          )}
          {module === 'folders' ? (
            <ul className='space-y-1.5 rounded-lg bg-gray-2 p-3 text-13 text-gray-13'>
              {[title, ...steps].map((s, i) => (
                <li
                  className='flex items-center gap-2'
                  key={`${s}-${i}`}
                  style={{ paddingLeft: `${i * 20}px` }}
                >
                  <Icon
                    className='size-4 text-primary-10'
                    name='lucide:folder'
                  />
                  {s}
                </li>
              ))}
            </ul>
          ) : how.length > 0 ? (
            <Timeline rows={how} />
          ) : pills.length > 0 ? (
            <div className='flex flex-wrap gap-1.5'>
              {pills.map((s, i) => (
                <span
                  className='rounded-full bg-primary-3 px-3 py-1 text-12 font-medium text-primary-11'
                  key={`${s}-${i}`}
                >
                  {s}
                </span>
              ))}
            </div>
          ) : null}

          <H>{t`What gets created`}</H>
          {plan.isLoading ? (
            <Skeleton className='h-14' />
          ) : plan.isError ? (
            <p className='text-13 text-gray-10'>
              {t`We could not read what this template creates.`}
            </p>
          ) : (
            <>
              <ul className='space-y-2'>
                {items.map((x) => (
                  <li
                    className='flex items-center gap-3 rounded-lg border border-gray-3 p-3'
                    key={x.key}
                  >
                    <span className='flex size-9 shrink-0 items-center justify-center rounded-lg bg-gray-2 text-gray-11'>
                      <Icon
                        className='size-5'
                        name={
                          MODULE_ICON[`${x.kind}s` as const] ??
                          MODULE_ICON[module]
                        }
                      />
                    </span>
                    <div className='min-w-0 flex-1'>
                      <p className='truncate text-14 font-medium text-gray-13'>
                        {x.name}
                      </p>
                      <p className='text-12 text-gray-10'>
                        {typeLabel[x.kind]}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
              <p className='mt-2 flex gap-2 text-12 text-gray-10'>
                <Icon className='mt-0.5 size-4 shrink-0' name='lucide:info' />
                {outcome(hasDesign)}
              </p>
            </>
          )}

          <H>{t`What you finish after creating it`}</H>
          <Timeline rows={finish} />

          <p className='mt-5 flex gap-2 rounded-lg bg-primary-2 p-3 text-12 text-primary-11'>
            <Icon className='mt-0.5 size-4 shrink-0' name='lucide:info' />
            {t`You get your own copy to change. The template stays as it is, and you can delete the copy at any time.`}
          </p>
        </div>

        <div className='grid grid-cols-2 gap-3 border-t border-gray-3 px-5 py-4'>
          <Button
            className='justify-center'
            color='gray'
            label={t`Close`}
            variant='outline'
            onClick={onClose}
          />
          <Button
            className='justify-center'
            color='primary'
            icon={module === 'workflows' ? 'lucide:zap' : MODULE_ICON[module]}
            iconClass='text-surface'
            label={useLabel}
            labelClass='text-surface'
            loading={loading}
            variant='solid'
            onClick={() => onUse(template)}
          />
        </div>
      </div>
    </Modal>
  )
}

export default TemplatePreview
