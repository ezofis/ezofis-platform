import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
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
import Icon from '@/components/base/icon/Icon'
import InputDate from '@/components/base/inputs/InputDate'
import InputNumber from '@/components/base/inputs/InputNumber'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import Tab from '@/components/base/tabs/Tab'
import Tabs from '@/components/base/tabs/Tabs'
import showToast from '@/components/base/toast/showToast'
import PageLoader from '@/components/common/PageLoader'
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
  onClose: () => void
  /** Left out where the entries are already on the page. */
  onSeeEntries?: () => void
}
type ShareTab = 'embed' | 'link' | 'options'

/** The panel can sit in a drawer (z 30000); its folder list and calendar open above it. */
const ABOVE_DRAWER = 30010

export const isShareFileField = (field: { type?: string }) =>
  field.type === 'FILE_UPLOAD' || field.type === 'IMAGE_UPLOAD'

/**
 * Share a published form, as a side panel with tabs. Link: the folder for uploaded
 * files (only when the form has a file field), sign-in, then the link, greyed out
 * until it can be used. Embed: the code for a website. Options: limits and messages.
 * Entries from the link land in the form's Entries.
 */
const FormSharePanel = ({
  formId,
  formName,
  hasFileFields = false,
  isPublished,
  onClose,
  onSeeEntries,
}: Props) => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const query = useQuery({
    ...formLinkQueryOptions(formId),
    enabled: isPublished && Boolean(formId),
  })
  const link = query.data
  const takesFiles = hasFileFields || Boolean(link?.hasFileFields)
  const foldersQuery = useQuery({
    ...getRepositoriesQueryOptions(),
    enabled: takesFiles,
  })
  const folders = foldersQuery.data ?? []
  const folder = folders.find((f) => f.id === link?.uploadFolderId) ?? null
  const needsFolder = takesFiles && !link?.uploadFolderId
  // The link can be copied only when it works, files included.
  const isReady = Boolean(link?.enabled) && !needsFolder
  const [tab, setTab] = useState<ShareTab>('link')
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

  const embedKinds = [
    { id: 'inline', name: t`In the page` },
    { id: 'popup', name: t`Pop-up button` },
  ]
  const entryCount = link?.entries ?? 0
  const tabs: Array<{ id: ShareTab; label: string }> = [
    { id: 'link', label: t`Link` },
    { id: 'embed', label: t`Embed` },
    { id: 'options', label: t`More options` },
  ]

  return (
    <div className='flex h-full w-full flex-col bg-surface font-inter'>
      <header className='flex shrink-0 items-center justify-between border-b border-gray-2 bg-surface px-4 py-3'>
        <div className='flex min-w-0 flex-1 items-center gap-2.5'>
          <div className='flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary-1 text-primary-9'>
            <Icon className='size-4' name='lucide:share-2' />
          </div>
          <div className='flex min-w-0 flex-col'>
            <h2 className='truncate text-15/5 font-semibold text-gray-13'>
              {t`Share form`}
            </h2>
            <span className='truncate text-12 text-gray-9'>{formName}</span>
          </div>
        </div>
        <IconButton
          ariaLabel={t`Close`}
          color='gray'
          icon='lucide:x'
          variant='ghost'
          onClick={onClose}
        />
      </header>

      {isPublished && link && (
        <div className='shrink-0 border-b border-gray-3 bg-surface'>
          <Tabs
            color='primary'
            listClassName='flex-nowrap gap-1 px-3'
            tabClassName='h-10 !px-2.5 whitespace-nowrap data-[active]:!text-primary-9 data-[active]:font-semibold'
            value={tab}
            onChange={(v) => v && setTab(v as ShareTab)}
          >
            {tabs.map((x) => (
              <Tab key={x.id} label={x.label} value={x.id} />
            ))}
          </Tabs>
        </div>
      )}

      <div className='custom-scrollbar flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4'>
        {!isPublished ? (
          <Alert
            text={t`This form is a draft. Set its status to Published in the form settings and save it. Then you can share it here.`}
            variant='orange'
          />
        ) : query.isLoading ? (
          <PageLoader />
        ) : query.isError || !link ? (
          <>
            <Alert
              variant='red'
              text={formLinkError(
                query.error,
                t`The link settings could not be loaded.`,
              )}
            />
            <Button
              className='self-start'
              color='gray'
              icon='lucide:refresh-cw'
              label={t`Try again`}
              loading={query.isFetching}
              size='md'
              variant='outline'
              onClick={() => void query.refetch()}
            />
          </>
        ) : (
          <>
            {takesFiles && tab !== 'options' && (
              <div className='flex flex-col gap-3'>
                <InputSelect
                  disabled={save.isPending}
                  dropdownZIndex={ABOVE_DRAWER}
                  label={t`Folder for uploaded files`}
                  options={folders}
                  placeholder={t`Choose a folder`}
                  value={folder}
                  required
                  onChange={(next) => {
                    if (!next) return
                    // The folder was all the link was waiting for: turn it on.
                    save.mutate({
                      uploadFolderId: String(next.id),
                      ...(needsFolder ? { enabled: true } : {}),
                    })
                  }}
                />
                {needsFolder && (
                  <Alert
                    variant='orange'
                    text={
                      tab === 'embed'
                        ? t`Choose a folder first. This form has a file upload, so the embed code works only after that.`
                        : t`Choose a folder first. This form has a file upload, so the link works only after that.`
                    }
                  />
                )}
              </div>
            )}

            {tab === 'link' && (
              <>
                <SwitchLine
                  checked={link.requireSignIn}
                  disabled={save.isPending}
                  help={t`You will see who sent each entry.`}
                  title={t`Ask people to sign in first`}
                  onChange={(requireSignIn) => save.mutate({ requireSignIn })}
                />
                <div className='flex flex-col gap-3 border-t border-gray-3 pt-5'>
                  {needsFolder ? (
                    <span className='text-13 font-semibold text-gray-12'>
                      {t`Form link`}
                    </span>
                  ) : (
                    <SwitchLine
                      checked={link.enabled}
                      disabled={save.isPending}
                      title={t`Form link`}
                      help={
                        link.enabled
                          ? link.closedReason ||
                            t`Send this link to the people who should fill in the form.`
                          : t`Turn this on to use the link.`
                      }
                      onChange={(enabled) => save.mutate({ enabled })}
                    />
                  )}
                  <InputText
                    disabled={!isReady}
                    value={url}
                    readOnly
                    onChange={() => undefined}
                  />
                  <div className='flex flex-wrap gap-2'>
                    <Button
                      disabled={!isReady}
                      icon='lucide:copy'
                      label={t`Copy link`}
                      size='md'
                      onClick={() => void copy(url, t`Link copied`)}
                    />
                    <Button
                      color='gray'
                      disabled={!isReady}
                      icon='lucide:external-link'
                      label={t`Open form`}
                      size='md'
                      variant='outline'
                      onClick={() => globalThis.open(url, '_blank', 'noopener')}
                    />
                  </div>
                </div>
              </>
            )}

            {tab === 'embed' && (
              <>
                {!isReady && !needsFolder && (
                  <Alert
                    text={t`Turn on the form link on the Link tab first.`}
                    variant='orange'
                  />
                )}
                <InputSegmentedControl
                  label={t`How should it show?`}
                  options={embedKinds}
                  variant='compact'
                  value={
                    embedKinds.find((x) => x.id === embedKind) ?? embedKinds[0]
                  }
                  onChange={(o) => setEmbedKind(o.id as EmbedKind)}
                />
                {embedKind === 'popup' && (
                  <InputText
                    label={t`Button text`}
                    value={buttonText}
                    onChange={setButtonText}
                  />
                )}
                <InputNumber
                  allowDecimal={false}
                  label={t`Height (px)`}
                  value={embedHeight}
                  onChange={setEmbedHeight}
                />
                <SwitchLine
                  checked={embedTitle}
                  title={t`Show form title`}
                  onChange={setEmbedTitle}
                />
                <div className='flex flex-col gap-3 border-t border-gray-3 pt-5'>
                  <InputTextarea
                    classNames={{ input: 'font-mono text-12' }}
                    description={t`Paste this into your web page.`}
                    disabled={!isReady}
                    label={t`Embed code`}
                    rows={5}
                    value={embedCode}
                    readOnly
                    onChange={() => undefined}
                  />
                  <div className='flex flex-wrap gap-2'>
                    <Button
                      disabled={!isReady}
                      icon='lucide:copy'
                      label={t`Copy code`}
                      size='md'
                      onClick={() => void copy(embedCode, t`Embed code copied`)}
                    />
                    <Button
                      color='gray'
                      disabled={!isReady}
                      icon='lucide:external-link'
                      label={t`See how it looks`}
                      size='md'
                      variant='outline'
                      onClick={() =>
                        globalThis.open(embedUrl, '_blank', 'noopener')
                      }
                    />
                  </div>
                </div>
              </>
            )}

            {tab === 'options' && (
              <>
                <InputDate
                  label={t`Last day to send the form`}
                  popoverProps={{ zIndex: ABOVE_DRAWER }}
                  value={link.closeOn}
                  clearable
                  onChange={(closeOn) => save.mutate({ closeOn })}
                />
                <InputNumber
                  allowDecimal={false}
                  label={t`Highest number of entries`}
                  placeholder={t`No limit`}
                  value={link.maxEntries ?? ''}
                  onChange={(v) =>
                    save.mutate({
                      maxEntries: Number(v) > 0 ? Number(v) : null,
                    })
                  }
                />
                <InputTextarea
                  label={t`Thank-you message`}
                  maxLength={500}
                  placeholder={t`Thank you. Your answers were sent.`}
                  rows={3}
                  value={thanks}
                  onChange={setThanks}
                />
                {thanks !== (link.thanksMessage || '') && (
                  <Button
                    className='self-end'
                    label={t`Save message`}
                    loading={save.isPending}
                    size='md'
                    onClick={() =>
                      save.mutate({ thanksMessage: thanks.trim() || null })
                    }
                  />
                )}
                <div className='flex flex-col items-start gap-3 border-t border-gray-3 pt-5'>
                  {askNewKey ? (
                    <>
                      <p className='text-13 text-gray-11'>
                        {t`The link and embed code you already gave out will stop working. Continue?`}
                      </p>
                      <div className='flex flex-wrap gap-2'>
                        <Button
                          label={t`Replace link`}
                          loading={save.isPending}
                          size='md'
                          onClick={() =>
                            save.mutate(
                              { newKey: true },
                              { onSettled: () => setAskNewKey(false) },
                            )
                          }
                        />
                        <Button
                          color='gray'
                          label={t`Cancel`}
                          size='md'
                          variant='outline'
                          onClick={() => setAskNewKey(false)}
                        />
                      </div>
                    </>
                  ) : (
                    <Button
                      color='gray'
                      icon='lucide:refresh-cw'
                      label={t`Replace with a new link`}
                      size='md'
                      variant='outline'
                      onClick={() => setAskNewKey(true)}
                    />
                  )}
                </div>
              </>
            )}
          </>
        )}
      </div>

      {isPublished && link && (
        <footer className='flex shrink-0 items-center justify-between gap-2 border-t border-gray-3 px-4 py-3'>
          <span className='text-13 text-gray-11'>
            {t`Entries received: ${entryCount}`}
          </span>
          {onSeeEntries && (
            <Button
              color='gray'
              label={t`See entries`}
              size='md'
              variant='outline'
              onClick={onSeeEntries}
            />
          )}
        </footer>
      )}
    </div>
  )
}

export default FormSharePanel

type SwitchLineProps = {
  checked: boolean
  disabled?: boolean
  help?: string
  title: string
  onChange: (checked: boolean) => void
}

/** A switch with its title (and one short line) on the left, without a box around it. */
function SwitchLine({
  checked,
  disabled,
  help,
  title,
  onChange,
}: SwitchLineProps) {
  return (
    <label className='flex cursor-pointer items-start justify-between gap-3 has-[:disabled]:cursor-not-allowed'>
      <span className='min-w-0'>
        <span className='block text-13 font-semibold text-gray-12'>
          {title}
        </span>
        {help && (
          <span className='mt-0.5 block text-12 text-gray-10'>{help}</span>
        )}
      </span>
      <InputSwitch checked={checked} disabled={disabled} onChange={onChange} />
    </label>
  )
}
