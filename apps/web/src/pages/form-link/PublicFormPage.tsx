import { Trans, useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { useMemo, useRef, useState } from 'react'
import {
  formLinkError,
  type FormLinkVia,
  getPublicForm,
  isFormSignInError,
  type PublicFormLink,
  sendPublicEntry,
  sendPublicFile,
} from '@/api/v6/formLink'
import Button from '@/components/base/button/Button'
import EmptyState from '@/components/base/EmptyState'
import showToast from '@/components/base/toast/showToast'
import PageLoader from '@/components/common/PageLoader'
import { validateFormModel } from '@/pages/form-builder/helpers/runtimeValidation'
import {
  collectFormPanels,
  normalizeFormPanels,
} from '@/pages/portal/helpers/portalForm'
import { ensureNormalizedRuntimeFormJson } from '@/pages/requests/components/workflow-request/utils/fieldRendering'
import { resolveFormLayout } from '@/pages/requests/components/workflow-request/utils/formLayout'
import WorkflowFormRenderer from '@/pages/requests/components/workflow-request/WorkflowFormRenderer'
import cn from '@/utils/cn'
import FormVisitorSignIn from './FormVisitorSignIn'
import { withoutFileFields, withoutTableFileColumns } from './publicFormFields'

type Props = {
  /** Shown inside someone's web page (embed code): no page frame. */
  embed?: boolean
  formId: string
  linkKey: string
  /** Show the form's name and description (embed code can turn it off). */
  showTitle?: boolean
  tenantId: string
}

const passKey = (tenantId: string, formId: string) =>
  `ezofis-form-pass:${tenantId}:${formId}`

// Storage can be blocked inside another site's page; then a reload asks again.
const readPass = (key: string) => {
  try {
    return sessionStorage.getItem(key)
  } catch {
    return null
  }
}
const keepPass = (key: string, pass: null | string) => {
  try {
    if (pass) sessionStorage.setItem(key, pass)
    else sessionStorage.removeItem(key)
  } catch {
    // Not kept: the pass still works until the page is reloaded.
  }
}

/**
 * The page a form's shared link opens, also used inside other web pages by the
 * embed code. The organization and the link's key come from the address. The
 * owner can ask people to sign in first; that opens this form only and is not
 * an EZOFIS sign-in. Uploaded files go to the folder the owner chose.
 */
const PublicFormPage = ({
  embed = false,
  formId,
  linkKey,
  showTitle = true,
  tenantId,
}: Props) => {
  const { t } = useLingui()
  const via: FormLinkVia = embed ? 'Embedded' : 'Link'
  const [pass, setPass] = useState(() => readPass(passKey(tenantId, formId)))
  const pageId = useRef(crypto.randomUUID())
  const link: PublicFormLink = {
    formId,
    key: linkKey,
    page: pageId.current,
    pass,
    tenantId,
  }
  const query = useQuery({
    queryKey: ['public-form', tenantId, formId, linkKey, pass],
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: () => getPublicForm(link),
  })
  const form = query.data
  const [model, setModel] = useState<Record<string, unknown>>({})
  const [attempted, setAttempted] = useState(false)
  const [sending, setSending] = useState(false)
  const [uploads, setUploads] = useState(0)
  const [sent, setSent] = useState(false)
  const [closedNow, setClosedNow] = useState<null | string>(null)

  const source = useMemo(() => {
    if (!form?.formJson) return null
    const panels = withoutTableFileColumns(
      normalizeFormPanels(collectFormPanels(form.formJson)),
    )
    return {
      formRules: ensureNormalizedRuntimeFormJson(form.formJson).rules,
      layout: resolveFormLayout(form.formJson),
      panels: form.takesFiles ? panels : withoutFileFields(panels),
    }
  }, [form?.formJson, form?.takesFiles])

  const changePass = (next: null | string) => {
    keepPass(passKey(tenantId, formId), next)
    setPass(next)
  }

  /** Shows why a call failed; an old pass goes back to sign-in (the answers stay). */
  const showError = (error: unknown, fallback: string) => {
    if (isFormSignInError(error)) changePass(null)
    showToast({ message: formLinkError(error, fallback), variant: 'error' })
  }

  const upload = async (fieldId: string, file: File) => {
    setUploads((n) => n + 1)
    try {
      const sentFile = await sendPublicFile(link, fieldId, file)
      setModel((prev) => ({
        ...prev,
        [fieldId]: { ...sentFile, fileId: sentFile.itemId, ocrChecked: true },
      }))
    } catch (error) {
      showError(error, t`The file could not be uploaded. Try again.`)
    } finally {
      setUploads((n) => n - 1)
    }
  }

  const send = async () => {
    if (!source) return
    setAttempted(true)
    const result = validateFormModel(source.panels, model, {
      formRules: source.formRules,
    })
    if (!result.isValid) {
      showToast({
        message: String(
          Object.values(result.errors)[0] ||
            t`Please fill in the required fields.`,
        ),
        variant: 'error',
      })
      return
    }
    setSending(true)
    try {
      await sendPublicEntry(link, model, via)
      setSent(true)
    } catch (error) {
      if (isAxiosError(error) && error.response?.status === 410) {
        setClosedNow(
          formLinkError(error, t`This form is not taking entries now.`),
        )
      } else {
        showError(error, t`Your answers could not be sent. Try again.`)
      }
    } finally {
      setSending(false)
    }
  }

  const fillAgain = () => {
    setModel({})
    setAttempted(false)
    setSent(false)
  }

  // The form fills the whole screen (or the whole embed).
  const frame = (children: React.ReactNode) => (
    <div
      className={cn(
        'flex min-h-dvh w-full flex-col gap-5',
        embed ? 'bg-transparent p-3' : 'bg-surface px-4 py-5 sm:px-8 sm:py-6',
      )}
    >
      {children}
    </div>
  )

  /** Sign-in and messages: everything in the middle of the screen. */
  const centered = (children: React.ReactNode) =>
    frame(
      <div className='flex flex-1 flex-col items-center justify-center gap-5 py-6 text-center'>
        {children}
      </div>,
    )

  if (query.isLoading) {
    return <PageLoader />
  }

  if (query.isError || !form) {
    return centered(
      <EmptyState
        icon='lucide:link-2-off'
        title={t`This link does not work`}
        description={formLinkError(
          query.error,
          t`Ask the person who sent it for a new link.`,
        )}
      />,
    )
  }

  const { signedInAs } = form
  const title = showTitle ? (
    <header className='flex flex-col gap-1'>
      <h1 className='text-xl font-semibold text-gray-13'>{form.name}</h1>
      {form.description ? (
        <p className='text-13 text-gray-10'>{form.description}</p>
      ) : null}
    </header>
  ) : null

  if (form.closed || closedNow) {
    return centered(
      <>
        {title}
        <EmptyState
          icon='lucide:lock'
          title={t`This form is not taking entries now`}
          description={
            closedNow ||
            form.closedReason ||
            t`This form is not taking entries now.`
          }
        />
      </>,
    )
  }

  if (form.needsSignIn) {
    return centered(
      <>
        {title}
        <FormVisitorSignIn
          formId={formId}
          linkKey={linkKey}
          tenantId={tenantId}
          onSignedIn={changePass}
        />
      </>,
    )
  }

  if (sent) {
    return centered(
      <>
        <EmptyState
          icon='lucide:circle-check'
          title={t`Sent`}
          description={
            form.thanksMessage || t`Thank you. Your answers were sent.`
          }
        />
        <Button
          label={t`Fill in again`}
          variant='outline'
          onClick={fillAgain}
        />
      </>,
    )
  }

  return frame(
    <>
      {title}
      {signedInAs ? (
        <div className='flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gray-3 bg-surface-muted px-3 py-2 text-12 text-gray-11'>
          <span className='min-w-0 truncate'>
            {t`Signed in as ${signedInAs}`}
          </span>
          <Button
            color='gray'
            label={t`Use another account`}
            size='sm'
            variant='ghost'
            onClick={() => {
              setModel({})
              changePass(null)
            }}
          />
        </div>
      ) : null}
      {source && source.panels.length > 0 ? (
        // Takes back the renderer's own padding, so the form lines up with the title and Send.
        <div className='-m-3 [&_[data-form-fields]]:max-w-none'>
          <WorkflowFormRenderer
            formModel={model}
            formRules={source.formRules}
            hasAttemptedSubmit={attempted}
            layout={source.layout}
            panels={source.panels}
            // File fields only show a picker when a folder is set; the server picks the real one.
            repositoryId={form.takesFiles ? 'form-link' : undefined}
            disableOwnScroll
            onFieldChange={(fieldId, value) =>
              setModel((prev) => ({ ...prev, [fieldId]: value }))
            }
            onRequestUpload={upload}
          />
        </div>
      ) : (
        <p className='text-13 text-gray-10'>
          <Trans>This form has no fields yet.</Trans>
        </p>
      )}
      <div className='flex justify-end'>
        <Button
          disabled={uploads > 0}
          label={t`Send`}
          loading={sending}
          size='lg'
          onClick={() => void send()}
        />
      </div>
    </>,
  )
}

export default PublicFormPage
