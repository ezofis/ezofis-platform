import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import dayjs from 'dayjs'
import { useMemo, useState } from 'react'
import {
  createPdfTemplate,
  deletePdfTemplate,
  getPdfTemplate,
  listPdfTemplates,
  PDF_TEMPLATES_KEY,
  type PdfTemplate,
  type PdfTemplateSummary,
  updatePdfTemplate,
} from '@/api/v6/pdfTemplates'
import Button from '@/components/base/button/Button'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import Icon from '@/components/base/icon/Icon'
import Menu from '@/components/base/menu/Menu'
import MenuItem from '@/components/base/menu/MenuItem'
import Skeleton from '@/components/base/Skeleton'
import showToast from '@/components/base/toast/showToast'
import Tooltip from '@/components/base/Tooltip'
import {
  blankTemplate,
  serializeTemplate,
} from '@/pages/workflows/components/settings/document-designer/designerModel'
import DocumentTemplateDesigner from '@/pages/workflows/components/settings/document-designer/DocumentTemplateDesigner'
import {
  PdfTemplateDetailsDialog,
  type TemplateDetails,
} from '@/pages/workflows/components/settings/document-designer/templateLibrary/PdfTemplateDialogs'
import { templateSlug } from '@/pages/workflows/components/settings/document-designer/templateLibrary/templateLibrary'
import cn from '@/utils/cn'
import SettingsPageHeader, {
  SettingsHeaderAddButton,
} from '../SettingsPageHeader'

const GRID =
  'grid grid-cols-[minmax(180px,1.3fr)_minmax(200px,1.8fr)_70px_minmax(150px,1fr)_minmax(150px,1fr)_minmax(150px,1fr)_minmax(150px,1fr)_48px] items-center gap-4'

/** What the designer is showing: a saved template, or a new one not saved yet. */
type Designing =
  | { details: TemplateDetails; json: string; kind: 'new' }
  | { json: string; kind: 'saved'; template: PdfTemplate }

const formatWhen = (value: string) =>
  value ? dayjs(value).format('DD MMM YYYY, hh:mm A') : '-'

