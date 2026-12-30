import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useEffect, useState } from 'react'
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
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import SettingSwitchRow from '@/components/base/inputs/SettingSwitchRow'
import showToast from '@/components/base/toast/showToast'
import PageLoader from '@/components/common/PageLoader'
import {
  buildEmbedCode,
  type EmbedKind,
} from '@/pages/form-builder/helpers/embedCode'
import cn from '@/utils/cn'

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
type Section = 'limits' | 'website'

/** The panel can sit in a drawer (z 30000); its folder list and calendar open above it. */
const ABOVE_DRAWER = 30010

export const isShareFileField = (field: { type?: string }) =>
  field.type === 'FILE_UPLOAD' || field.type === 'IMAGE_UPLOAD'

/**
 * Share a published form, as a side panel: open or closed, whether people sign
 * in first, the folder for uploaded files (only when the form has a file field),
 * then the link, the code for a website, and limits. Entries from the link land
 * in the form's Entries.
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
  const [openSection, setOpenSection] = useState<null | Section>(null)
  const toggle = (section: Section) =>
    setOpenSection((current) => (current === section ? null : section))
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
  const byVia = link?.entriesByVia || {}
  const fromLink = byVia.Link || 0
  const embedded = byVia.Embedded || 0
  const entryCount = link?.entries ?? 0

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

      <div className='custom-scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3'>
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
            <SettingSwitchRow
              checked={link.enabled}
              className='shrink-0'
              disabled={save.isPending || (needsFolder && !link.enabled)}
              title={t`Let people fill in this form`}
              help={
                needsFolder && !link.enabled
                  ? t`Choose a folder for uploaded files first.`
                  : link.enabled
                    ? link.closedReason ||
                      t`On. People with the link can open and send the form.`
                    : t`Off. Turn this on to get a link you can send to people.`
              }
              onChange={(enabled) => save.mutate({ enabled })}
            />

            {link.enabled && (
              <PanelCard icon='lucide:link' title={t`Send this link to people`}>
                <InputText
                  description={t`Paste it in an email or chat. They open it and fill in the form.`}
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
                    label={t`Open form`}
                    size='md'
                    variant='outline'
                    onClick={() => globalThis.open(url, '_blank', 'noopener')}
                  />
                </div>
              </PanelCard>
            )}

            {takesFiles && (
              <PanelCard
                icon='lucide:folder'
                title={t`Where should uploaded files go?`}
              >
                <InputSelect
                  description={t`Files people add to the form are saved in this folder.`}
                  disabled={save.isPending}
                  dropdownZIndex={ABOVE_DRAWER}
                  options={folders}
                  placeholder={t`Choose a folder`}
                  value={folder}
                  onChange={(next) => {
                    if (next) save.mutate({ uploadFolderId: String(next.id) })
                  }}
                />
                {needsFolder && link.enabled && (
                  <Alert
                    text={t`People can't add files until you choose a folder.`}
                    variant='orange'
                  />
                )}
              </PanelCard>
            )}

            <SettingSwitchRow
              checked={link.requireSignIn}
              className='shrink-0'
              disabled={save.isPending}
              title={t`Ask people to sign in first`}
              help={
                link.requireSignIn
                  ? t`On. They use Google, Microsoft or a code sent to their email. You see who sent each entry.`
                  : t`Off. Anyone with the link can send the form. You don't see who they are.`
              }
              onChange={(requireSignIn) => save.mutate({ requireSignIn })}
            />

            {link.enabled && (
              <>
                <PanelCard
                  icon='lucide:code'
                  isOpen={openSection === 'website'}
                  note={t`Copy a code that shows the form on a web page.`}
                  title={t`Put it on your website`}
                  onToggle={() => toggle('website')}
                >
                  <InputSegmentedControl
                    label={t`How should it show?`}
                    options={embedKinds}
                    variant='compact'
                    value={
                      embedKinds.find((x) => x.id === embedKind) ??
                      embedKinds[0]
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
                  <SettingSwitchRow
                    checked={embedTitle}
                    help={t`Turn off when your page already has a heading.`}
                    title={t`Show form title`}
                    onChange={setEmbedTitle}
                  />
                  <InputTextarea
                    classNames={{ input: 'font-mono text-12' }}
                    description={t`Paste this into your web page.`}
                    label={t`Website code`}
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
                      onClick={() =>
                        void copy(embedCode, t`Website code copied`)
                      }
                    />
                    <Button
                      color='gray'
                      icon='lucide:external-link'
                      label={t`See how it looks`}
                      size='md'
                      variant='outline'
                      onClick={() =>
                        globalThis.open(embedUrl, '_blank', 'noopener')
                      }
                    />
                  </div>
                </PanelCard>
              </>
            )}

            <PanelCard
              icon='lucide:sliders-horizontal'
              isOpen={openSection === 'limits'}
              note={t`Last day, number of entries, thank-you message, new link.`}
              title={t`More options`}
              onToggle={() => toggle('limits')}
            >
              <InputDate
                description={t`After this day people see that the form is closed.`}
                label={t`Last day to send the form`}
                popoverProps={{ zIndex: ABOVE_DRAWER }}
                value={link.closeOn}
                clearable
                onChange={(closeOn) => save.mutate({ closeOn })}
              />
              <InputNumber
                allowDecimal={false}
                description={t`The form closes when this many entries have come in. Leave empty for no limit.`}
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
                description={t`People see this after they send the form.`}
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
              {link.enabled && askNewKey ? (
                <div className='flex flex-col gap-2.5 rounded-lg border border-gray-3 bg-surface-muted p-3'>
                  <p className='text-12 text-gray-11'>
                    {t`The link and website code you already gave out will stop working. Continue?`}
                  </p>
                  <div className='flex flex-wrap gap-2'>
                    <Button
                      label={t`Replace link`}
                      loading={save.isPending}
                      size='sm'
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
                      size='sm'
                      variant='outline'
                      onClick={() => setAskNewKey(false)}
                    />
                  </div>
                </div>
              ) : (
                <Button
                  className='self-start'
                  color='gray'
                  icon='lucide:refresh-cw'
                  label={t`Replace with a new link`}
                  size='sm'
                  variant='ghost'
                  onClick={() => setAskNewKey(true)}
                />
              )}
            </PanelCard>
          </>
        )}
      </div>

      {isPublished && link && (
        <footer className='flex shrink-0 items-center justify-between gap-2 border-t border-gray-3 px-4 py-3'>
          <div className='min-w-0'>
            <p className='text-13 font-semibold text-gray-12'>
              {t`Entries received: ${entryCount}`}
            </p>
            <p className='text-12 text-gray-10'>
              {t`Link: ${fromLink} · Website: ${embedded}`}
            </p>
          </div>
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

type PanelCardProps = {
  children: ReactNode
  icon: string
  /** With onToggle: whether the card's content shows. */
  isOpen?: boolean
  /** One short line under the title. */
  note?: string
  title: string
  onToggle?: () => void
}

