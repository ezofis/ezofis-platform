import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { type ReactNode, useState } from 'react'
import { getWorkflowFormsQueryOptions } from '@/api/form/queries'
import Icon from '@/components/base/icon/Icon'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import cn from '@/utils/cn'
import useWorkflowStore from '../../../stores/useWorkflowStore'
import {
  parseStageFormAccess,
  sameFormId,
  stageAccessFor,
  type StageFormAccess,
  stagePreview,
} from '../../../utils/multiForm'

interface Props {
  nodeData: Record<string, any>
  updateNodeData: (key: string, value: any) => void
  /** Editable / Visible / Mandatory fields for one form, opened from its card. */
  renderFieldSettings?: (
    formId: string,
    access: StageFormAccess['access'],
  ) => ReactNode
}

/**
 * Stage → Security & Form Access → "Form access at this stage" (multi-form workflows only).
 * Each connected form gets its own access, its rule for "the requester didn't fill it", and
 * "Must complete before approving". "Check it" previews what this stage will see.
 */
export default function StageFormAccessSection({
  nodeData,
  renderFieldSettings,
  updateNodeData,
}: Props) {
  const { t } = useLingui()
  const multiForm = useWorkflowStore((s) => s.multiForm)
  const { data } = useQuery(getWorkflowFormsQueryOptions())
  const allForms: Array<{ id: number | string; name: string }> = Array.isArray(
    data,
  )
    ? data
    : []
  const [openFieldsFor, setOpenFieldsFor] = useState('')
  const [previewFilled, setPreviewFilled] = useState<string[]>(() =>
    multiForm.forms.filter((f) => f.required).map((f) => f.formId),
  )

  if (!multiForm.enabled) return null

  const saved = parseStageFormAccess(nodeData.formAccess)
  const accessOf = (formId: string) => stageAccessFor(saved, formId)
  const nameOf = (formId: string) =>
    allForms.find((f) => sameFormId(f.id, formId))?.name || t`Form`

  const save = (formId: string, patch: Partial<StageFormAccess>) => {
    const next = multiForm.forms.map((f) => {
      const current = accessOf(f.formId)
      if (!sameFormId(f.formId, formId)) return current
      const merged = { ...current, ...patch }
      return {
        ...merged,
        mustComplete: merged.access === 'EDIT' && merged.mustComplete,
      }
    })
    updateNodeData('formAccess', next)
  }

  const accessOptions = [
    { id: 'EDIT', name: t`Edit` },
    { id: 'VIEW', name: t`View only` },
    { id: 'HIDDEN', name: t`Hidden` },
  ]
  const notFilledOptions = [
    { id: 'HIDE', name: t`Don't show` },
    { id: 'SHOW', name: t`Show it empty` },
  ]

  const previewText = (formId: string) => {
    switch (stagePreview(accessOf(formId), previewFilled.includes(formId))) {
      case 'EDIT':
        return {
          text: accessOf(formId).mustComplete
            ? t`Shown, can edit, must complete`
            : t`Shown, can edit`,
          tone: 'ok',
        }
      case 'VIEW':
        return { text: t`Shown, view only`, tone: 'muted' }
      case 'EMPTY_EDIT':
        return { text: t`Shown empty, this stage fills it`, tone: 'warn' }
      case 'EMPTY_VIEW':
        return { text: t`Shown as not filled`, tone: 'muted' }
      case 'NOT_FILLED':
        return { text: t`Not shown, not filled`, tone: 'muted' }
      default:
        return { text: t`Not shown, hidden here`, tone: 'muted' }
    }
  }

  return (
    <div className='space-y-3 rounded-xl bg-surface-muted p-3'>
      <div className='flex items-center gap-2.5 px-1'>
        <Icon className='h-4 w-4 text-primary-9' name='lucide:files' />
        <div className='flex flex-col space-y-1'>
          <span className='text-13 font-medium text-gray-12'>
            {t`Form access at this stage`}
          </span>
          <span className='text-11 leading-tight text-gray-9'>
            {t`Set what users at this stage can do with each form.`}
          </span>
        </div>
      </div>

      <div className='flex min-w-0 flex-col gap-3'>
        {multiForm.forms.map((f) => {
          const a = accessOf(f.formId)
          const hidden = a.access === 'HIDDEN'
          return (
            <div
              key={f.formId}
              className={cn(
                'animate-in fade-in flex min-w-0 flex-col gap-3 rounded-lg border border-gray-3 px-3.5 pt-3 pb-2 transition-colors duration-200 hover:border-primary-5',
                hidden ? 'bg-gray-1' : 'bg-surface',
              )}
            >
              <div className='flex items-center justify-between gap-2 border-b border-gray-3 pb-2.5'>
                <span
                  className={cn(
                    'truncate text-14 font-semibold',
                    hidden ? 'text-gray-9' : 'text-gray-12',
                  )}
                >
                  {nameOf(f.formId)}
                </span>
                {hidden && (
                  <span className='shrink-0 rounded-full bg-gray-3 px-2 py-0.5 text-11 font-medium text-gray-10'>
                    {t`Hidden here`}
                  </span>
                )}
              </div>
              <div className='grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] items-center gap-x-4 gap-y-3'>
                <span className='text-13 leading-5 text-gray-11'>{t`Access`}</span>
                <InputSelect
                  className='bg-surface'
                  options={accessOptions}
                  value={accessOptions.find((o) => o.id === a.access) ?? null}
                  onChange={(o) =>
                    save(f.formId, {
                      access: (o?.id as StageFormAccess['access']) ?? 'VIEW',
                    })
                  }
                />
                <span className='text-13 leading-5 text-gray-11'>
                  {t`If the requester didn't fill it`}
                </span>
                <InputSelect
                  className='bg-surface'
                  disabled={hidden}
                  options={notFilledOptions}
                  value={
                    notFilledOptions.find((o) => o.id === a.whenNotFilled) ??
                    null
                  }
                  onChange={(o) =>
                    save(f.formId, {
                      whenNotFilled: o?.id === 'SHOW' ? 'SHOW' : 'HIDE',
                    })
                  }
                />
                <span className='text-13 leading-5 text-gray-11'>
                  {t`Must complete before approving`}
                </span>
                <div>
                  <InputSwitch
                    checked={a.mustComplete}
                    disabled={a.access !== 'EDIT'}
                    onChange={(checked) =>
                      save(f.formId, { mustComplete: Boolean(checked) })
                    }
                  />
                </div>
              </div>
              {renderFieldSettings && !hidden && (
                <div className='-mx-1.5 flex flex-col gap-2 border-t border-gray-3 pt-1.5'>
                  <button
                    className='group flex w-full items-center justify-between gap-3 rounded-md px-1.5 py-2 text-left transition-colors hover:bg-gray-2 active:bg-gray-3'
                    type='button'
                    onClick={() =>
                      setOpenFieldsFor((id) =>
                        sameFormId(id, f.formId) ? '' : f.formId,
                      )
                    }
                  >
                    <span className='flex min-w-0 items-center gap-2.5'>
                      <Icon
                        className='size-4 shrink-0 text-primary-9'
                        name='lucide:sliders-horizontal'
                      />
                      <span className='shrink-0 text-13 font-medium text-gray-12'>
                        {t`Field settings`}
                      </span>
                      <span className='truncate text-12 text-gray-9'>
                        {t`Hide, view or edit each field`}
                      </span>
                    </span>
                    <Icon
                      name='lucide:chevron-down'
                      className={cn(
                        'size-4 text-gray-9 transition-transform duration-200',
                        sameFormId(openFieldsFor, f.formId) && 'rotate-180',
                      )}
                    />
                  </button>
                  {sameFormId(openFieldsFor, f.formId) && (
                    <div className='animate-in fade-in slide-in-from-top-1 px-1.5 pb-1.5 duration-200'>
                      {renderFieldSettings(f.formId, a.access)}
                    </div>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>

      <p className='px-1 text-11 leading-snug text-gray-9'>
        {t`Show it empty with Edit lets this stage fill a form the requester skipped.`}
      </p>

      <div className='flex flex-col gap-2 rounded-lg border border-secondary-6 bg-surface p-2.5'>
        <div className='flex items-center justify-between gap-2'>
          <span className='text-13 font-medium text-gray-12'>
            {t`Check it: what will this stage see?`}
          </span>
          <span className='rounded-full bg-secondary-3 px-2 py-0.5 text-11 font-medium text-secondary-11'>
            {t`Preview`}
          </span>
        </div>
        <span className='text-12 text-gray-10'>
          {t`Tick the forms the requester filled.`}
        </span>
        <div className='flex flex-wrap gap-x-3 gap-y-1.5'>
          {multiForm.forms.map((f) => (
            <InputCheckbox
              checked={previewFilled.includes(f.formId)}
              key={f.formId}
              label={nameOf(f.formId)}
              onChange={(checked) =>
                setPreviewFilled((list) =>
                  checked
                    ? [...list, f.formId]
                    : list.filter((id) => id !== f.formId),
                )
              }
            />
          ))}
        </div>
        <ul className='divide-y divide-dashed divide-gray-3'>
          {multiForm.forms.map((f) => {
            const p = previewText(f.formId)
            return (
              <li
                className='flex items-center justify-between gap-2 py-1.5'
                key={f.formId}
              >
                <span className='truncate text-12 text-gray-12'>
                  {nameOf(f.formId)}
                </span>
                <span
                  className={cn(
                    'shrink-0 rounded-full px-2 py-0.5 text-11 font-medium',
                    p.tone === 'ok' && 'bg-green-3 text-green-11',
                    p.tone === 'warn' && 'bg-orange-3 text-orange-11',
                    p.tone === 'muted' && 'bg-gray-2 text-gray-10',
                  )}
                >
                  {p.text}
                </span>
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}
