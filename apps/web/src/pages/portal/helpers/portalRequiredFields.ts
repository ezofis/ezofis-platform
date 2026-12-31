/* eslint-disable @typescript-eslint/no-explicit-any -- form schema fields are untyped, as on the request page */
import { evaluateFormRules } from '@/pages/form-builder/helpers/ruleEngine'
import { getEffectiveFieldLabel } from '@/pages/form-builder/helpers/runtimeFieldAdapter'
import { getTableFieldErrors } from '@/pages/form-builder/helpers/runtimeValidation'
import {
  getMissingMandatoryFieldsList,
  isFieldFilled,
  isFieldRequired,
} from '@/pages/requests/components/workflow-request/utils/fieldRendering'
import {
  getStageEditableFieldIds,
  getStageHiddenFieldIds,
  getStageReadOnlyFieldIds,
} from '@/pages/requests/utils/stageFormAccess'
import { isAccountsPayableWorkflow } from '@/pages/requests/utils/workflow.utils'

type Args = {
  blockSettings: Record<string, unknown>
  formModel: Record<string, any>
  panels: any[]
  userId: string
  workflow: unknown
}

/**
 * What stops a portal user acting on a request: the same required-field and
 * table checks as the request page. Invoice (AP) workflows are not checked
 * there either, as their form is filled by the agent.
 */
export const getPortalFormProblem = ({
  blockSettings,
  formModel,
  panels,
  userId,
  workflow,
}: Args): null | { field: string } | { table: string } => {
  if (!panels.length || isAccountsPayableWorkflow(workflow)) return null

  const allFieldIds = panels.flatMap((panel) =>
    (panel.fields || []).map((field: any) => String(field.id)),
  )
  const hidden = getStageHiddenFieldIds(blockSettings, allFieldIds, userId)
  const readOnly = getStageReadOnlyFieldIds(blockSettings, allFieldIds, userId)
  const editableHere = (id: string) => !hidden?.has(id) && !readOnly?.has(id)

  const missing: { id: string; label: string }[] =
    getMissingMandatoryFieldsList([], panels, formModel)

  // Required fields the form locks but this step opens for editing.
  const stageEditable = getStageEditableFieldIds(blockSettings, userId)
  if (stageEditable) {
    const states = evaluateFormRules(panels, formModel)
    panels.forEach((panel) => {
      if (panel?.id && states[panel.id]?.visible === false) return
      ;(panel.fields || []).forEach((field: any) => {
        const id = String(field.id)
        const state = states[field.id]
        if (!stageEditable.has(id) || state?.visible === false) return
        const required = state ? state.required : isFieldRequired(field)
        if (required && !isFieldFilled(field, formModel[field.id])) {
          missing.push({
            id,
            label: getEffectiveFieldLabel(field, 'Required Field'),
          })
        }
      })
    })
  }

  const first = missing.find((field) => editableHere(field.id))
  if (first) return { field: first.label }

  const tableError = getTableFieldErrors(
    panels.map((panel) => ({
      ...panel,
      fields: (panel.fields || []).filter((field: any) =>
        editableHere(String(field.id)),
      ),
    })),
    formModel,
  )[0]
  return tableError ? { table: tableError } : null
}
