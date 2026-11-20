import type { ReactNode } from 'react'
import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import cn from '@/utils/cn'

type Doc = {
  doc_id?: string
  kind?: string
  name?: string
  page_count?: null | number
  reason?: null | string
  role?: string
  status?: string
}
type Heading = { doc_id?: string; page?: null | number; text?: string }

const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
const str = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
const strList = (value: unknown) =>
  Array.isArray(value) ? value.map(str).filter(Boolean) : []
const words = (value: unknown) => str(value).replace(/_/g, ' ')

const Section = ({
  children,
  count,
  icon,
  title,
}: {
  children: ReactNode
  count?: number
  icon: string
  title: string
}) => (
  <section aria-label={title} className='flex flex-col gap-2.5'>
    <h3 className='flex items-center gap-2 text-13 font-semibold text-gray-13'>
      <Icon className='size-4 text-primary-9' icon={icon} aria-hidden />
      {title}
      {count !== undefined ? (
        <span className='rounded-full bg-gray-3 px-1.5 text-11 font-semibold text-gray-11'>
          {count}
        </span>
      ) : null}
    </h3>
    {children}
  </section>
)

const Detail = ({
  href,
  icon,
  label,
  value,
}: {
  href?: string
  icon: string
  label: string
  value: string
}) => (
  <div className='flex min-w-0 items-start gap-2.5'>
    <span className='mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-gray-2 text-gray-10'>
      <Icon className='size-3.5' icon={icon} aria-hidden />
    </span>
    <div className='min-w-0'>
      <p className='text-11 font-medium tracking-wide text-gray-10 uppercase'>
        {label}
      </p>
      {href ? (
        <a
          className='block text-13 font-medium break-words text-primary-11 hover:underline'
          href={href}
        >
          {value}
        </a>
      ) : (
        <p className='text-13 font-medium break-words text-gray-12'>{value}</p>
      )}
    </div>
  </div>
)

/**
 * Result of a Document Preparation agent run: what the request is (customer, contact, project, deadline), what the customer asks for,
 * what to watch out for, and which documents came in and whether each one can be read. Read-only: nothing here is form data.
 */
