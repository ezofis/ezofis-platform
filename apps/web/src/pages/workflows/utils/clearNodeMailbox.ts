/**
 * A Gmail / Outlook step's data once its mailbox is removed. `connectionDefaulted` stops the step from picking the
 * account's connected mailbox again, and `mailInitiate.connectorId` is emptied because Save falls back to it.
 */
export const clearNodeMailbox = (data: Record<string, unknown>) => ({
  ...data,
  account: '',
  connection: '',
  connectionDefaulted: true,
  connectionLabel: '',
  connectorId: '',
  externalAccountEmail: '',
  intakeLinked: '',
  mailInitiate: {
    ...(data.mailInitiate as Record<string, unknown> | undefined),
    connectorId: '',
  },
})
