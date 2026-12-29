import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { getRepositoriesQueryOptions } from '@/api/folders/queries'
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
import InputSelect from '@/components/base/inputs/InputSelect'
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
  /** The form has a file upload field (also one that is not saved yet). */
  hasFileFields?: boolean
  isPublished: boolean
  opened: boolean
  onClose: () => void
}
type Tab = 'embed' | 'link' | 'options'

/** Popups sit at z 30000; the folder list and the calendar must open above it. */
const ABOVE_MODAL = 30010

export const isShareFileField = (field: { type?: string }) =>
  field.type === 'FILE_UPLOAD' || field.type === 'IMAGE_UPLOAD'

/**
 * Share a published form: its link, embed code for a web page, whether people
 * sign in first, the folder for uploaded files (only when the form has a file
 * field), and limits. Entries from the link land in the form's Entries.
 */
const FormShareModal = ({
  formId,
  formName,
  hasFileFields = false,
  isPublished,
  opened,
  onClose,
}: Props) => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const query = useQuery({
    ...formLinkQueryOptions(formId),
    enabled: opened && isPublished && Boolean(formId),
  })
  const link = query.data
  const takesFiles = hasFileFields || Boolean(link?.hasFileFields)
  const foldersQuery = useQuery({
    ...getRepositoriesQueryOptions(),
    enabled: opened && takesFiles,
  })
  const folders = foldersQuery.data ?? []
  const folder = folders.find((f) => f.id === link?.uploadFolderId) ?? null
  const needsFolder = takesFiles && !link?.uploadFolderId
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
        requireSignIn: link?.requireSignIn ?? false,
        thanksMessage: link?.thanksMessage ?? null,
        uploadFolderId: link?.uploadFolderId ?? null,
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
          {!isPublished ? (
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
                disabled={save.isPending || (needsFolder && !link.enabled)}
                title={t`Taking entries`}
                help={
                  needsFolder && !link.enabled
                    ? t`Choose the folder for uploaded files first.`
                    : link.enabled
                      ? link.closedReason ||
                        t`The link and the embedded form accept answers.`
                      : t`The link shows a closed message. Nothing is lost.`
                }
                onChange={(enabled) => save.mutate({ enabled })}
              />

              <SettingSwitchRow
                checked={link.requireSignIn}
                disabled={save.isPending}
                title={t`Ask people to sign in`}
                help={
                  link.requireSignIn
                    ? t`People sign in before the form opens. You see their email with each entry.`
                    : t`Anyone with the link can fill in the form.`
                }
                onChange={(requireSignIn) => save.mutate({ requireSignIn })}
              />

              {takesFiles && (
                <InputSelect
                  description={t`This form has a file upload field. Files people send are saved here.`}
                  disabled={save.isPending}
                  dropdownZIndex={ABOVE_MODAL}
                  label={t`Folder for uploaded files`}
                  options={folders}
                  placeholder={t`Choose a folder`}
                  value={folder}
                  required
                  onChange={(next) => {
                    if (next) save.mutate({ uploadFolderId: String(next.id) })
                  }}
                />
              )}
              {needsFolder && link.enabled && (
                <Alert
                  text={t`File upload fields are left out of the shared form until you choose a folder.`}
                  variant='orange'
                />
              )}

              <InputSegmentedControl
                options={tabs}
                value={tabs.find((x) => x.id === tab) ?? tabs[0]}
                variant='compact'
                onChange={(o) => setTab(o.id as Tab)}
              />

              {tab === 'link' && (
                <div className='flex flex-col gap-3'>
                  <InputText
                    label={t`Form link`}
                    value={url}
                    readOnly
                    description={
                      link.requireSignIn
                        ? t`People with this link sign in, then fill in the form.`
                        : t`Anyone with this link can fill in the form without signing in.`
                    }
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
                    popoverProps={{ zIndex: ABOVE_MODAL }}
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

        {isPublished && (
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
