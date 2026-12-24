import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import {
  formLinkError,
  formLinkQueryOptions,
  type FormLinkSettings,
  type FormLinkUpdate,
  formLinkUrl,
  saveFormLink,
} from '@/api/v6/formLink'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import InputDate from '@/components/base/inputs/InputDate'
import InputNumber from '@/components/base/inputs/InputNumber'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import SettingSwitchRow from '@/components/base/inputs/SettingSwitchRow'
import Modal from '@/components/base/Modal'
import showToast from '@/components/base/toast/showToast'
import {
  buildEmbedCode,
  type EmbedKind,
} from '@/pages/form-builder/helpers/embedCode'

type Props = {
  formId: string
  formName: string
  isPublished: boolean
  /** Workflow forms are filled in by starting a request, so they have no link. */
  isWorkflowForm?: boolean
  opened: boolean
  onClose: () => void
}
type Tab = 'embed' | 'link' | 'options'

/**
 * Share a published form: its link (anyone with it can fill the form without
 * signing in), embed code for a web page, and limits. Entries from the link
 * land in the form's Entries like any other.
 */
const FormShareModal = ({
  formId,
  formName,
  isPublished,
  isWorkflowForm = false,
  opened,
  onClose,
}: Props) => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const query = useQuery({
    ...formLinkQueryOptions(formId),
    enabled: opened && isPublished && !isWorkflowForm && Boolean(formId),
  })
  const link = query.data
  const [tab, setTab] = useState<Tab>('link')
  const [embedKind, setEmbedKind] = useState<EmbedKind>('inline')
  const [embedHeight, setEmbedHeight] = useState<number | string>(720)
  const [buttonText, setButtonText] = useState(t`Open form`)
  const [embedTitle, setEmbedTitle] = useState(true)
  const [askNewKey, setAskNewKey] = useState(false)
  const [thanks, setThanks] = useState('')

  useEffect(() => {
    setThanks(link?.thanksMessage || '')
  }, [link?.thanksMessage])

  const save = useMutation({
    mutationFn: (patch: Partial<FormLinkUpdate>) => {
      const current: FormLinkUpdate = {
        closeOn: link?.closeOn ?? null,
        enabled: link?.enabled ?? false,
        maxEntries: link?.maxEntries ?? null,
        thanksMessage: link?.thanksMessage ?? null,
      }
      return saveFormLink(formId, { ...current, ...patch })
    },
    onError: (error) =>
      showToast({
        message: formLinkError(error, t`The link settings could not be saved.`),
        variant: 'error',
      }),
    onSuccess: (data: FormLinkSettings) =>
      queryClient.setQueryData(formLinkQueryOptions(formId).queryKey, data),
  })

  const url =
    link?.tenantId && link.key
      ? formLinkUrl(link.tenantId, formId, link.key)
      : ''
  const embedUrl =
    link?.tenantId && link.key
      ? formLinkUrl(link.tenantId, formId, link.key, {
          embed: true,
          title: embedTitle,
        })
      : ''
  const height = Math.max(300, Number(embedHeight) || 720)
  const embedCode = embedUrl
    ? buildEmbedCode({
        buttonText: buttonText.trim() || t`Open form`,
        height,
        kind: embedKind,
        title: formName,
        url: embedUrl,
      })
    : ''

  const copy = async (text: string, message: string) => {
    try {
      await navigator.clipboard.writeText(text)
      showToast({ message, variant: 'success' })
    } catch {
      showToast({
        message: t`Copy did not work. Select the text and copy it.`,
        variant: 'error',
      })
    }
  }

  const tabs = [
    { id: 'link', name: t`Link` },
    { id: 'embed', name: t`Embed` },
    { id: 'options', name: t`Options` },
  ]
  const embedKinds = [
    { id: 'inline', name: t`In the page` },
    { id: 'popup', name: t`Pop-up button` },
  ]
  const byVia = link?.entriesByVia || {}
  const fromLink = byVia.Link || 0
  const embedded = byVia.Embedded || 0
  const entryCount = link?.entries ?? 0

  return (
    <Modal opened={opened} width={560} onClose={onClose}>
      <div className='flex max-h-[85vh] flex-col'>
        <header className='flex items-start justify-between gap-3 border-b border-gray-3 px-5 py-4'>
          <div className='min-w-0'>
            <h2 className='text-15 font-semibold text-gray-13'>{t`Share`}</h2>
            <p className='truncate text-12 text-gray-10'>{formName}</p>
          </div>
          <IconButton
            ariaLabel={t`Close`}
            color='gray'
            icon='lucide:x'
            size='sm'
            variant='ghost'
            onClick={onClose}
          />
        </header>

        <div className='flex flex-col gap-4 overflow-y-auto px-5 py-4'>
          {isWorkflowForm ? (
            <Alert
              text={t`This form is used by a workflow, so people fill it in by starting a request. Share the workflow instead.`}
              variant='primary'
            />
          ) : !isPublished ? (
            <Alert
              text={t`Publish the form to turn on its link. A draft has no link.`}
              variant='orange'
            />
          ) : query.isLoading ? (
            <p className='text-13 text-gray-10'>{t`Loading…`}</p>
          ) : query.isError || !link ? (
            <Alert
              variant='red'
              text={formLinkError(
                query.error,
                t`The link settings could not be loaded.`,
              )}
            />
          ) : (
            <>
              <SettingSwitchRow
                checked={link.enabled}
                disabled={save.isPending}
                title={t`Taking entries`}
                help={
                  link.enabled
                    ? link.closedReason ||
                      t`The link and the embedded form accept answers.`
                    : t`The link shows a closed message. Nothing is lost.`
                }
                onChange={(enabled) => save.mutate({ enabled })}
              />

              <InputSegmentedControl
                options={tabs}
                value={tabs.find((x) => x.id === tab) ?? tabs[0]}
                variant='compact'
                onChange={(o) => setTab(o.id as Tab)}
              />

              {tab === 'link' && (
                <div className='flex flex-col gap-3'>
                  <InputText
                    description={t`Anyone with this link can fill in the form without signing in.`}
                    label={t`Form link`}
                    value={url}
                    readOnly
                    onChange={() => undefined}
                  />
                  <div className='flex flex-wrap gap-2'>
                    <Button
                      icon='lucide:copy'
                      label={t`Copy link`}
                      size='md'
                      onClick={() => void copy(url, t`Link copied`)}
                    />
                    <Button
                      color='gray'
                      icon='lucide:external-link'
                      label={t`Open`}
                      size='md'
                      variant='outline'
                      onClick={() => globalThis.open(url, '_blank', 'noopener')}
                    />
                    <Button
                      color='gray'
                      icon='lucide:refresh-cw'
                      label={t`Make a new link`}
                      size='md'
                      variant='ghost'
                      onClick={() => setAskNewKey(true)}
                    />
                  </div>
                  <p className='text-12 text-gray-10'>
                    {t`File upload fields are not shown on the link: uploading needs a signed-in user.`}
                  </p>
                </div>
              )}

              {tab === 'embed' && (
                <div className='flex flex-col gap-3'>
                  <InputSegmentedControl
                    label={t`How it shows on your website`}
                    options={embedKinds}
                    variant='compact'
                    value={
                      embedKinds.find((x) => x.id === embedKind) ??
                      embedKinds[0]
                    }
                    onChange={(o) => setEmbedKind(o.id as EmbedKind)}
                  />
                  <div className='grid grid-cols-2 gap-3'>
                    <InputNumber
                      allowDecimal={false}
                      label={t`Height (px)`}
                      value={embedHeight}
                      onChange={setEmbedHeight}
                    />
                    {embedKind === 'popup' && (
                      <InputText
                        label={t`Button text`}
                        value={buttonText}
                        onChange={setButtonText}
                      />
                    )}
                  </div>
                  <SettingSwitchRow
                    checked={embedTitle}
                    help={t`Turn off when your page already has a heading.`}
                    title={t`Show form title`}
                    onChange={setEmbedTitle}
                  />
                  <InputTextarea
                    classNames={{ input: 'font-mono text-12' }}
                    label={t`Embed code`}
                    rows={5}
                    value={embedCode}
                    readOnly
                    onChange={() => undefined}
                  />
                  <div className='flex flex-wrap gap-2'>
                    <Button
                      icon='lucide:copy'
                      label={t`Copy code`}
                      size='md'
                      onClick={() => void copy(embedCode, t`Embed code copied`)}
                    />
                    <Button
                      color='gray'
                      icon='lucide:external-link'
                      label={t`See it on a page`}
                      size='md'
                      variant='outline'
                      onClick={() =>
                        globalThis.open(embedUrl, '_blank', 'noopener')
                      }
                    />
                  </div>
                  <p className='text-12 text-gray-10'>
                    {t`Paste the code into any web page. Entries from it are marked Embedded.`}
                  </p>
                </div>
              )}

              {tab === 'options' && (
                <div className='flex flex-col gap-3'>
                  <InputDate
                    description={t`After this day the link shows a closed message.`}
                    label={t`Stop taking entries after`}
                    value={link.closeOn}
                    clearable
                    onChange={(closeOn) => save.mutate({ closeOn })}
                  />
                  <InputNumber
                    allowDecimal={false}
                    description={t`Entries through the link and embedded form. Empty means no limit.`}
                    label={t`Most entries`}
                    placeholder={t`No limit`}
                    value={link.maxEntries ?? ''}
                    onChange={(v) =>
                      save.mutate({
                        maxEntries: Number(v) > 0 ? Number(v) : null,
                      })
                    }
                  />
                  <InputTextarea
                    description={t`Shown after someone sends the form.`}
                    label={t`Thank-you message`}
                    maxLength={500}
                    placeholder={t`Thank you. Your answers were sent.`}
                    rows={3}
                    value={thanks}
                    onChange={setThanks}
                  />
                  {thanks !== (link.thanksMessage || '') && (
                    <div className='flex justify-end'>
                      <Button
                        label={t`Save message`}
                        loading={save.isPending}
                        size='md'
                        onClick={() =>
                          save.mutate({ thanksMessage: thanks.trim() || null })
                        }
                      />
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {!isWorkflowForm && (
          <footer className='flex items-center justify-between gap-2 border-t border-gray-3 px-5 py-3'>
            <span className='text-12 text-gray-10'>
              {link
                ? t`From the link: ${fromLink} · Embedded: ${embedded}`
                : ''}
            </span>
            <Button
              color='gray'
              label={t`See entries (${entryCount})`}
              size='md'
              variant='outline'
              onClick={() => {
                onClose()
                navigate({ params: { formId }, to: '/forms/$formId/entries' })
              }}
            />
          </footer>
        )}
      </div>

      <ConfirmDialog
        confirmLabel={t`Make a new link`}
        description={t`The current link and embed code stop working. People who have them will see that the link does not work.`}
        isConfirming={save.isPending}
        opened={askNewKey}
        title={t`Make a new link?`}
        onCancel={() => setAskNewKey(false)}
        onConfirm={() =>
          save.mutate(
            { newKey: true },
            { onSettled: () => setAskNewKey(false) },
          )
        }
      />
    </Modal>
  )
}

export default FormShareModal
