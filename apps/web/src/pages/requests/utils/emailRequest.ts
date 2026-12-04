import { isEmailAttachment } from '../components/workflow-request/utils/gmailFormAttachment'
import { offersFormOnInitiate } from './workflow.utils'

type Attachments = readonly object[] | null | undefined

const hasEmailFile = (attachments: Attachments) =>
  Boolean(attachments?.some(isEmailAttachment))

// A Document & Form workflow with "Show form on initiate" takes requests two
// ways: the e-form, or an email (email intake / uploaded .eml). A request that
// carries the email file was raised by email, so the e-form's own required
// fields are not asked of it. The stage's settings still apply.
export const isRaisedByEmail = (workflow: unknown, attachments: Attachments) =>
  offersFormOnInitiate(workflow) && hasEmailFile(attachments)

// The request page's Form Data tab: only for requests raised with the e-form.
// Hidden while the attachments load, so it never flashes on an email request.
export const showsFormDataTab = (
  workflow: unknown,
  attachments: Attachments,
  attachmentsLoading: boolean,
) =>
  offersFormOnInitiate(workflow) &&
  !attachmentsLoading &&
  !hasEmailFile(attachments)
