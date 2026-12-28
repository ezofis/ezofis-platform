import { useEffect, useState } from 'react'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import { getFieldTypeName } from '@/helpers/fieldTypeNames'
import type { FieldSettingsTab } from '@/pages/form-builder/components/common/fieldSettingsTabs'
import { getMissingRequiredSettings } from '@/pages/form-builder/helpers/requiredSettings'
import { useBuilderUiStore } from '@/pages/form-builder/store/builderUiStore'
import {
  type Question,
  useFormStore,
} from '@/pages/form-builder/store/formStore'
import cn from '@/utils/cn'

// The tab that holds each setting getMissingRequiredSettings can report.
const TAB_OF_SETTING: Record<string, FieldSettingsTab> = {
  'At least one column': 'setup',
  'Field name': 'setup',
  'Fields to fill from earlier entries': 'fill',
  'Fields to fill from the match': 'fill',
  'Master field to match': 'fill',
  'Master form': 'fill',
}

interface Props {
  icon: string
  question: Question
}

/**
 * Header of the new field panel, as in the design: the field's name with a
 * Ready / "1 to fix" pill, its type and section, buttons to step through the
 * fields, and a banner that opens the tab with the setting to finish.
 */
export default function FieldPanelHeader({ icon, question }: Props) {
  const panels = useFormStore((state) => state.panels)
  const updateQuestion = useFormStore((state) => state.updateQuestion)
  const setActiveQuestionId = useFormStore((state) => state.setActiveQuestionId)
  const setSidebarOpen = useFormStore((state) => state.setSidebarOpen)
  const setFieldTab = useBuilderUiStore((state) => state.setFieldTab)

  const [label, setLabel] = useState(question.label || '')
  const [editing, setEditing] = useState(false)
  useEffect(() => setLabel(question.label || ''), [question.id, question.label])

  const panel = (panels ?? []).find((p) =>
    (p.fields ?? []).some((f) => f?.id === question.id),
  )
  const sectionName = String(panel?.settings?.title ?? '').trim()
  const typeName =
    getFieldTypeName(question.type) ?? question.type.replace(/_/g, ' ')

  const order = (panels ?? []).flatMap((p) => p.fields ?? []).filter(Boolean)
  const at = order.findIndex((f) => f.id === question.id)
  const step = (by: number) => {
    const next = order[at + by]
    if (next) setActiveQuestionId(next.id)
  }

  const missing = getMissingRequiredSettings(
    panel ? [{ ...panel, fields: [question] }] : [],
  )
  const issue = missing[0]

  const saveLabel = () => {
    if (label.trim() !== '') updateQuestion(question.id, { label })
    setEditing(false)
  }

  return (
    <div className='shrink-0 border-b border-gray-3 bg-surface'>
      <div className='flex items-start gap-2.5 px-3.5 pt-3 pb-2.5'>
        <div className='flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary-1 text-primary-9'>
          <Icon height={16} name={icon} width={16} />
        </div>
        <div className='min-w-0 flex-1'>
          <div className='flex min-w-0 items-center gap-2'>
            {editing ? (
              <input
                aria-label='Field name'
                autoFocus
                className='min-w-0 flex-1 border-b-2 border-primary-9 bg-surface px-0.5 text-15/5 font-semibold text-gray-13 focus:outline-none'
                type='text'
                value={label}
                onBlur={saveLabel}
                onChange={(e) => setLabel(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && saveLabel()}
              />
            ) : (
              <button
                className='min-w-0 truncate text-left text-15/5 font-semibold text-gray-13 hover:text-primary-9'
                title='Rename'
                type='button'
                onClick={() => setEditing(true)}
              >
                {question.label || 'Untitled field'}
              </button>
            )}
            <span
              className={cn(
                'shrink-0 rounded-full px-2 py-0.5 text-11 font-semibold',
                issue
                  ? 'bg-orange-3 text-orange-11'
                  : 'bg-green-3 text-green-11',
              )}
            >
              {issue ? `${missing.length} to fix` : 'Ready'}
            </span>
          </div>
          <div className='truncate text-12 text-gray-9'>
            {sectionName ? `${typeName} · ${sectionName}` : typeName}
          </div>
        </div>
        <div className='flex shrink-0 items-center'>
          <IconButton
            ariaLabel='Previous field'
            color='gray'
            disabled={at <= 0}
            icon='lucide:chevron-left'
            variant='ghost'
            onClick={() => step(-1)}
          />
          <IconButton
            ariaLabel='Next field'
            color='gray'
            disabled={at < 0 || at >= order.length - 1}
            icon='lucide:chevron-right'
            variant='ghost'
            onClick={() => step(1)}
          />
          <IconButton
            ariaLabel='Close settings'
            color='gray'
            icon='lucide:x'
            variant='ghost'
            onClick={() => setSidebarOpen(false)}
          />
        </div>
      </div>
      {issue && (
        <button
          className='mx-3.5 mb-2.5 flex w-[calc(100%-1.75rem)] items-center gap-2.5 rounded-lg border border-orange-6 bg-orange-2 px-3 py-2 text-left text-13 font-medium text-orange-11'
          type='button'
          onClick={() => setFieldTab(TAB_OF_SETTING[issue.setting] ?? 'setup')}
        >
          <span className='flex-1'>Finish this setting: {issue.setting}.</span>
          <span className='font-semibold underline'>Fix it</span>
        </button>
      )}
    </div>
  )
}
