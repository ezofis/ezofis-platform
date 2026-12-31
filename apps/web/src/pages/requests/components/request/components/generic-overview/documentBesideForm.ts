/**
 * Whether a request's form is shown with its document beside it: always for
 * "document and form" workflows, and for a document workflow that still has a
 * form, so the approver sees the document and not only an empty form.
 */
export const showsDocumentBesideForm = (
  initiateUsingType: unknown,
  agentCount: number,
  hasDocument: boolean,
): boolean => {
  const type = String(initiateUsingType || '').toUpperCase()
  if (type === 'DOCUMENT_FORM') return true
  return type === 'DOCUMENT' && agentCount === 0 && hasDocument
}
