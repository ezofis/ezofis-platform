import type { PortalWorkflowViewFormat } from '@/pages/settings/helpers/portalConfigStorage'
import { isDocumentFormWorkflow } from '@/pages/requests/utils/workflow.utils'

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
