import type { PortalWorkflowViewFormat } from '@/pages/settings/helpers/portalConfigStorage'
import { isFieldHidden } from '@/pages/requests/components/workflow-request/utils/fieldRendering'
import { isDocumentFormWorkflow } from '@/pages/requests/utils/workflow.utils'
import { type FormControl, type FormPanel, isFileField } from './portalForm'

export type PortalViewParts = {
  // The document upload section is shown
  showDocument: boolean
  // The form sections are shown (Document view hides them unless the user
  // still has required fields to fill)
  showForm: boolean
}

// Portal setting → what the new submission shows. WORKFLOW keeps the
// workflow's own "Initiate using" rule, exactly as before the setting existed.
// The workflow definition is never changed; this only decides what is drawn.
export const resolvePortalViewParts = (
  viewFormat: PortalWorkflowViewFormat | undefined,
  workflow: unknown,
  isAccountsPayable: boolean,
): PortalViewParts => {
  switch (viewFormat) {
    case 'DOCUMENT':
      return { showDocument: true, showForm: false }
    case 'DOCUMENT_FORM':
      return { showDocument: true, showForm: true }
    case 'FORM':
      // Accounts Payable always starts from the invoice
      return { showDocument: isAccountsPayable, showForm: true }
    default:
      return {
        showDocument: isAccountsPayable || isDocumentFormWorkflow(workflow),
        showForm: true,
      }
  }
}

// Document & Form (picked here, or the workflow's own under "Same as workflow")
// starts like the in-app new request: the upload screen first, with Open the
// form when the workflow allows it. Accounts Payable keeps its invoice box.
export const startsWithUploadScreen = (
  viewFormat: PortalWorkflowViewFormat | undefined,
  workflow: unknown,
  isAccountsPayable: boolean,
): boolean => {
  if (isAccountsPayable) return false
  if (viewFormat === 'DOCUMENT_FORM') return true
  return (
    (!viewFormat || viewFormat === 'WORKFLOW') &&
    isDocumentFormWorkflow(workflow)
  )
}

const hasLogic = (control: FormControl) =>
  Boolean(
    (control.settings as { logic?: unknown[] } | undefined)?.logic?.length,
  )

// The one file field the document upload can stand in for: the form's only
// file field, with no show / hide logic of its own or of its section. In any
// other form each file field stays in the form and takes its own file.
export const getPortalDocumentField = (
  panels: FormPanel[],
): FormControl | null => {
  const fileFields = panels.flatMap((panel) =>
    (panel.fields || []).filter(isFileField).map((field) => ({ field, panel })),
  )
  if (fileFields.length !== 1) return null
  const [{ field, panel }] = fileFields
  if (isFieldHidden(field) || hasLogic(field) || hasLogic(panel)) return null
  return field
}
