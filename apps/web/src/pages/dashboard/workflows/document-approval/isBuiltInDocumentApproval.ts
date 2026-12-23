/**
 * The Document Approval process and its form are built in (started from a
 * document in Folders), so the workflow and form lists leave them out.
 */
export const isBuiltInDocumentApproval = (item: { name?: string }) =>
  item.name === 'Document Approval'
