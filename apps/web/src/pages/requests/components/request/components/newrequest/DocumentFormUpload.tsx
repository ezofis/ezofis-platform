import { useLingui } from '@lingui/react/macro'
import { useMemo, useRef, useState } from 'react'
import type { PortalShareLink } from '@/pages/portal/helpers/portalLinks'
import Icon from '@/components/base/icon/Icon'
import showToast from '@/components/base/toast/showToast'
import Tooltip from '@/components/base/Tooltip'
import {
  AnimateEntrancePop,
  AnimateFadeIn,
  AnimateSlideUp,
  AnimateStagger,
} from '@/components/common/animations'
import { extractWorkflowGraph } from '@/pages/requests/utils/workflow.utils'
import PortalLinkShare from './PortalLinkShare'
import { DOCUMENT_ACCEPT, isSupportedDocument, MAX_SIZE } from './utils'

interface AgentProcessCard {
  color: string
  detail: string
  icon: string
  id: string
  title: string
}

interface FlowBlock {
  data?: Record<string, unknown>
  icon?: unknown
  id?: string
  toolType?: unknown
  type?: unknown
  settings?: Record<string, unknown>
}

interface FlowRule {
  fromBlockId?: unknown
  toBlockId?: unknown
}

interface Props {
  /** The start step does not require an attachment. */
  documentOptional?: boolean
  isUploading: boolean
  workflow: WorkflowLike
  // The configured name of the workflow's form, shown on the e-form card
  formName?: string
  // Leaves out the agent steps, for people outside the organisation (portal)
  hideSteps?: boolean
  // Largest file accepted, in bytes
  maxSize?: number
  // Portals connected to this workflow, to copy or email from the e-form card
  portalLinks?: PortalShareLink[]
  onFilesSelected: (files: FileList | null) => void
  // Set when the workflow also lets users fill the form instead (Show form on
  // initiate): the e-form card appears next to the drop zone
  onUseForm?: () => void
}

interface WorkflowLike {
  blocks?: FlowBlock[]
  description?: string
  flowJson?: unknown
  rules?: FlowRule[]
  workflowJson?: {
    blocks?: FlowBlock[]
    rules?: FlowRule[]
    settings?: { general?: { description?: string } }
  }
  settings?: { general?: { description?: string } }
}

const CARD_COLORS = [
  'text-[var(--orange-9)] bg-[var(--orange-2)]',
  'text-[var(--indigo-9)] bg-[var(--indigo-2)]',
  'text-[var(--green-11)] bg-[var(--green-2)]',
  'text-[var(--primary-9)] bg-[var(--primary-2)]',
]

const textOf = (value: unknown) =>
  typeof value === 'string' ? value.trim() : ''

const agentKeyOf = (block: FlowBlock): string | null => {
  const type = String(block?.type || '')
    .toUpperCase()
    .replace(/[\s-]+/g, '_')
  const tool = String(
    block?.settings?.toolType || block?.toolType || block?.data?.toolType || '',
  )
    .toUpperCase()
    .replace(/[\s-]+/g, '_')

  if (
    type === 'OCR' ||
    type === 'OCR_AGENT' ||
    tool === 'OCR' ||
    tool === 'OCR_AGENT'
  )
    return 'OCR'
  if (type.includes('AGENT')) return type
  if (tool.includes('AGENT')) return tool
  return null
}

const orderBlocks = (blocks: FlowBlock[], rules: FlowRule[]) => {
  if (!blocks.length || !rules.length) return blocks
  const byId = new Map(blocks.map((block) => [String(block?.id), block]))
  const start =
    blocks.find(
      (block) => String(block?.type || '').toUpperCase() === 'START',
    ) || blocks[0]
  const outgoing = new Map<string, string[]>()
  rules.forEach((rule) => {
    const from = String(rule?.fromBlockId || '')
    const to = String(rule?.toBlockId || '')
    if (!from || !to) return
    const next = outgoing.get(from) || []
    next.push(to)
    outgoing.set(from, next)
  })

  const ordered: FlowBlock[] = []
  const seen = new Set<string>()
  const queue = start?.id ? [String(start.id)] : []
  while (queue.length) {
    const id = queue.shift() as string
    if (seen.has(id)) continue
    seen.add(id)
    const block = byId.get(id)
    if (block) ordered.push(block)
    ;(outgoing.get(id) || []).forEach((nextId) => queue.push(nextId))
  }
  blocks.forEach((block) => {
    const id = String(block?.id || '')
    if (!seen.has(id)) ordered.push(block)
  })
  return ordered
}