const DocumentPrepResultView = ({ output }: { output: unknown }) => {
  const { t } = useLingui()
  const o = obj(output)
  const rfq = obj(o.rfq)
  const specId = str(o.spec_doc_id)
  const docs = (Array.isArray(o.documents) ? o.documents : []).map(
    (d) => obj(d) as Doc,
  )
  const headings = (Array.isArray(o.headings) ? o.headings : [])
    .map((h) => obj(h) as Heading)
    .filter((h) => str(h.text))
  const warnings = strList(o.warnings)
  const needsOcr = strList(o.needs_ocr)
  const unreadable = strList(o.unreadable)
  const summary = str(o.summary)
  const ask = str(rfq.request_summary)
  const pageShort = (page: number) => t`p. ${page}`
  const docName = (id: string) =>
    str(docs.find((d) => d.doc_id === id)?.name) || id

  const email = str(rfq.contact_email)
  const phone = str(rfq.contact_phone)
  const details = [
    {
      icon: 'lucide:folder-kanban',
      label: t`Project`,
      value: str(rfq.project_name),
    },
    {
      icon: 'lucide:building-2',
      label: t`Customer`,
      value: str(rfq.customer_name),
    },
    {
      icon: 'lucide:user-round',
      label: t`Contact`,
      value: str(rfq.contact_name),
    },
    {
      href: email ? `mailto:${email}` : undefined,
      icon: 'lucide:mail',
      label: t`Email`,
      value: email,
    },
    {
      href: phone ? `tel:${phone.replace(/[^\d+]/g, '')}` : undefined,
      icon: 'lucide:phone',
      label: t`Phone`,
      value: phone,
    },
    {
      icon: 'lucide:map-pin',
      label: t`Site address`,
      value: str(rfq.site_address),
    },
    {
      icon: 'lucide:calendar-clock',
      label: t`Quote due`,
      value: str(rfq.deadline),
    },
  ].filter((d) => d.value)

  const roleLabel = (role: string) =>
    role === 'specification'
      ? t`Specification`
      : role === 'message'
        ? t`Email`
        : role === 'supporting'
          ? t`Supporting`
          : words(role)

  const docStatus = (d: Doc) => {
    const id = str(d.doc_id)
    const status = str(d.status).toLowerCase()
    if (unreadable.includes(id) || status === 'unreadable')
      return { className: 'bg-red-2 text-red-11', label: t`Unreadable` }
    if (needsOcr.includes(id) || status === 'needs_ocr')
      return { className: 'bg-orange-2 text-orange-11', label: t`Needs OCR` }
    if (status === 'ok' || !status)
      return { className: 'bg-green-2 text-green-11', label: t`Readable` }
    return { className: 'bg-gray-3 text-gray-11', label: words(status) }
  }

  const pageCount = docs.reduce(
    (sum, d) => sum + (typeof d.page_count === 'number' ? d.page_count : 0),
    0,
  )

  return (
    <div className='flex flex-col gap-5' data-testid='document-prep-result'>
      {summary ? (
        <div className='flex items-start gap-3 rounded-xl border border-primary-3 bg-primary-2 p-3.5'>
          <AiBrandIcon className='mt-0.5 size-5 shrink-0' />
          <div className='min-w-0'>
            <p className='text-11 font-semibold tracking-wide text-primary-11 uppercase'>
              {t`What the agent found`}
            </p>
            <p className='mt-0.5 text-13 leading-relaxed text-gray-12'>
              {summary}
            </p>
          </div>
        </div>
      ) : null}

      {details.length > 0 ? (
        <Section icon='lucide:clipboard-list' title={t`Request details`}>
          <div className='grid grid-cols-1 gap-x-6 gap-y-3.5 rounded-xl border border-gray-3 p-4 sm:grid-cols-2'>
            {details.map((d) => (
              <Detail key={d.label} {...d} />
            ))}
          </div>
        </Section>
      ) : null}

      {ask ? (
        <Section
          icon='lucide:message-square-quote'
          title={t`What the customer asks for`}
        >
          <p className='rounded-xl border-l-4 border-primary-6 bg-gray-1 px-4 py-3 text-13 leading-relaxed text-gray-12'>
            {ask}
          </p>
        </Section>
      ) : null}

      {warnings.length > 0 ? (
        <Section
          count={warnings.length}
          icon='lucide:triangle-alert'
          title={t`Check before quoting`}
        >
          <ul className='flex flex-col gap-2'>
            {warnings.map((w) => (
              <li
                className='flex items-start gap-2.5 rounded-lg border border-orange-3 bg-orange-2 px-3 py-2.5 text-13 leading-relaxed text-orange-12'
                key={w}
              >
                <Icon
                  className='mt-0.5 size-4 shrink-0 text-orange-10'
                  icon='lucide:flag'
                  aria-hidden
                />
                {w}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {needsOcr.length > 0 || unreadable.length > 0 ? (
        <div
          className='flex items-start gap-2.5 rounded-lg border border-red-3 bg-red-2 px-3 py-2.5 text-13 text-red-11'
          role='alert'
        >
          <Icon
            className='mt-0.5 size-4 shrink-0'
            icon='lucide:file-warning'
            aria-hidden
          />
          <div>
            {unreadable.length > 0 ? (
              <p>
                <span className='font-semibold'>{t`Could not be read:`}</span>{' '}
                {unreadable.map(docName).join(', ')}
              </p>
            ) : null}
            {needsOcr.length > 0 ? (
              <p>
                <span className='font-semibold'>{t`Needs OCR:`}</span>{' '}
                {needsOcr.map(docName).join(', ')}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      {docs.length > 0 ? (
        <Section
          count={docs.length}
          icon='lucide:files'
          title={t`Documents received`}
        >
          {pageCount > 0 ? (
            <p className='-mt-1 text-12 text-gray-10'>
              {t`${pageCount} pages in total`}
            </p>
          ) : null}
          <ul className='flex flex-col divide-y divide-gray-3 overflow-hidden rounded-xl border border-gray-3'>
            {docs.map((d, i) => {
              const id = str(d.doc_id)
              const isSpec = Boolean(specId) && id === specId
              const isEmail = str(d.kind) === 'email_body'
              const status = docStatus(d)
              const pages =
                typeof d.page_count === 'number' ? d.page_count : null
              return (
                <li
                  key={id || i}
                  className={cn(
                    'flex items-start gap-3 px-3.5 py-3 transition-colors hover:bg-gray-1',
                    isSpec && 'bg-primary-1',
                  )}
                >
                  <span
                    className={cn(
                      'flex size-8 shrink-0 items-center justify-center rounded-lg',
                      isEmail
                        ? 'bg-blue-2 text-blue-11'
                        : 'bg-red-2 text-red-11',
                    )}
                  >
                    <Icon
                      className='size-4'
                      icon={isEmail ? 'lucide:mail' : 'lucide:file-text'}
                      aria-hidden
                    />
                  </span>
                  <div className='min-w-0 flex-1'>
                    <p
                      className='truncate text-13 font-medium text-gray-12'
                      title={str(d.name)}
                    >
                      {str(d.name) || id}
                    </p>
                    <div className='mt-1 flex flex-wrap items-center gap-1.5 text-11'>
                      <span
                        className={cn(
                          'rounded-md px-1.5 py-px font-semibold',
                          str(d.role) === 'specification'
                            ? 'bg-primary-3 text-primary-11'
                            : 'bg-gray-3 text-gray-11',
                        )}
                      >
                        {roleLabel(str(d.role))}
                      </span>
                      {isSpec ? (
                        <span className='inline-flex items-center gap-1 rounded-md bg-primary-9 px-1.5 py-px font-semibold text-white'>
                          <Icon
                            className='size-3'
                            icon='lucide:star'
                            aria-hidden
                          />
                          {t`Main specification`}
                        </span>
                      ) : null}
                      {pages !== null ? (
                        <span className='text-gray-10'>
                          {pages === 1 ? t`1 page` : t`${pages} pages`}
                        </span>
                      ) : null}
                    </div>
                    {str(d.reason) ? (
                      <p className='mt-1 text-12 text-gray-10'>
                        {str(d.reason)}
                      </p>
                    ) : null}
                  </div>
                  <span
                    className={cn(
                      'shrink-0 rounded-full px-2 py-0.5 text-11 font-semibold',
                      status.className,
                    )}
                  >
                    {status.label}
                  </span>
                </li>
              )
            })}
          </ul>
        </Section>
      ) : null}

      {headings.length > 0 ? (
        <Section
          icon='lucide:list-tree'
          title={t`Sections found in the specification`}
        >
          <div className='flex flex-wrap gap-1.5'>
            {headings.map((h, i) => (
              <span
                className='inline-flex items-center gap-1.5 rounded-lg border border-gray-3 bg-surface-primary px-2 py-1 text-12 text-gray-12'
                key={`${h.text}-${i}`}
              >
                {str(h.text)}
                {typeof h.page === 'number' ? (
                  <span className='text-11 text-gray-10'>
                    {pageShort(h.page)}
                  </span>
                ) : null}
              </span>
            ))}
          </div>
        </Section>
      ) : null}
    </div>
  )
}

export default DocumentPrepResultView
