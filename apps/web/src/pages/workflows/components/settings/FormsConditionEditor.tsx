import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { getWorkflowFormsQueryOptions } from '@/api/form/queries'
import InputLabel from '@/components/base/inputs/InputLabel'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSelectMultiple from '@/components/base/inputs/InputSelectMultiple'
import useWorkflowStore from '../../stores/useWorkflowStore'
import {
  type FormsCondition,
  parseFormsCondition,
  sameFormId,
} from '../../utils/multiForm'

interface Props {
  value: unknown
  onChange: (value: FormsCondition) => void
}

/**
 * Condition → "By forms filled": Satisfied when any / all of the picked forms are filled
 * (or not filled) on the request. Chain conditions for more than two paths.
 */
export default function FormsConditionEditor({ value, onChange }: Props) {
  const { t } = useLingui()
  const multiForm = useWorkflowStore((s) => s.multiForm)
  const { data } = useQuery(getWorkflowFormsQueryOptions())
  const allForms: Array<{ id: number | string; name: string }> = Array.isArray(
    data,
  )
    ? data
    : []

  const condition = parseFormsCondition(value)
  const formOptions = multiForm.forms.map((f) => ({
    id: f.formId,
    name: allForms.find((a) => sameFormId(a.id, f.formId))?.name || t`Form`,
  }))

  const combineOptions = [
    { id: 'ANY', name: t`any` },
    { id: 'ALL', name: t`all` },
  ]
  const operatorOptions = [
    { id: 'FILLED', name: t`are filled` },
    { id: 'NOT_FILLED', name: t`are not filled` },
  ]

  const update = (patch: Partial<FormsCondition>) =>
    onChange({ ...condition, ...patch })

  return (
    <div className='animate-in fade-in slide-in-from-top-2 flex flex-col gap-3 duration-300'>
      <p className='text-12 text-gray-10'>
        {t`Routes the request by which forms the requester filled, not by field values.`}
      </p>

      <div className='flex flex-col gap-2 rounded-lg border border-gray-3 bg-gray-1 p-3'>
        <div className='flex flex-wrap items-center gap-2'>
          <span className='text-13 text-gray-11'>{t`Satisfied when`}</span>
          <div className='w-20'>
            <InputSelect
              className='bg-surface'
              options={combineOptions}
              value={
                combineOptions.find((o) => o.id === condition.combine) ?? null
              }
              onChange={(o) =>
                update({ combine: o?.id === 'ALL' ? 'ALL' : 'ANY' })
              }
            />
          </div>
          <span className='text-13 text-gray-11'>{t`of these forms`}</span>
          <div className='w-32'>
            <InputSelect
              className='bg-surface'
              options={operatorOptions}
              value={
                operatorOptions.find((o) => o.id === condition.operator) ?? null
              }
              onChange={(o) =>
                update({
                  operator: o?.id === 'NOT_FILLED' ? 'NOT_FILLED' : 'FILLED',
                })
              }
            />
          </div>
        </div>

        <div className='flex flex-col gap-1.5'>
          <InputLabel label={t`Forms`} required />
          <InputSelectMultiple
            className='bg-surface'
            options={formOptions}
            placeholder={t`Pick one or more forms`}
            value={formOptions.filter((o) =>
              condition.forms.some((id) => sameFormId(id, o.id)),
            )}
            onChange={(list) =>
              update({ forms: list.map((o) => String(o.id)) })
            }
          />
          {condition.forms.length === 0 && (
            <span className='text-12 text-red-11'>
              {t`Pick at least one form.`}
            </span>
          )}
        </div>
      </div>

      <div className='flex flex-col gap-1 rounded-lg border border-gray-3 bg-surface p-3 text-12 text-gray-10'>
        <span>
          <b className='font-medium text-gray-12'>{t`Satisfied`}</b>{' '}
          {t`goes to the step on the Satisfied connection; otherwise it takes Not satisfied.`}
        </span>
        <span>
          <b className='font-medium text-gray-12'>{t`any`}</b>{' '}
          {t`sends different forms to the same step, for example any of Motor, Home.`}
        </span>
        <span>
          <b className='font-medium text-gray-12'>{t`More paths`}</b>{' '}
          {t`chain another condition on Not satisfied, for example Health, then Motor.`}
        </span>
      </div>
    </div>
  )
}