/** A titled card of the panel; with onToggle it opens and closes on a click. */
function PanelCard({
  children,
  icon,
  isOpen = true,
  note,
  title,
  onToggle,
}: PanelCardProps) {
  const heading = (
    <>
      <Icon className='size-4 shrink-0 text-primary-9' name={icon} />
      <span className='min-w-0 flex-1'>
        <span className='block text-13 font-semibold text-gray-12'>
          {title}
        </span>
        {note && <span className='block text-12 text-gray-10'>{note}</span>}
      </span>
    </>
  )
  return (
    <section className='flex shrink-0 flex-col rounded-[10px] border border-gray-3 bg-surface'>
      {onToggle ? (
        <button
          aria-expanded={isOpen}
          className='flex w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-3.5 py-3 text-left hover:bg-surface-hover'
          type='button'
          onClick={onToggle}
        >
          {heading}
          <Icon
            name='lucide:chevron-down'
            className={cn(
              'size-4 shrink-0 text-gray-9 transition-transform',
              isOpen && 'rotate-180',
            )}
          />
        </button>
      ) : (
        <h3 className='flex items-center gap-2.5 px-3.5 pt-3'>{heading}</h3>
      )}
      {isOpen && (
        <div className='flex flex-col gap-3 px-3.5 pt-2.5 pb-3.5'>
          {children}
        </div>
      )}
    </section>
  )
}
