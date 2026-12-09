import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { getWorkflowFormsQueryOptions } from '@/api/form/queries'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import SettingSwitchRow from '@/components/base/inputs/SettingSwitchRow'
import useWorkflowStore from '../../../stores/useWorkflowStore'
import { normalizeInitiateUsing } from '../../../utils/validateWorkflowSettings'
import PlainWords from '../../panel-shell/PlainWords'

/**
 * How a request starts and which form it fills in. Both are workflow
 * settings, so this card shows them and opens Workflow settings to change them.
 */
export default function StartSourceCard() {
  const { t } = useLingui()
  const initiateUsing = useWorkflowStore((s) => s.initiateUsing)
  const formId = useWorkflowStore((s) => s.form)
  const openSettings = useWorkflowStore((s) => s.openSettings)
  const setInitiateUsing = useWorkflowStore((s) => s.setInitiateUsing)
  const router = useRouter()
  // A new browser tab, so unsaved changes to the workflow stay open here.
  const openFormBuilder = () => {
    if (!formId) return
    const { href } = router.buildLocation({
      params: { formId: String(formId) },
      to: '/form-builder/$formId',
    })
    window.open(href, '_blank', 'noopener')
  }
  const { data: formsData } = useQuery(getWorkflowFormsQueryOptions())
  const forms: { id: number | string; name?: string }[] = Array.isArray(
    formsData,
  )
    ? formsData
    : []

  const type = normalizeInitiateUsing(initiateUsing)
  const usesForm = type !== 'DOCUMENT'
  const usesDocument = type !== 'FORM'
  const formName = formId
    ? String(forms.find((f) => String(f.id) === String(formId))?.name || '')
    : ''

  const ways = [
    usesForm && {
      description: t`From New request, on the web or the mobile app`,
      icon: 'lucide:file-pen-line',
      title: t`Someone fills in the form`,
    },
    usesDocument && {
      description: t`A document is uploaded to the workflow's folder`,
      icon: 'lucide:file-up',
      title: t`A document is added`,
    },
  ].filter(Boolean) as { description: string; icon: string; title: string }[]

  const summary =
    type === 'FORM'
      ? t`A request starts when someone fills in the form.`
      : type === 'DOCUMENT'
        ? t`A request starts when a document is added.`
        : t`A request starts with a document and the form together.`

  return (
    <div className='flex flex-col gap-3'>
      <div className='grid grid-cols-1 gap-2 sm:grid-cols-2'>
        {ways.map((way) => (
          <div
            className='flex items-start gap-2.5 rounded-lg border border-primary-6 bg-primary-1 p-3'
            key={way.title}
          >
            <span className='flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary-3 text-primary-10'>
              <Icon className='size-4' name={way.icon} />
            </span>
            <span className='flex flex-col gap-0.5'>
              <span className='text-13 font-semibold text-gray-13'>
                {way.title}
              </span>
              <span className='text-12 text-gray-10'>{way.description}</span>
            </span>
          </div>
        ))}
      </div>

      {usesForm && (
        <div className='flex items-center gap-2.5 rounded-lg border border-gray-3 bg-surface p-3'>
          <Icon
            className='size-4 shrink-0 text-gray-10'
            name='lucide:clipboard-list'
          />
          <span className='flex min-w-0 flex-1 flex-col'>
            <span className='text-12 text-gray-10'>{t`Form`}</span>
            <span
              className={
                formName
                  ? 'truncate text-13 font-semibold text-gray-13'
                  : 'text-13 font-medium text-orange-11'
              }
            >
              {formName || t`No form chosen yet`}
            </span>
          </span>
          {formId ? (
            <Button
              icon='lucide:external-link'
              size='xs'
              variant='outline'
              onClick={openFormBuilder}
            >
              {t`Open in form builder`}
            </Button>
          ) : null}
        </div>
      )}

      {usesForm && (
        <SettingSwitchRow
          checked={usesDocument}
          title={t`Ask for the invoice file`}
          help={
            usesDocument
              ? t`People attach the invoice when they fill in the form.`
              : t`Without a file, the agents have nothing to read.`
          }
          onChange={(on) => setInitiateUsing(on ? 'DOCUMENT_FORM' : 'FORM')}
        />
      )}

      <Button
        className='self-start'
        color='primary'
        icon='lucide:settings-2'
        size='sm'
        variant='outline'
        onClick={() => openSettings()}
      >
        {t`Change in workflow settings`}
      </Button>

      <PlainWords>{summary}</PlainWords>
    </div>
  )
}
