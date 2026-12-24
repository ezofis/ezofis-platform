import { Trans, useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { useMemo, useState } from 'react'
import {
  formLinkError,
  type FormLinkVia,
  getPublicForm,
  sendPublicEntry,
} from '@/api/v6/formLink'
import BarLoader from '@/components/base/BarLoader'
import Button from '@/components/base/button/Button'
import EmptyState from '@/components/base/EmptyState'
import showToast from '@/components/base/toast/showToast'
import { validateFormModel } from '@/pages/form-builder/helpers/runtimeValidation'
import {
  collectFormPanels,
  normalizeFormPanels,
  parseFileFields,
} from '@/pages/portal/helpers/portalForm'
import { ensureNormalizedRuntimeFormJson } from '@/pages/requests/components/workflow-request/utils/fieldRendering'
import { resolveFormLayout } from '@/pages/requests/components/workflow-request/utils/formLayout'
import WorkflowFormRenderer from '@/pages/requests/components/workflow-request/WorkflowFormRenderer'
import cn from '@/utils/cn'

type Props = {
  /** Shown inside someone's web page (embed code): no page frame. */
  embed?: boolean
  formId: string
  linkKey: string
  /** Show the form's name and description (embed code can turn it off). */
  showTitle?: boolean
  tenantId: string
}

/**
 * The page a form's shared link opens, also used inside other web pages by the
 * embed code. No sign-in: the organization and the link's key come from the
 * address. File uploads need a signed-in user, so file fields are not shown.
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
  const query = useQuery({
    queryKey: ['public-form', tenantId, formId, linkKey],
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: () => getPublicForm(tenantId, formId, linkKey),
  })
  const form = query.data
  const [model, setModel] = useState<Record<string, unknown>>({})
  const [attempted, setAttempted] = useState(false)
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState(false)
  const [closedNow, setClosedNow] = useState<null | string>(null)

  const source = useMemo(() => {
    if (!form?.formJson) return null
    return {
      fileFieldIds: new Set(parseFileFields(form.formJson).map((f) => f.id)),
      formRules: ensureNormalizedRuntimeFormJson(form.formJson).rules,
      layout: resolveFormLayout(form.formJson),
      panels: normalizeFormPanels(collectFormPanels(form.formJson)),
    }
  }, [form?.formJson])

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
      await sendPublicEntry(tenantId, formId, linkKey, model, via)
      setSent(true)
    } catch (error) {
      if (isAxiosError(error) && error.response?.status === 410) {
        setClosedNow(
          formLinkError(error, t`This form is not taking entries now.`),
        )
      } else {
        showToast({
          message: formLinkError(
            error,
            t`Your answers could not be sent. Try again.`,
          ),
          variant: 'error',
        })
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

  const frame = (children: React.ReactNode) => (
    <div
      className={cn(
        'min-h-dvh w-full bg-surface-muted',
        embed ? 'bg-transparent p-0' : 'px-4 py-8 sm:py-12',
      )}
    >
      <div
        className={cn(
          'mx-auto flex w-full max-w-3xl flex-col gap-5',
          !embed &&
            'rounded-2xl border border-gray-3 bg-surface p-5 shadow-xs sm:p-8',
        )}
      >
        {children}
      </div>
    </div>
  )

  if (query.isLoading) {
    return frame(
      <div className='py-16'>
        <BarLoader />
      </div>,
    )
  }

  if (query.isError || !form) {
    return frame(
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

  const title = showTitle ? (
    <header className='flex flex-col gap-1'>
      <h1 className='text-xl font-semibold text-gray-13'>{form.name}</h1>
      {form.description ? (
        <p className='text-13 text-gray-10'>{form.description}</p>
      ) : null}
    </header>
  ) : null

  if (form.closed || closedNow) {
    return frame(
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

  if (sent) {
    return frame(
      <div className='flex flex-col items-center gap-4 py-10 text-center'>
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
      </div>,
    )
  }

  return frame(
    <>
      {title}
      {source && source.panels.length > 0 ? (
        <WorkflowFormRenderer
          formModel={model}
          formRules={source.formRules}
          hasAttemptedSubmit={attempted}
          hiddenFieldIds={source.fileFieldIds}
          layout={source.layout}
          panels={source.panels}
          disableOwnScroll
          onFieldChange={(fieldId, value) =>
            setModel((prev) => ({ ...prev, [fieldId]: value }))
          }
        />
      ) : (
        <p className='text-13 text-gray-10'>
          <Trans>This form has no fields yet.</Trans>
        </p>
      )}
      <div className='flex justify-end'>
        <Button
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
