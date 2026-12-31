import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import {
  getTemplatePlan,
  type SystemTemplate,
  type TemplatePlanItem,
} from '@/api/v6/templates'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputText from '@/components/base/inputs/InputText'
import Modal from '@/components/base/Modal'
import Skeleton from '@/components/base/Skeleton'
import { templateIcon } from './moduleTemplates'
import { MODULE_ICON, useTemplateOutcome } from './useTemplatePlan'

interface Props {
  template: SystemTemplate
  onCancel: () => void
  onConfirm: (name: string, names: Record<string, string>) => void
}

const KIND_ICON: Record<TemplatePlanItem['kind'], string> = {
  agent: 'lucide:bot',
  folder: 'lucide:folder',
  form: 'lucide:file-text',
  table: 'lucide:table-2',
  workflow: 'lucide:workflow',
}

/** "Use <template>?": pick the name of your copy, see what gets created, then create it. */
const UseTemplateDialog = ({ template, onCancel, onConfirm }: Props) => {
  const { t } = useLingui()
  const outcome = useTemplateOutcome(template.module)
  const [name, setName] = useState(template.title)
  const [renamed, setRenamed] = useState<Record<string, string>>({})
  const clean = name.trim()
  // What really gets created comes from the template's saved design.
  const plan = useQuery({
    queryKey: ['template-plan', template.module, template.id],
    retry: false,
    queryFn: () => getTemplatePlan(template),
  })
  const items = plan.data?.items ?? []
  const extras = items.filter((x) => x.key !== 'main')
  const typeLabel: Record<TemplatePlanItem['kind'], string> = {
    agent: t`AI agent`,
    folder: t`Folder`,
    form: t`Form`,
    table: t`Table`,
    workflow: t`Workflow`,
  }
  // Until renamed, the form and folder are named like the copy, and an agent "<copy> - <agent>" (what the API does).
  const nameOf = (x: TemplatePlanItem) =>
    renamed[x.key] ??
    (x.kind === 'agent'
      ? `${clean || template.title} - ${x.name}`
      : clean || template.title)
  const names = () =>
    Object.fromEntries(
      extras
        .map((x) => [x.key, (renamed[x.key] ?? '').trim()] as const)
        .filter(([, v]) => v),
    )

  return (
    <Modal width={520} opened onClose={onCancel}>
      <form
        className='flex flex-col'
        onSubmit={(e) => {
          e.preventDefault()
          if (clean) onConfirm(clean, names())
        }}
      >
        <div className='flex items-start gap-3 px-6 pt-6'>
          <span className='flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary-3 text-primary-11'>
            <Icon className='size-5' name={templateIcon(template.icon)} />
          </span>
          <div className='min-w-0'>
            <h3 className='text-16 font-semibold text-gray-13'>
              {t`Use this template?`}
            </h3>
            <p className='text-13 text-gray-10'>{template.description}</p>
          </div>
        </div>

        <div className='space-y-4 px-6 py-5'>
          <InputText
            label={t`Name of your copy`}
            value={name}
            autoFocus
            onChange={setName}
          />

          <div>
            <p className='mb-2 text-14 font-semibold text-gray-13'>
              {t`What gets created`}
              {plan.isSuccess ? ` (${extras.length + 1})` : ''}
            </p>
            {plan.isSuccess ? (
              <ul className='space-y-2'>
                <li className='flex items-center gap-2 rounded-lg bg-gray-2 px-3 py-2 text-13'>
                  <Icon
                    className='size-4 text-primary-10'
                    name={KIND_ICON[items[0]?.kind ?? 'workflow']}
                  />
                  <span className='min-w-0 flex-1 truncate text-gray-13'>
                    {clean || template.title}
                  </span>
                  <span className='text-12 text-gray-10'>
                    {typeLabel[items[0]?.kind ?? 'workflow']}
                  </span>
                </li>
                {extras.map((x) => (
                  <li
                    className='flex items-center gap-2 rounded-lg bg-gray-2 px-3 py-2 text-13'
                    key={x.key}
                  >
                    <Icon
                      className='size-4 shrink-0 text-primary-10'
                      name={KIND_ICON[x.kind]}
                    />
                    <div className='min-w-0 flex-1'>
                      <InputText
                        aria-label={`${typeLabel[x.kind]} ${t`name`}`}
                        value={nameOf(x)}
                        onChange={(v) =>
                          setRenamed((r) => ({ ...r, [x.key]: v }))
                        }
                      />
                    </div>
                    <span className='w-16 shrink-0 text-12 text-gray-10'>
                      {typeLabel[x.kind]}
                    </span>
                  </li>
                ))}
              </ul>
            ) : plan.isLoading ? (
              <Skeleton className='h-9' />
            ) : (
              <p className='text-13 text-gray-10'>
                {t`We could not read what this template creates.`}
              </p>
            )}
            {plan.isSuccess ? (
              <p className='mt-2 text-12 text-gray-11'>
                {outcome(plan.data.hasDesign)}
              </p>
            ) : null}
          </div>

          <p className='flex gap-2 text-12 text-gray-10'>
            <Icon className='mt-0.5 size-4 shrink-0' name='lucide:info' />
            {t`This makes an editable copy of your own. The template stays as it is.`}
          </p>
        </div>

        <div className='flex justify-end gap-3 border-t border-gray-3 px-6 py-4'>
          <Button
            color='gray'
            label={t`Cancel`}
            variant='outline'
            onClick={onCancel}
          />
          <Button
            color='primary'
            disabled={!clean}
            icon={MODULE_ICON[template.module]}
            iconClass='text-surface'
            label={t`Create copy`}
            labelClass='text-surface'
            type='submit'
            variant='solid'
          />
        </div>
      </form>
    </Modal>
  )
}

export default UseTemplateDialog
