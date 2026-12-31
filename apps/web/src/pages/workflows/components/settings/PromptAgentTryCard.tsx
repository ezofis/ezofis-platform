import { useLingui } from '@lingui/react/macro'
import { useRef, useState } from 'react'
import {
  type PromptAgentTryResult,
  tryPromptAgent,
} from '@/api/v6/promptAgentPrompts'
import Button from '@/components/base/button/Button'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import type {
  PromptAgentSample,
  PromptAgentSettings,
} from '../../utils/promptAgentNode'
import PanelCard from '../panel-shell/PanelCard'
import StepTag from '../panel-shell/StepTag'
import { messageOf } from './promptAgentPromptFile'

const ACCEPT = '.pdf,.png,.jpg,.jpeg,.tif,.tiff,.bmp,.webp'

/** "Label: value" lines as form fields. */
const formFieldsOf = (lines: string) =>
  lines.split('\n').flatMap((line) => {
    const at = line.indexOf(':')
    const label = line.slice(0, at).trim()
    const value = line.slice(at + 1).trim()
    return at > 0 && label && value ? [{ label, value }] : []
  })

/** "Try it": runs the step as it is on screen on a sample file, before the workflow is saved or published. */
export default function PromptAgentTryCard({
  ready,
  workflowId,
  settings,
}: {
  /** The prompt is on the step and its answer format is known. */
  ready: boolean
  settings: PromptAgentSettings
  workflowId: string
}) {
  const { t } = useLingui()
  const fileRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<null | string>(null)
  // Kept with the settings it ran with: an answer of an older prompt must not look like the current one's.
  const [run, setRun] = useState<{
    key: string
    result: PromptAgentTryResult
  } | null>(null)
  const [formLines, setFormLines] = useState('')
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const { format, model, prompt, reads } = settings
  const formFields = reads?.form ? formFieldsOf(formLines) : []
  const withEmail = Boolean(reads?.email && (subject.trim() || body.trim()))
  const sample: PromptAgentSample = {
    ...(formFields.length && { form_fields: formFields }),
    ...(withEmail && { email: { body, subject } }),
  }
  const hasInput = Boolean(file) || formFields.length > 0 || withEmail
  const key = JSON.stringify([prompt, format, model, reads, sample])

  const start = async () => {
    setRunning(true)
    setError(null)
    setRun(null)
    try {
      setRun({
        key,
        result: await tryPromptAgent(
          workflowId,
          { format, model, prompt, reads, sample },
          file,
        ),
      })
    } catch (e) {
      setError(messageOf(e, t`The test run failed.`))
    } finally {
      setRunning(false)
    }
  }

  const result = run?.result
  const succeeded = result?.status === 'SUCCEEDED'
  const seconds = ((result?.ms ?? 0) / 1000).toFixed(1)
  const answer =
    result?.json == null ? result?.text : JSON.stringify(result.json, null, 2)

  return (
    <PanelCard
      description={t`Runs the prompt on a sample file. It uses AI, but creates no request and saves nothing.`}
      title={t`Try it`}
    >
      <input
        accept={ACCEPT}
        aria-label={t`Sample file`}
        className='hidden'
        ref={fileRef}
        type='file'
        onChange={(e) => {
          const picked = e.target.files?.[0]
          e.target.value = ''
          if (!picked) return
          setFile(picked)
          setRun(null)
          setError(null)
        }}
      />
      <div className='flex items-center gap-2'>
        <Button
          color='gray'
          disabled={running}
          label={file ? t`Change file` : t`Choose file`}
          size='sm'
          variant='outline'
          onClick={() => fileRef.current?.click()}
        />
        <span className='min-w-0 flex-1 truncate text-12 text-wf-muted'>
          {file ? file.name : t`PDF or image`}
        </span>
        <Button
          disabled={!ready || !hasInput}
          label={t`Run test`}
          loading={running}
          size='sm'
          onClick={() => void start()}
        />
      </div>
      {reads?.form ? (
        <InputTextarea
          label={t`Sample form fields`}
          minRows={2}
          placeholder={t`One per line, such as Amount: 250`}
          value={formLines}
          autosize
          onChange={setFormLines}
        />
      ) : null}
      {reads?.email ? (
        <>
          <InputText
            label={t`Sample email subject`}
            value={subject}
            onChange={setSubject}
          />
          <InputTextarea
            label={t`Sample email body`}
            minRows={2}
            value={body}
            autosize
            onChange={setBody}
          />
        </>
      ) : null}
      {!ready ? (
        <p className='text-12 text-wf-muted'>
          {t`Save the prompt and set the answer format first.`}
        </p>
      ) : null}
      {error ? (
        <p
          className='rounded-lg bg-wf-error-bg px-3 py-2 text-12 text-wf-error'
          role='alert'
        >
          {error}
        </p>
      ) : null}
      {result ? (
        <div className='flex flex-col gap-2' data-testid='prompt-agent-try'>
          <div className='flex items-center gap-2 text-12 text-wf-muted'>
            <StepTag color={succeeded ? 'success' : 'error'}>
              {succeeded ? t`Success route` : t`Failure route`}
            </StepTag>
            {t`${seconds} seconds`}
          </div>
          {run.key !== key ? (
            <p className='rounded-lg bg-wf-warning-bg px-3 py-2 text-12 text-wf-warning'>
              {t`The step changed after this test. Run it again.`}
            </p>
          ) : null}
          {result.error ? (
            <p className='text-12 text-wf-error'>{result.error}</p>
          ) : null}
          {answer ? (
            <pre className='max-h-[320px] overflow-auto rounded-[10px] border border-wf-line bg-wf-surface px-3 py-2.5 font-mono text-12 whitespace-pre-wrap text-wf-ink'>
              {answer}
            </pre>
          ) : null}
        </div>
      ) : null}
    </PanelCard>
  )
}