const DocumentFormUpload = ({
  documentOptional,
  formName,
  hideSteps,
  isUploading,
  maxSize = MAX_SIZE,
  portalLinks,
  workflow,
  onFilesSelected,
  onUseForm,
}: Props) => {
  const { t } = useLingui()
  const invoiceInputRef = useRef<HTMLInputElement>(null)
  const [isDragOver, setIsDragOver] = useState(false)

  const agentProcesses = useMemo(() => {
    const catalog: Record<
      string,
      { detail: string; icon: string; label: string }
    > = {
      AP_AGENT: {
        detail: t`Process invoices and match them to the related purchase orders.`,
        icon: 'lucide:receipt-text',
        label: t`AP Agent`,
      },
      DOCUMENT_GENERATE_AGENT: {
        detail: t`Generate PDF documents from the template set on this step.`,
        icon: 'lucide:file-text',
        label: t`Document Generator`,
      },
      FTP_AGENT: {
        detail: t`Send files out and bring files in through the FTP connection.`,
        icon: 'lucide:server',
        label: t`FTP Agent`,
      },
      KYC_AGENT: {
        detail: t`Verify identity details and the compliance documents on file.`,
        icon: 'lucide:shield-check',
        label: t`KYC Agent`,
      },
      OCR: {
        detail: t`Read and extract the text from uploaded images and PDF files.`,
        icon: 'lucide:scan-text',
        label: t`OCR Agent`,
      },
      PROCUREMENT_AGENT: {
        detail: t`Create requisitions and vendor purchase orders from this request.`,
        icon: 'lucide:shopping-bag',
        label: t`Procurement Agent`,
      },
      QUALIFY_AGENT: {
        detail: t`Qualify each lead and prospect using the rules on this step.`,
        icon: 'lucide:user-check',
        label: t`Qualifier`,
      },
      QUOTE_AGENT: {
        detail: t`Build pricing and sales quotes from the details in this request.`,
        icon: 'lucide:calculator',
        label: t`Quote Estimator`,
      },
    }

    const { blocks, rules } = extractWorkflowGraph(workflow)
    return orderBlocks(blocks, rules)
      .flatMap((block) => {
        const key = agentKeyOf(block)
        return key ? [{ block, key }] : []
      })
      .map(({ block, key }, index): AgentProcessCard => {
        const known = catalog[key]
        const settings = block?.settings || {}
        const customIcon = textOf(settings.icon || block?.icon)
        const subLabel = textOf(settings.subLabel)
        const configuredDetail =
          textOf(settings.skillText) ||
          textOf(settings.instructions) ||
          (subLabel && subLabel.toLowerCase() !== 'click to configure'
            ? subLabel
            : '')
        const stockWordCopy =
          key === 'DOCUMENT_GENERATE_AGENT' &&
          /\bword\b/i.test(configuredDetail)
        const title = textOf(settings.label) || known?.label || t`Agent`
        return {
          color: CARD_COLORS[index % CARD_COLORS.length],
          detail: stockWordCopy
            ? known?.detail ||
              t`Generate PDF documents from the template set on this step.`
            : configuredDetail ||
              known?.detail ||
              t`Runs as part of this workflow.`,
          icon: customIcon.includes(':')
            ? customIcon
            : known?.icon || 'lucide:cpu',
          id: String(block?.id || `${key}-${index}`),
          title,
        }
      })
  }, [t, workflow])

  // What this workflow does with the request, from its own settings: the configured description when there is
  // one, else its first and last agent steps. The breadcrumb already shows the workflow name.
  const configuredSummary = textOf(
    workflow?.description ||
      workflow?.settings?.general?.description ||
      workflow?.workflowJson?.settings?.general?.description,
  )
  const stepCount = agentProcesses.length
  const firstStep = agentProcesses[0]?.title || ''
  const lastStep = agentProcesses[stepCount - 1]?.title || ''
  const stepSummary =
    stepCount > 1
      ? t`AI agents take it from ${firstStep} to ${lastStep}.`
      : stepCount === 1
        ? t`It is then processed by ${firstStep}.`
        : t`Your request moves to the next step once it is started.`
  // The step summary names the agents, so it is left out with the steps
  const summary =
    configuredSummary ||
    (hideSteps
      ? t`Your request moves to the next step once it is started.`
      : stepSummary)
  const maxSizeMb = Math.round(maxSize / (1024 * 1024))
  // With a portal, the e-form column is split: your own form on top, the link
  // for someone else to fill below
  const canSharePortal = Boolean(portalLinks?.length)

  const handleFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return
    const fileArray = Array.from(files)
    const valid = fileArray.every(
      (f) => isSupportedDocument(f) && f.size <= maxSize,
    )
    if (!valid) {
      showToast({ message: t`Invalid file type or size.`, variant: 'error' })
      return
    }
    onFilesSelected(files)
  }

  return (
    <AnimateFadeIn className='flex h-full w-full flex-1 flex-col items-center overflow-y-auto bg-surface-muted px-4 pt-8 pb-6 sm:px-6 lg:px-8'>
      <div className='flex w-full max-w-5xl flex-col items-center gap-5'>
        <AnimateSlideUp className='mb-5 flex flex-col items-center gap-2 text-center sm:mb-7'>
          <h2 className='text-xl font-bold tracking-tight text-[var(--gray-13)]'>
            {onUseForm
              ? t`How would you like to start your request?`
              : documentOptional
                ? t`Upload a document, or submit without one`
                : t`Upload a document to start your request`}
          </h2>
          <p
            className='line-clamp-2 max-w-2xl text-13/5 text-[var(--gray-10)]'
            title={summary}
          >
            {summary}
          </p>
        </AnimateSlideUp>

        {/* Upload zone, with the e-form next to it when the workflow offers one */}
        <div
          className={
            onUseForm
              ? 'grid w-full max-w-5xl grid-cols-1 gap-3 md:grid-cols-[minmax(0,1.35fr)_auto_minmax(0,1fr)]'
              : 'w-full'
          }
        >
          <AnimateSlideUp className='relative z-10 w-full' delay={0.1}>
            <div className='group relative h-full rounded-2xl bg-surface p-2 shadow-sm transition-all duration-500 hover:-translate-y-0.5 hover:shadow-md'>
              <button
                aria-label={t`Upload document`}
                type='button'
                className={[
                  'relative z-10 flex h-full min-h-[150px] w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-xl px-6 py-3 text-center transition-all duration-500 ease-out',
                  isDragOver
                    ? 'scale-[0.99] bg-[var(--primary-1)]'
                    : 'bg-surface hover:bg-[var(--primary-1)]/40',
                  isUploading ? 'pointer-events-none opacity-60' : '',
                ].join(' ')}
                onClick={() => invoiceInputRef.current?.click()}
                onDragLeave={() => setIsDragOver(false)}
                onDragOver={(e) => {
                  e.preventDefault()
                  setIsDragOver(true)
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  setIsDragOver(false)
                  handleFiles(e.dataTransfer.files)
                }}
              >
                {/* Rounded dashed border */}
                <svg
                  className='pointer-events-none absolute inset-0 h-full w-full overflow-visible'
                  aria-hidden
                >
                  <rect
                    height='calc(100% - 2px)'
                    rx='12'
                    strokeDasharray='8 7'
                    strokeLinecap='round'
                    strokeWidth='2'
                    width='calc(100% - 2px)'
                    x='1'
                    y='1'
                    className={[
                      'fill-none stroke-[var(--primary-5)] transition-colors duration-300 group-hover:stroke-[var(--primary-7)]',
                      isDragOver ? 'stroke-[var(--primary-8)]' : '',
                    ].join(' ')}
                  />
                </svg>

                {isUploading ? (
                  <div className='flex flex-col items-center gap-3 py-2'>
                    <div className='flex size-14 items-center justify-center rounded-full bg-[var(--primary-1)]'>
                      <Icon
                        className='size-7 animate-spin text-[var(--primary-9)]'
                        name='tabler:loader-2'
                      />
                    </div>
                    <div className='text-center'>
                      <h2 className='text-base font-bold text-[var(--gray-13)]'>
                        {t`Uploading & Processing...`}
                      </h2>
                      <p className='mt-1 max-w-[280px] truncate text-xs font-semibold text-[var(--gray-10)]'>
                        {t`Please wait while we extract data...`}
                      </p>
                    </div>
                  </div>
                ) : (
                  <AnimateStagger className='flex flex-col items-center gap-3'>
                    <div className='relative flex size-12 items-center justify-center'>
                      {/* Soft pulse behind the floating cloud */}
                      <span className='absolute inset-0 rounded-2xl bg-[var(--primary-3)] opacity-0 [animation-duration:2.4s] group-hover:animate-ping group-hover:opacity-40' />
                      <span className='ez-upload-float relative flex size-12 items-center justify-center rounded-2xl bg-[var(--primary-2)] shadow-sm transition-transform duration-500 group-hover:scale-110'>
                        <Icon
                          className='size-6 text-[var(--primary-9)]'
                          name='tabler:cloud-upload'
                        />
                      </span>
                    </div>
                    <div className='text-center'>
                      <h2 className='text-sm font-semibold tracking-tight text-[var(--gray-13)]'>
                        {isDragOver
                          ? t`Release to upload`
                          : t`Drop your file here, or`}{' '}
                        {isDragOver ? null : (
                          <span className='text-[var(--primary-9)] underline-offset-4 group-hover:underline'>
                            {t`browse`}
                          </span>
                        )}
                      </h2>
                      <p className='mt-1 text-11 font-medium text-[var(--gray-9)]'>
                        {t`PDF, Word, Excel, PowerPoint, images · Max ${maxSizeMb} MB`}
                      </p>
                    </div>
                  </AnimateStagger>
                )}

                <input
                  accept={DOCUMENT_ACCEPT}
                  className='hidden'
                  ref={invoiceInputRef}
                  type='file'
                  onChange={(e) => handleFiles(e.target.files)}
                />
              </button>
            </div>
          </AnimateSlideUp>

          {onUseForm ? (
            <div
              className='flex items-center justify-center gap-2.5 md:flex-col'
              aria-hidden
            >
              <span className='h-px flex-1 bg-[var(--gray-4)] md:h-auto md:w-px' />
              <span className='text-11 font-bold tracking-wider text-[var(--gray-9)] uppercase'>
                {t`or`}
              </span>
              <span className='h-px flex-1 bg-[var(--gray-4)] md:h-auto md:w-px' />
            </div>
          ) : null}

          {onUseForm ? (
            <AnimateSlideUp className='flex w-full flex-col gap-3' delay={0.18}>
              {/* The whole card opens the form: the button's ::after covers it */}
              <div
                className={[
                  'group relative flex w-full flex-1 flex-col justify-between gap-2.5 rounded-2xl border border-[var(--gray-3)] bg-surface p-3 shadow-sm transition-all duration-300 hover:-translate-y-0.5 hover:border-[var(--primary-7)] hover:shadow-md',
                  isUploading ? 'pointer-events-none opacity-60' : '',
                ].join(' ')}
              >
                <span className='flex items-center gap-2.5'>
                  <span className='flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--primary-3)] text-[var(--primary-9)] transition-transform duration-300 group-hover:-rotate-6'>
                    <Icon className='size-4' name='lucide:file-pen-line' />
                  </span>
                  <span className='min-w-0'>
                    <span className='block text-13/5 font-semibold text-[var(--gray-13)]'>
                      {canSharePortal
                        ? t`Fill it yourself`
                        : t`Fill the e-form`}
                    </span>
                    <span className='block text-11/4 text-[var(--gray-10)]'>
                      {canSharePortal && formName
                        ? t`No document? Type the details into ${formName}.`
                        : t`No document? Type the details straight into the form.`}
                    </span>
                  </span>
                </span>

                {canSharePortal ? null : (
                  <span className='flex w-full flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-[var(--primary-4)] bg-[var(--primary-1)] px-3 py-3 text-center transition-colors duration-300 group-hover:border-[var(--primary-8)] group-hover:bg-[var(--primary-2)]'>
                    {/* A blank form being typed into */}
                    <span
                      className='relative -mb-9 block h-24 w-28 origin-top scale-[0.62]'
                      aria-hidden
                    >
                      <span className='absolute top-0 left-3.5 h-24 w-[84px] -rotate-[8deg] rounded-xl border border-[var(--primary-5)] bg-[var(--primary-3)] transition-transform duration-500 group-hover:-translate-x-2 group-hover:-rotate-[14deg]' />
                      <span className='absolute top-0 left-3.5 flex h-24 w-[84px] flex-col gap-[7px] rounded-xl border border-[var(--primary-5)] bg-surface px-2.5 py-3 shadow-md transition-transform duration-500 group-hover:-translate-y-1'>
                        <span className='mb-0.5 h-1.5 w-3/5 rounded-full bg-[var(--primary-9)]' />
                        {['w-full', 'w-full', 'w-2/3'].map((width, index) => (
                          <span
                            className={`h-3.5 rounded-[5px] border border-[var(--primary-5)] p-[3px] ${width}`}
                            key={index}
                          >
                            <span
                              className='ez-form-typing block h-1.5 w-4/5 rounded-full bg-[var(--primary-7)]'
                              style={{ animationDelay: `${index * 0.5}s` }}
                            />
                          </span>
                        ))}
                      </span>
                      <span className='ez-form-pen absolute right-0 -bottom-1 flex size-[34px] items-center justify-center rounded-xl bg-[var(--primary-9)] text-white shadow-lg'>
                        <Icon className='size-4' name='lucide:pencil' />
                      </span>
                    </span>
                    <span
                      className='line-clamp-1 max-w-full text-13/5 font-semibold break-words text-[var(--gray-13)]'
                      title={formName}
                    >
                      {formName
                        ? t`Start with ${formName}`
                        : t`Start with a blank form`}
                    </span>
                    <span className='flex flex-wrap justify-center gap-1.5'>
                      {[t`No file needed`, t`Type your details`].map((tag) => (
                        <span
                          className='rounded-md border border-[var(--gray-4)] bg-surface px-2 py-0.5 text-[10px]/4 font-medium text-[var(--gray-11)]'
                          key={tag}
                        >
                          {tag}
                        </span>
                      ))}
                    </span>
                  </span>
                )}

                <button
                  className='flex h-8 w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-[var(--primary-9)] text-12 font-semibold text-white shadow-md transition-colors duration-300 group-hover:bg-[var(--primary-10)] after:absolute after:inset-0 after:rounded-2xl'
                  disabled={isUploading}
                  type='button'
                  onClick={onUseForm}
                >
                  {t`Open the form`}
                  <Icon
                    className='size-3.5 transition-transform duration-300 group-hover:translate-x-1'
                    name='lucide:arrow-right'
                  />
                </button>
              </div>

              {portalLinks?.length ? (
                <PortalLinkShare links={portalLinks} />
              ) : null}
            </AnimateSlideUp>
          ) : null}
        </div>

        {!hideSteps && agentProcesses.length > 0 && (
          <div className='grid w-full grid-cols-1 gap-3 sm:grid-cols-2 md:auto-cols-[minmax(0,1fr)] md:grid-flow-col md:grid-cols-none'>
            {agentProcesses.map((item, idx) => (
              <AnimateEntrancePop
                className='min-w-0'
                delay={0.2 + idx * 0.08}
                key={item.id}
              >
                <Tooltip
                  className='w-full'
                  color='white'
                  content={`${item.title}: ${item.detail}`}
                  openDelay={150}
                  position='top'
                  width={280}
                >
                  <div
                    className='flex w-full min-w-0 items-center gap-2.5 rounded-xl border border-[var(--gray-3)] bg-surface px-3 py-2.5 shadow-sm transition-all duration-300 group-hover:-translate-y-0.5 group-hover:border-[var(--primary-6)] group-hover:shadow-md'
                    tabIndex={0}
                  >
                    <span
                      className={`flex size-8 shrink-0 items-center justify-center rounded-lg transition-transform duration-300 group-hover:scale-105 ${item.color}`}
                    >
                      <Icon
                        className='size-4 transition-transform duration-300 group-hover:rotate-6'
                        name={item.icon}
                      />
                    </span>
                    <span className='min-w-0 flex-1'>
                      <span className='block truncate text-12/5 font-semibold text-[var(--gray-13)]'>
                        {item.title}
                      </span>
                      <span className='block truncate text-11/4 text-[var(--gray-10)]'>
                        {item.detail}
                      </span>
                    </span>
                  </div>
                </Tooltip>
              </AnimateEntrancePop>
            ))}
          </div>
        )}
      </div>
      <style>{`
        @keyframes ez-upload-float {
          0%, 100% { transform: translateY(0); }
          50% { transform: translateY(-6px); }
        }
        .ez-upload-float { animation: ez-upload-float 2.6s ease-in-out infinite paused; }
        .group:hover .ez-upload-float { animation-play-state: running; }
        .ez-form-pen { animation: ez-upload-float 3s ease-in-out infinite; }
        @keyframes ez-form-typing {
          0%, 8% { width: 0; }
          35%, 85% { width: 80%; }
          100% { width: 0; }
        }
        .ez-form-typing { animation: ez-form-typing 3.6s ease-in-out infinite backwards; }
        @media (prefers-reduced-motion: reduce) {
          .ez-upload-float, .ez-form-pen, .ez-form-typing { animation: none; }
        }
      `}</style>
    </AnimateFadeIn>
  )
}

export default DocumentFormUpload
