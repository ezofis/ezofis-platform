import { useLingui } from '@lingui/react/macro'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type ChangeEvent, useState } from 'react'
import {
  agentEvaluationApi,
  agentEvaluationKeys,
  type EvalImportFormat,
  type EvalImportResult,
  type EvalTestSet,
} from '@/api/v6/agentEvaluation'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import { expectedText, formatOfFile, sampleHref } from './evaluationModel'
import useEvalErrorText from './useEvalErrorText'

interface Props {
  set: EvalTestSet
  slug: string
  onDone: () => void
}

/**
 * Import test cases from CSV or JSON into one set, inline (no modal, per the
 * web style rules). "Check" asks the import route to read the text without
 * storing anything: the preview and the per-row problems are the server's
 * reading. "Import" then stores the good rows; bad rows are skipped.
 */
export default function EvalImport({ set, slug, onDone }: Props) {
  const { t } = useLingui()
  const client = useQueryClient()
  const errorText = useEvalErrorText()
  const [format, setFormat] = useState<EvalImportFormat>('csv')
  const [content, setContent] = useState('')
  const [fileName, setFileName] = useState('')
  const [checked, setChecked] = useState<EvalImportResult | null>(null)
  const [done, setDone] = useState<EvalImportResult | null>(null)
  const [error, setError] = useState('')

  const send = useMutation({
    mutationFn: (check: boolean) =>
      agentEvaluationApi.importCases(set.id, { check, content, format }),
    onError: (e) => setError(errorText(e)),
    onSuccess: async (r) => {
      setError('')
      if (r.check) {
        setChecked(r)
        return
      }
      setDone(r)
      setChecked(null)
      await client.invalidateQueries({
        queryKey: agentEvaluationKeys.all(slug),
      })
    },
  })

  // Any change to what would be sent makes the last check stale.
  const changeContent = (text: string) => {
    setContent(text)
    setChecked(null)
    setDone(null)
    setError('')
  }
  const changeFormat = (f: EvalImportFormat) => {
    setFormat(f)
    setChecked(null)
    setDone(null)
  }
  const pickFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const suggested = formatOfFile(file.name)
    if (suggested) changeFormat(suggested)
    setFileName(file.name)
    changeContent(await file.text())
  }

  const formatOptions = [
    { id: 'csv', name: t`CSV` },
    { id: 'json', name: t`JSON` },
  ]
  const setName = set.name
  const wouldCreate = checked?.wouldCreate ?? 0
  const skipped = checked?.skipped ?? 0
  const created = done?.created ?? 0
  const doneSkipped = done?.skipped ?? 0

  return (
    <div
      className='space-y-3 rounded-lg border border-gray-4 bg-surface-muted p-3'
      data-testid='eval-import'
    >
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <h4 className='text-13 font-semibold text-gray-12'>
          {t`Import cases into "${setName}"`}
        </h4>
        <span className='flex flex-wrap gap-3 text-12'>
          <a
            className='text-primary-11 hover:underline'
            data-testid='eval-import-sample-csv'
            download='test-cases-sample.csv'
            href={sampleHref('csv')}
          >
            {t`Sample CSV`}
          </a>
          <a
            className='text-primary-11 hover:underline'
            data-testid='eval-import-sample-json'
            download='test-cases-sample.json'
            href={sampleHref('json')}
          >
            {t`Sample JSON`}
          </a>
        </span>
      </div>
      <p className='text-12 text-gray-10'>
        {t`CSV: a header row with name, message and expected (the decision), optionally tags (separated by ;), important (yes or no) and notes. Every other column becomes a field. JSON: a list of cases with name, message, fields and expected.`}
      </p>

      <div className='flex flex-wrap items-center gap-3'>
        <InputSegmentedControl
          options={formatOptions}
          value={formatOptions.find((o) => o.id === format) ?? formatOptions[0]}
          onChange={(o) => changeFormat(o.id as EvalImportFormat)}
        />
        <label
          className='cursor-pointer text-13 text-primary-11 hover:underline'
          htmlFor='eval-import-file'
        >
          {fileName ? t`Choose another file` : t`Choose a file`}
        </label>
        <input
          accept='.csv,.json,.txt,text/csv,application/json'
          className='sr-only'
          data-testid='eval-import-file'
          id='eval-import-file'
          type='file'
          onChange={(e) => void pickFile(e)}
        />
        {fileName ? (
          <span className='text-12 text-gray-10'>{fileName}</span>
        ) : null}
      </div>
      <InputTextarea
        label={t`Or paste the cases`}
        maxRows={12}
        minRows={4}
        value={content}
        autosize
        onChange={changeContent}
      />

      {error ? (
        <p
          className='text-12 text-red-11'
          data-testid='eval-import-error'
          role='alert'
        >
          {error}
        </p>
      ) : null}

      {checked ? (
        <div className='space-y-2' data-testid='eval-import-preview'>
          <p className='text-13 text-gray-12' data-testid='eval-import-counts'>
            {t`${wouldCreate} cases will be added. ${skipped} rows will be skipped.`}
          </p>
          {checked.problems.length ? (
            <ul
              aria-label={t`Rows that will be skipped`}
              className='space-y-0.5 rounded-md border border-orange-4 bg-orange-2 p-2 text-12 text-orange-12'
              data-testid='eval-import-problems'
            >
              {checked.problems.map((p) => (
                <ProblemLine key={`${p.row}-${p.message}`} {...p} />
              ))}
            </ul>
          ) : null}
          {checked.preview.length ? (
            <ul
              aria-label={t`Cases that will be added`}
              className='divide-y divide-gray-4 rounded-md border border-gray-4 bg-surface-primary'
            >
              {checked.preview.map((r) => (
                <li
                  className='flex flex-wrap items-center gap-2 p-2 text-12'
                  data-testid={`eval-import-row-${r.row}`}
                  key={r.row}
                >
                  <span className='font-medium text-gray-12'>{r.name}</span>
                  {r.important ? (
                    <Badge color='violet' label={t`Important`} />
                  ) : null}
                  <span className='flex-1 truncate text-gray-10'>
                    {r.inputs.message ? String(r.inputs.message) : ''}
                  </span>
                  <ExpectsText value={expectedText(r.expected)} />
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {done ? (
        <p
          className='rounded-md border border-green-4 bg-green-2 p-2 text-13 text-green-12'
          data-testid='eval-import-done'
          role='status'
        >
          {t`Added ${created} test cases. Skipped ${doneSkipped} rows.`}
        </p>
      ) : null}

      <div className='flex flex-wrap gap-2'>
        {checked ? (
          <Button
            color='primary'
            data-testid='eval-import-save'
            disabled={wouldCreate === 0}
            label={t`Import ${wouldCreate} cases`}
            loading={send.isPending}
            size='sm'
            onClick={() => send.mutate(false)}
          />
        ) : (
          <Button
            color='primary'
            data-testid='eval-import-check'
            disabled={!content.trim() || Boolean(done)}
            label={t`Check`}
            loading={send.isPending}
            size='sm'
            onClick={() => send.mutate(true)}
          />
        )}
        <Button
          color='gray'
          data-testid='eval-import-close'
          label={done ? t`Close` : t`Cancel`}
          size='sm'
          variant='outline'
          onClick={onDone}
        />
      </div>
    </div>
  )
}

function ExpectsText({ value }: { value: string }) {
  const { t } = useLingui()
  return (
    <span className='text-gray-11'>
      {value ? t`Expects: ${value}` : t`No expected decision`}
    </span>
  )
}

function ProblemLine({ message, row }: { message: string; row: number }) {
  const { t } = useLingui()
  return (
    <li data-testid={`eval-import-problem-${row}`}>
      {t`Row ${row}: ${message}`}
    </li>
  )
}
