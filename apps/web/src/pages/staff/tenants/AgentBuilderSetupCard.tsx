import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import type { Option } from '@/types/option'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import {
  type BundleInstallResult,
  type FtlImportResult,
  importAgentBuilderFtl,
  installAgentBuilderStarters,
  installAgentBundle,
  type StarterInstallResult,
} from '@/api/v6/staff'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import Card from '@/components/base/Card'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputNumber from '@/components/base/inputs/InputNumber'
import InputSelect from '@/components/base/inputs/InputSelect'
import showToast from '@/components/base/toast/showToast'
import { bundleInstallLines, FTL_FIELDS, importSummaryLines } from './helpers'

type Props = { tenantId: string }

const fileClass =
  'block w-full text-12 text-gray-11 file:mr-2 file:rounded-lg file:border-0 file:bg-gray-3 file:px-3 file:py-1.5 file:text-12'

/**
 * Agent Builder setup for the selected customer: install the starter agents and import FTL Qualify's rule books and price book.
 * The model these agents use is the inference point "agent-builder" in the table above. Both actions are safe to repeat.
 */
const AgentBuilderSetupCard = ({ tenantId }: Props) => {
  const { t } = useLingui()
  const [files, setFiles] = useState<
    Partial<Record<(typeof FTL_FIELDS)[number], File>>
  >({})
  const [embedder, setEmbedder] = useState('configured')
  const [publish, setPublish] = useState(true)
  const [installed, setInstalled] = useState<null | StarterInstallResult>(null)
  const [imported, setImported] = useState<FtlImportResult | null>(null)
  const [quote, setQuote] = useState<BundleInstallResult | null>(null)
  const [highest, setHighest] = useState<number | string>('')
  const [replaceEdits, setReplaceEdits] = useState(false)

  const embedders: Option[] = [
    {
      id: 'configured',
      name: t`Configured embedding model`,
      value: 'configured',
    },
    { id: 'none', name: t`None (text search only)`, value: 'none' },
    { id: 'fake', name: t`Fake (testing only)`, value: 'fake' },
  ]

  const fail = (fallback: string) => (e: AxiosError) =>
    showToast({
      message: getV6ApiErrorMessage(e.response?.data, fallback),
      variant: 'error',
    })

  const install = useMutation({
    mutationFn: () => installAgentBuilderStarters(tenantId),
    onError: fail(t`Could not install the starter agents`),
    onSuccess: setInstalled,
  })
  const importFiles = useMutation({
    mutationFn: () => {
      const form = new FormData()
      for (const field of FTL_FIELDS) {
        const file = files[field]
        if (file) form.append(field, file)
      }
      form.append('embedder', embedder)
      form.append('publish', publish ? 'true' : 'false')
      return importAgentBuilderFtl(tenantId, form)
    },
    onError: fail(t`Could not import the files`),
    onSuccess: setImported,
  })

  const quoteRun = useMutation({
    mutationFn: (apply: boolean) =>
      installAgentBundle(tenantId, 'ftl-quote', {
        apply,
        highestNumbers:
          highest === '' || Number(highest) < 0
            ? undefined
            : { EST: Math.floor(Number(highest)) },
        overwriteTenantEdits: replaceEdits,
      }),
    onError: fail(t`Could not check or install the Quote agent`),
    onSuccess: setQuote,
  })

  const quoteVersion = quote?.agent.published_version
  const chosen = FTL_FIELDS.filter((field) => files[field]).length
  const labels = {
    overrides: t`Written overrides (ftl-written-overrides.xlsx)`,
    price_book: t`Price book (ftl-price-book-2026-09.xlsx)`,
    rulebook: t`Rule book (ftl-rulebook-v1.1.xlsx)`,
  }

  return (
    <Card title={t`Agent Builder setup`}>
      <p className='mb-4 text-12 text-gray-10'>
        {t`For this customer. The model these agents use is the inference point "agent-builder" in the table above. Both actions are safe to repeat.`}
      </p>

      <div className='space-y-2'>
        <div className='text-13 font-medium text-gray-12'>{t`Starter agents`}</div>
        <p className='text-12 text-gray-10'>
          {t`Installs Document Preparation (published) and FTL Qualify (stays a draft with issues until its rule books and price book are imported). Agents already up to date are skipped.`}
        </p>
        <Button
          label={t`Install starter agents`}
          loading={install.isPending}
          onClick={() => install.mutate()}
        />
        {installed && (
          <ul
            aria-label={t`Install result`}
            className='space-y-1 text-12 text-gray-11'
          >
            {installed.installed.map(({ issues, slug, state, version }) => (
              <li key={slug}>
                {t`Installed ${slug} v${version} (${state})`}
                {issues?.map((issue) => (
                  <div className='pl-4 text-orange-11' key={issue}>
                    {t`Issue: ${issue}`}
                  </div>
                ))}
              </li>
            ))}
            {installed.skipped.map(({ slug, version }) => (
              <li key={slug}>{t`Skipped ${slug} v${version} (up to date)`}</li>
            ))}
          </ul>
        )}
      </div>

      <div className='mt-6 space-y-3'>
        <div className='text-13 font-medium text-gray-12'>
          {t`Import FTL rule books and price book`}
        </div>
        <p className='text-12 text-gray-10'>
          {t`Upload the FTL files for FTL Qualify. With all three, the agent is published after the import (the publish check still runs); with fewer, the files are imported and nothing is published.`}
        </p>
        <div className='grid gap-3 md:grid-cols-3'>
          {FTL_FIELDS.map((field) => (
            <label className='space-y-1 text-12 text-gray-10' key={field}>
              <span className='block'>{labels[field]}</span>
              <input
                accept='.xlsx'
                aria-label={labels[field]}
                className={fileClass}
                type='file'
                onChange={(e) =>
                  setFiles((previous) => ({
                    ...previous,
                    [field]: e.target.files?.[0],
                  }))
                }
              />
            </label>
          ))}
        </div>
        <div className='grid items-end gap-3 md:grid-cols-2'>
          <InputSelect
            label={t`Embeddings`}
            options={embedders}
            value={embedders.find((o) => o.id === embedder) ?? embedders[0]}
            onChange={(option) => option && setEmbedder(String(option.id))}
          />
          <InputCheckbox
            checked={publish}
            label={t`Publish FTL Qualify after the import (needs all three files)`}
            onChange={setPublish}
          />
        </div>
        <Button
          disabled={chosen === 0}
          label={t`Import files`}
          loading={importFiles.isPending}
          onClick={() => importFiles.mutate()}
        />
        {imported && (
          <div
            aria-label={t`Import result`}
            className='space-y-1 text-12 text-gray-11'
          >
            <ul className='space-y-1'>
              {importSummaryLines(imported).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <Alert
              variant={imported.published ? 'green' : 'primary'}
              text={
                imported.published
                  ? t`FTL Qualify is published.`
                  : t`FTL Qualify is not published.`
              }
            />
          </div>
        )}
      </div>

      <div className='mt-6 space-y-3'>
        <div className='text-13 font-medium text-gray-12'>
          {t`FTL Quote agent`}
        </div>
        <p className='text-12 text-gray-10'>
          {t`Installs and publishes the Quote agent with its price book, freight, recommendations and rule books, and sets up the EST number series. Check first: the check changes nothing and lists what would be created or updated. Data and agents the customer changed are kept unless you choose to replace them. Adding the Quote step to a workflow is a separate step.`}
        </p>
        <div className='grid items-end gap-3 md:grid-cols-2'>
          <InputNumber
            allowDecimal={false}
            description={t`Leave empty to read it from the customer's tickets. Used only when the series does not exist yet.`}
            label={t`Highest EST number already issued`}
            min={0}
            value={highest}
            onChange={setHighest}
          />
          <InputCheckbox
            checked={replaceEdits}
            label={t`Replace changes made by the customer`}
            onChange={setReplaceEdits}
          />
        </div>
        <div className='flex flex-wrap gap-2'>
          <Button
            label={t`Check Quote install`}
            loading={quoteRun.isPending && quoteRun.variables === false}
            variant='outline'
            onClick={() => quoteRun.mutate(false)}
          />
          <Button
            disabled={!quote || quote.apply}
            label={t`Install Quote agent`}
            loading={quoteRun.isPending && quoteRun.variables === true}
            onClick={() => quoteRun.mutate(true)}
          />
        </div>
        {quote && (
          <div
            aria-label={t`Quote install result`}
            className='space-y-2 text-12 text-gray-11'
          >
            <div className='font-medium text-gray-12'>
              {quote.apply ? t`Done` : t`Check only, nothing was changed`}
            </div>
            <ul className='space-y-1'>
              {bundleInstallLines(quote).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            {quote.warnings.map((warning) => (
              <div className='text-orange-11' key={warning}>
                {t`Warning: ${warning}`}
              </div>
            ))}
            {quote.issues.map((issue) => (
              <div className='text-red-11' key={issue}>
                {t`Issue: ${issue}`}
              </div>
            ))}
            {quote.apply && (
              <Alert
                variant={quote.issues.length === 0 ? 'green' : 'primary'}
                text={
                  quote.agent.published_version
                    ? t`The Quote agent is published (version ${quoteVersion}).`
                    : t`The Quote agent is not published.`
                }
              />
            )}
          </div>
        )}
      </div>
    </Card>
  )
}

AgentBuilderSetupCard.displayName = 'AgentBuilderSetupCard'
export default AgentBuilderSetupCard
