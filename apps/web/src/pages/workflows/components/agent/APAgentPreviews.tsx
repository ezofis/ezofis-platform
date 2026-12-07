import { useLingui } from '@lingui/react/macro'
import Badge from '@/components/base/Badge'
import { PreviewCard } from './SamplePreviews'

/**
 * Sample-data cards for the AP Agent tabs, in the design's order. They show
 * what each tab will hold once the AP Agent is built in Agents; nothing here
 * is saved. They appear only while the sample-data switch is on.
 */

interface Row {
  name: string
  meta?: string
  tag?: string
}

export function APAgentPreviews() {
  const { t } = useLingui()
  return (
    <>
      <PreviewCard
        description={t`The system prompt: its role, the steps to follow and what to return.`}
        icon='lucide:scroll-text'
        title={t`Instructions`}
      >
        <p className='rounded-lg border border-wf-line bg-wf-surface p-3 text-13 leading-relaxed text-wf-body'>
          {t`You are an accounts payable agent. Read the invoice, find the vendor and PO, match the lines and totals, and return Matched, Not matched or Not an invoice with your reasons.`}
        </p>
      </PreviewCard>
      <PreviewCard
        description={t`Know-how the agent can use. Turn off what this workflow doesn't need.`}
        icon='lucide:graduation-cap'
        title={t`Skills`}
      >
        <Rows
          rows={[
            { name: t`Read GST invoices`, tag: t`Built in` },
            { name: t`Credit notes`, tag: t`Built in` },
            { name: t`Vendor-specific layouts`, tag: t`Edited` },
          ]}
        />
      </PreviewCard>
    </>
  )
}

export function APBuiltInToolsPreview() {
  const { t } = useLingui()
  return (
    <PreviewCard
      description={t`Always on. Made and kept up to date by EZOFIS.`}
      icon='lucide:wrench'
      title={t`Built-in tools`}
    >
      <Rows
        rows={[
          {
            meta: t`Reads text and tables from the invoice`,
            name: 'read_document',
          },
          { meta: t`Finds the PO and its lines`, name: 'find_purchase_order' },
          {
            meta: t`Checks the vendor in the Vendor table`,
            name: 'lookup_vendor',
          },
        ]}
      />
    </PreviewCard>
  )
}

export function APOutputMappingPreview() {
  const { t } = useLingui()
  return (
    <PreviewCard
      description={t`Output keys → request fields · 4 mapped`}
      icon='lucide:arrow-right-left'
      title={t`Output mapping`}
    >
      <Rows
        rows={[
          { meta: t`→ Vendor`, name: 'vendor_name' },
          { meta: t`→ Invoice No`, name: 'invoice_number' },
          { meta: t`→ PO Number`, name: 'po_number' },
          { meta: t`→ Total Amount`, name: 'total_amount' },
        ]}
      />
    </PreviewCard>
  )
}

export function APSetupPreviews() {
  const { t } = useLingui()
  return (
    <>
      <PreviewCard
        description={t`Latest published is v3. Used in 2 other workflows.`}
        icon='lucide:git-branch'
        title={t`Agent version`}
      >
        <Rows
          rows={[
            {
              meta: t`Runs v3 now and moves to new versions on its own.`,
              name: t`Always use the latest`,
              tag: t`Selected`,
            },
            {
              meta: t`Stays on one version until you change it.`,
              name: t`Pin a version`,
            },
          ]}
        />
      </PreviewCard>
      <PreviewCard
        description={t`Files and fields passed into the agent's context on every run.`}
        icon='lucide:file-input'
        title={t`Inputs (context)`}
      >
        <Rows
          rows={[
            { meta: t`Files`, name: t`Invoice attachment (PDF, image)` },
            { meta: t`Request fields`, name: t`Vendor, Invoice No, Amount` },
            {
              meta: t`Adds about 10 s`,
              name: t`Read scanned files (OCR)`,
              tag: t`On`,
            },
          ]}
        />
      </PreviewCard>
    </>
  )
}

function Rows({ rows }: { rows: Row[] }) {
  return (
    <ul className='flex flex-col divide-y divide-wf-line rounded-lg border border-wf-line bg-surface'>
      {rows.map((row) => (
        <li className='flex items-center gap-2 px-3 py-2' key={row.name}>
          <span className='flex min-w-0 flex-1 flex-col'>
            <span className='truncate text-13 font-medium text-wf-ink'>
              {row.name}
            </span>
            {row.meta ? (
              <span className='truncate text-12 text-wf-muted'>{row.meta}</span>
            ) : null}
          </span>
          {row.tag ? <Badge color='gray' label={row.tag} /> : null}
        </li>
      ))}
    </ul>
  )
}
