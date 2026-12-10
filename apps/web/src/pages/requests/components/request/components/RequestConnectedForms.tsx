import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { useMemo } from 'react'
import Tab from '@/components/base/tabs/Tab'
import Tabs from '@/components/base/tabs/Tabs'
import type { RequestConnectedFormsState } from './useRequestConnectedForms'
import { getMissingMandatoryFieldIds } from '../../workflow-request/utils/fieldRendering'
import WorkflowFormRenderer from '../../workflow-request/WorkflowFormRenderer'

interface Props {
  connected: RequestConnectedFormsState
  /** The request's first form, rendered as before. */
  firstForm: ReactNode
  currentActivityId?: string
  /** The current stage's settings, for its field settings on the other forms. */
  stageSettings?: Record<string, any>
  viewOnly?: boolean
}

/**
 * Multi-form request view: one tab per form the current stage may see. The first form keeps its
 * existing renderer; the other forms open as Edit or View only, as the stage allows.
 */
const RequestConnectedForms = ({
  connected,
  currentActivityId,
  firstForm,
  stageSettings,
  viewOnly,
}: Props) => {
  const { t } = useLingui()
  const { active, forms } = connected
  const activeForm = forms.find((f) => f.formId === active)

  const access = activeForm
    ? connected.fieldAccessFor(activeForm, stageSettings)
    : undefined
  const missing = useMemo(
    () =>
      activeForm && connected.attempted && activeForm.access === 'EDIT'
        ? getMissingMandatoryFieldIds([], activeForm.panels, activeForm.model, {
            formRules: activeForm.rules,
          })
        : undefined,
    [activeForm, connected.attempted],
  )

  if (forms.length === 0)
    return (
      <div className='flex items-center justify-center p-6 text-13 text-gray-10'>
        {t`No forms are shown at this stage.`}
      </div>
    )

  const tabLabel = (formId: string) => {
    const form = forms.find((f) => f.formId === formId)
    const name = form?.name || t`Form`
    if (!form) return name
    return (
      <span className='flex items-center gap-1.5'>
        <span>{name}</span>
        {!form.filled && (
          <span className='rounded-full bg-orange-3 px-1.5 py-px text-11 font-medium text-orange-11'>
            {t`Not filled`}
          </span>
        )}
        {form.access === 'VIEW' && !viewOnly && (
          <span className='rounded-full bg-gray-3 px-1.5 py-px text-11 font-medium text-gray-10'>
            {t`View only`}
          </span>
        )}
      </span>
    )
  }

  return (
    <div className='flex flex-col'>
      {forms.length > 1 && (
        <div className='animate-in fade-in border-b border-gray-3 px-4 duration-200'>
          <Tabs
            color='primary'
            listClassName='flex-nowrap overflow-x-auto'
            tabClassName='h-11'
            value={active}
            onChange={(v) => v && connected.setActiveFormId(v)}
          >
            {forms.map((f) => (
              <Tab key={f.formId} label={tabLabel(f.formId)} value={f.formId} />
            ))}
          </Tabs>
        </div>
      )}
      <div className='animate-in fade-in duration-200' key={active}>
        {connected.isFirst(active) ? (
          firstForm
        ) : activeForm ? (
          <WorkflowFormRenderer
            currentActivityId={currentActivityId}
            disableOwnScroll={true}
            formModel={activeForm.model}
            formRules={activeForm.rules}
            hasAttemptedSubmit={connected.attempted}
            hiddenFieldIds={access?.hidden}
            layout={activeForm.layout}
            missingMandatoryFieldIds={missing}
            panels={activeForm.panels}
            readOnlyFieldIds={access?.readOnly}
            stageEditableFieldIds={access?.editable}
            viewOnly={viewOnly || activeForm.access !== 'EDIT'}
            onFieldChange={(fieldId, value) =>
              connected.setFieldValue(activeForm.formId, fieldId, value)
            }
          />
        ) : null}
      </div>
    </div>
  )
}

export default RequestConnectedForms