/** Settings › PDF Templates: the tenant's library of Document Generator templates. */
export default function PdfTemplatesSettings({
  onBack,
}: {
  onBack: () => void
}) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)
  const [renaming, setRenaming] = useState<null | PdfTemplateSummary>(null)
  const [deleting, setDeleting] = useState<null | PdfTemplateSummary>(null)
  const [designing, setDesigning] = useState<Designing | null>(null)
  const [openingId, setOpeningId] = useState('')
  const [detailsError, setDetailsError] = useState('')

  const listQuery = useQuery({
    queryFn: listPdfTemplates,
    queryKey: PDF_TEMPLATES_KEY,
  })
  const templates = useMemo(() => listQuery.data || [], [listQuery.data])
  const names = useMemo(
    () => new Set(templates.map((x) => x.name.trim().toLowerCase())),
    [templates],
  )
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return templates
    return templates.filter(
      (x) =>
        x.name.toLowerCase().includes(q) ||
        x.description.toLowerCase().includes(q),
    )
  }, [query, templates])

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: PDF_TEMPLATES_KEY })

  const loadFull = async (item: PdfTemplateSummary) => {
    setOpeningId(item.id)
    try {
      return await getPdfTemplate(item.id)
    } catch (error) {
      showToast({ message: (error as Error).message, variant: 'error' })
      return null
    } finally {
      setOpeningId('')
    }
  }

  const openDesign = async (item: PdfTemplateSummary) => {
    const full = await loadFull(item)
    if (full)
      setDesigning({ json: full.templateJson, kind: 'saved', template: full })
  }

  const saveMutation = useMutation({
    mutationFn: async ({
      json,
      target,
    }: {
      json: string
      target: Designing
    }) =>
      target.kind === 'new'
        ? createPdfTemplate({ ...target.details, templateJson: json })
        : updatePdfTemplate(target.template.id, {
            description: target.template.description,
            name: target.template.name,
            templateJson: json,
          }),
    onError: (error) =>
      showToast({ message: (error as Error).message, variant: 'error' }),
    onSuccess: (saved) => {
      void refresh()
      setDesigning(null)
      const name = saved.name
      showToast({
        message: t`PDF template “${name}” saved.`,
        variant: 'success',
      })
    },
  })

  const detailsMutation = useMutation({
    mutationFn: async ({
      details,
      item,
    }: {
      details: TemplateDetails
      item: PdfTemplateSummary
    }) => {
      const full = await getPdfTemplate(item.id)
      return updatePdfTemplate(item.id, {
        ...details,
        templateJson: full.templateJson,
      })
    },
    onError: (error) => setDetailsError((error as Error).message),
    onSuccess: () => {
      void refresh()
      setRenaming(null)
      showToast({ message: t`Template details saved.`, variant: 'success' })
    },
  })

  const duplicateMutation = useMutation({
    mutationFn: async (item: PdfTemplateSummary) => {
      const full = await getPdfTemplate(item.id)
      const base = item.name
      let name = t`${base} (copy)`
      let n = 2
      while (names.has(name.toLowerCase())) {
        name = t`${base} (copy ${n})`
        n += 1
      }
      return createPdfTemplate({
        description: full.description,
        name,
        templateJson: full.templateJson,
      })
    },
    onError: (error) =>
      showToast({ message: (error as Error).message, variant: 'error' }),
    onSuccess: (copy) => {
      void refresh()
      const name = copy.name
      showToast({ message: t`Created “${name}”.`, variant: 'success' })
    },
  })

  const deleteMutation = useMutation({
    mutationFn: (item: PdfTemplateSummary) => deletePdfTemplate(item.id),
    onError: (error) =>
      showToast({ message: (error as Error).message, variant: 'error' }),
    onSuccess: () => {
      void refresh()
      setDeleting(null)
      showToast({ message: t`Template deleted.`, variant: 'success' })
    },
  })

  const download = async (item: PdfTemplateSummary) => {
    const full = await loadFull(item)
    if (!full) return
    const blob = new Blob([full.templateJson], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${templateSlug(full.name) || 'pdf-template'}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const startNew = (details: TemplateDetails) => {
    if (names.has(details.name.toLowerCase())) {
      setDetailsError(t`A template with this name already exists.`)
      return
    }
    setCreating(false)
    setDesigning({
      details,
      json: serializeTemplate({
        ...blankTemplate(),
        template: templateSlug(details.name),
      }),
      kind: 'new',
    })
  }

  const deletingName = deleting?.name || ''
  const designName =
    designing?.kind === 'new'
      ? designing.details.name
      : designing?.template.name

  return (
    <div className='flex min-h-0 flex-1 flex-col overflow-hidden bg-gray-1'>
      <SettingsPageHeader
        title={t`Document Designer`}
        actions={
          <SettingsHeaderAddButton
            tooltip={t`New PDF Template`}
            onClick={() => {
              setDetailsError('')
              setCreating(true)
            }}
          />
        }
        leading={
          <p className='text-13 text-gray-11'>
            {t`Design documents once and use them in any workflow's Document Generator block.`}
          </p>
        }
        toolbar={
          <div className='flex w-full items-center gap-2 sm:w-auto'>
            <label className='flex h-9 w-full items-center gap-2 rounded-lg border border-gray-5 bg-surface px-3 focus-within:border-primary-8 sm:w-64'>
              <Icon
                className='size-4 shrink-0 text-gray-9'
                name='tabler:search'
              />
              <input
                aria-label={t`Search PDF templates`}
                className='min-w-0 flex-1 bg-transparent text-13 text-gray-13 outline-none placeholder:text-gray-8'
                placeholder={t`Search templates…`}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <Tooltip content={t`Refresh`} position='top'>
              <button
                aria-label={t`Refresh templates`}
                className='flex size-9 shrink-0 items-center justify-center rounded-lg border border-gray-5 bg-surface text-gray-11 transition-colors hover:border-primary-7 hover:text-primary-11 active:scale-95 disabled:opacity-60'
                disabled={listQuery.isFetching}
                type='button'
                onClick={() => void listQuery.refetch()}
              >
                <Icon
                  name='tabler:refresh'
                  className={cn(
                    'size-4',
                    listQuery.isFetching && 'animate-spin',
                  )}
                />
              </button>
            </Tooltip>
          </div>
        }
        onBack={onBack}
      />

      <div className='flex min-h-0 flex-1 flex-col p-4'>
        <div className='ez-scrollbar min-h-0 flex-1 overflow-auto overscroll-contain rounded-xl border border-gray-4 bg-surface'>
          <div className='flex min-h-full min-w-[1180px] flex-col'>
            <div
              className={cn(
                GRID,
                'sticky top-0 z-10 border-b border-gray-4 bg-gray-2 px-5 py-3 text-13 font-medium text-gray-11',
              )}
            >
              <span>{t`Template Name`}</span>
              <span>{t`Description`}</span>
              <span>{t`Pages`}</span>
              <span>{t`Created On`}</span>
              <span>{t`Created By`}</span>
              <span>{t`Modified On`}</span>
              <span>{t`Modified By`}</span>
              <span />
            </div>
            {listQuery.isLoading ? (
              <div aria-busy='true' className='flex flex-col'>
                {[0, 1, 2, 3].map((i) => (
                  <div
                    className={cn(GRID, 'border-b border-gray-3 px-5 py-4')}
                    key={i}
                  >
                    <span className='flex items-center gap-3'>
                      <Skeleton className='size-9 rounded-lg' />
                      <Skeleton className='h-4 w-32' />
                    </span>
                    <Skeleton className='h-4 w-44' />
                    <Skeleton className='h-4 w-6' />
                    <Skeleton className='h-4 w-28' />
                    <Skeleton className='h-4 w-32' />
                    <Skeleton className='h-4 w-28' />
                    <Skeleton className='h-4 w-32' />
                    <span />
                  </div>
                ))}
              </div>
            ) : listQuery.isError ? (
              <div className='flex flex-1 flex-col items-center justify-center gap-3 px-6 py-14 text-center'>
                <span className='flex size-12 items-center justify-center rounded-full bg-red-2 text-red-11'>
                  <Icon className='size-5' name='tabler:alert-triangle' />
                </span>
                <p className='text-14 font-semibold text-gray-13'>{t`We couldn't load the PDF templates.`}</p>
                <p className='max-w-sm text-13 text-gray-10'>
                  {listQuery.error?.message}
                </p>
                <Button
                  icon='tabler:refresh'
                  label={t`Retry`}
                  size='sm'
                  variant='outline'
                  onClick={() => void listQuery.refetch()}
                />
              </div>
            ) : visible.length === 0 ? (
              <div className='flex flex-1 flex-col items-center justify-center gap-2 px-6 py-14 text-center'>
                <span className='flex size-12 items-center justify-center rounded-full bg-primary-2 text-primary-11'>
                  <Icon className='size-5' name='lucide:file-text' />
                </span>
                <p className='text-14 font-semibold text-gray-13'>
                  {templates.length
                    ? t`No templates found`
                    : t`No PDF templates yet`}
                </p>
                <p className='max-w-sm text-13 text-gray-10'>
                  {templates.length
                    ? t`Try a different search.`
                    : t`Create a template here, or save one from a workflow's Document Generator block.`}
                </p>
                {!templates.length && (
                  <Button
                    className='mt-2'
                    icon='lucide:plus'
                    label={t`New PDF Template`}
                    size='sm'
                    onClick={() => {
                      setDetailsError('')
                      setCreating(true)
                    }}
                  />
                )}
              </div>
            ) : (
              visible.map((item) => {
                const busy =
                  openingId === item.id ||
                  (duplicateMutation.isPending &&
                    duplicateMutation.variables?.id === item.id)
                return (
                  <div
                    key={item.id}
                    role='button'
                    tabIndex={0}
                    className={cn(
                      GRID,
                      'animate-in fade-in cursor-pointer border-b border-gray-3 px-5 py-3 text-13 transition-colors duration-150 hover:bg-gray-2',
                    )}
                    onClick={() => void openDesign(item)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') void openDesign(item)
                    }}
                  >
                    <span className='flex min-w-0 items-center gap-3'>
                      <span className='flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary-2 text-primary-11'>
                        <Icon
                          className={cn('size-[18px]', busy && 'animate-spin')}
                          name={busy ? 'tabler:loader-2' : 'lucide:file-text'}
                        />
                      </span>
                      <span
                        className='truncate font-medium text-gray-13'
                        title={item.name}
                      >
                        {item.name}
                      </span>
                    </span>
                    {item.description ? (
                      <Tooltip
                        className='w-full'
                        content={item.description}
                        openDelay={250}
                        position='bottom-start'
                        width={item.description.length > 50 ? 360 : undefined}
                      >
                        <span className='block min-w-0 truncate text-gray-11'>
                          {item.description}
                        </span>
                      </Tooltip>
                    ) : (
                      <span className='text-gray-8'>-</span>
                    )}
                    <span className='text-gray-12 tabular-nums'>
                      {item.pageCount}
                    </span>
                    <span className='truncate text-gray-12'>
                      {formatWhen(item.createdAt)}
                    </span>
                    <span
                      className='truncate text-gray-11'
                      title={item.createdBy}
                    >
                      {item.createdBy || '-'}
                    </span>
                    <span className='truncate text-gray-12'>
                      {formatWhen(item.modifiedAt)}
                    </span>
                    <span
                      className='truncate text-gray-11'
                      title={item.modifiedBy}
                    >
                      {item.modifiedBy || '-'}
                    </span>
                    <span
                      className='flex justify-end'
                      role='presentation'
                      onClick={(event) => event.stopPropagation()}
                      onKeyDown={(event) => event.stopPropagation()}
                    >
                      <Menu
                        position='bottom-end'
                        width={200}
                        withinPortal
                        target={
                          <button
                            aria-label={t`More actions`}
                            className='flex size-8 items-center justify-center rounded-lg text-gray-11 transition-colors hover:bg-gray-3 active:scale-95 disabled:opacity-50 aria-expanded:bg-gray-4'
                            disabled={busy}
                            type='button'
                          >
                            <Icon
                              className='size-[18px]'
                              name='tabler:dots-vertical'
                            />
                          </button>
                        }
                      >
                        <MenuItem
                          icon='lucide:pencil-ruler'
                          label={t`Edit design`}
                          onClick={() => void openDesign(item)}
                        />
                        <MenuItem
                          icon='tabler:edit'
                          label={t`Edit name & description`}
                          onClick={() => {
                            setDetailsError('')
                            setRenaming(item)
                          }}
                        />
                        <MenuItem
                          icon='tabler:copy'
                          label={t`Duplicate`}
                          onClick={() => duplicateMutation.mutate(item)}
                        />
                        <MenuItem
                          icon='tabler:download'
                          label={t`Download JSON`}
                          onClick={() => void download(item)}
                        />
                        <MenuItem
                          icon='tabler:trash'
                          iconClass='text-red-11'
                          label={t`Delete`}
                          onClick={() => setDeleting(item)}
                        />
                      </Menu>
                    </span>
                  </div>
                )
              })
            )}
          </div>
        </div>
      </div>

      <PdfTemplateDetailsDialog
        confirmLabel={t`Continue to design`}
        error={detailsError}
        initial={{ description: '', name: '' }}
        opened={creating}
        subtitle={t`Give the template a name. Next you lay it out on the page, or upload a document to start from.`}
        title={t`New PDF template`}
        onCancel={() => setCreating(false)}
        onSubmit={startNew}
      />
      <PdfTemplateDetailsDialog
        confirmLabel={t`Save`}
        error={detailsError}
        opened={!!renaming}
        saving={detailsMutation.isPending}
        subtitle={t`Workflows that already use a copy of this template keep their copy.`}
        title={t`Edit name & description`}
        initial={{
          description: renaming?.description || '',
          name: renaming?.name || '',
        }}
        onCancel={() => setRenaming(null)}
        onSubmit={(details) => {
          if (renaming) {
            setDetailsError('')
            detailsMutation.mutate({ details, item: renaming })
          }
        }}
      />
      <ConfirmDialog
        confirmLabel={t`Delete`}
        description={t`“${deletingName}” is removed from the list. Workflows that already use a copy of it keep working.`}
        isConfirming={deleteMutation.isPending}
        opened={!!deleting}
        title={t`Delete this PDF template?`}
        variant='danger'
        onCancel={() => setDeleting(null)}
        onConfirm={() => deleting && deleteMutation.mutate(deleting)}
      />

      <DocumentTemplateDesigner
        initialJson={designing?.json || ''}
        opened={!!designing}
        paused={saveMutation.isPending}
        savedMessage={null}
        title={designName}
        library
        onClose={() => setDesigning(null)}
        onSave={(json) => {
          if (designing) saveMutation.mutate({ json, target: designing })
          // Stay open until the template is stored; closes on success.
          return false
        }}
      />
    </div>
  )
}
