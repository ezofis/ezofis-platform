import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import {
  getPromptAgentPrompt,
  improvePromptAgentPrompt,
  type PromptAgentStep,
  readPromptAgentPromptFile,
  savePromptAgentPrompt,
} from '@/api/v6/promptAgentPrompts'
import Button from '@/components/base/button/Button'
import InputText from '@/components/base/inputs/InputText'
import showToast from '@/components/base/toast/showToast'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import { estimateTokens } from '../../utils/agentDraftModel'
import PanelCard from '../panel-shell/PanelCard'
import StepTag from '../panel-shell/StepTag'
import AgentLongText from './common/AgentLongText'
import AgentTextDiff from './common/AgentTextDiff'

/** Read in the browser; every other type is read by the server (Word, PDF, images with OCR). */
const PLAIN_TEXT = /\.(txt|md|markdown|mdc|json|csv|xml|ya?ml|prompt)$/i
const ACCEPT =
  '.txt,.md,.markdown,.json,.csv,.xml,.yaml,.yml,.docx,.pdf,.png,.jpg,.jpeg,.tif,.tiff,.bmp,.webp'

const messageOf = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback

/**
 * The prompt of a Prompt agent step, laid out like the Agent Builder's
 * Instructions card. It can be typed or pasted, read from a file, or changed
 * by EZOFIS AI; it is stored in the prompt table only when Save prompt is used.
 */
export default function PromptAgentPromptCard({
  step,
  workflowId,
}: {
  step: PromptAgentStep
  /** The saved workflow's id; null while the workflow is new. */
  workflowId: string | null
}) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const fileRef = useRef<HTMLInputElement>(null)

  const promptQuery = useQuery({
    enabled: Boolean(workflowId),
    queryKey: ['prompt-agent-prompt', workflowId, step],
    staleTime: 0,
    queryFn: () => getPromptAgentPrompt(String(workflowId), step),
  })
  const savedPrompt = promptQuery.data?.prompt ?? ''
  const [draft, setDraft] = useState('')
  useEffect(() => {
    setDraft(savedPrompt)
  }, [savedPrompt])
  const changed = draft !== savedPrompt

  const [editing, setEditing] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [reading, setReading] = useState(false)
  const [ask, setAsk] = useState('')
  const [asking, setAsking] = useState(false)
  const [proposal, setProposal] = useState<string | null>(null)

  const savePrompt = async () => {
    if (!workflowId) return
    setSaving(true)
    try {
      await savePromptAgentPrompt(workflowId, step, draft)
      await queryClient.invalidateQueries({
        queryKey: ['prompt-agent-prompt', workflowId, step],
      })
      setEditing(null)
      showToast({ message: t`Prompt saved.`, variant: 'success' })
    } catch (error) {
      showToast({
        message: messageOf(error, t`Could not save the prompt.`),
        variant: 'error',
      })
    } finally {
      setSaving(false)
    }
  }

  const readFile = async (file: File | undefined) => {
    if (fileRef.current) fileRef.current.value = ''
    if (!file || !workflowId) return
    setReading(true)
    try {
      const text = PLAIN_TEXT.test(file.name)
        ? await file.text()
        : await readPromptAgentPromptFile(workflowId, step, file)
      if (!text.trim()) throw new Error(t`No text was found in the file.`)
      setDraft(text.trim())
      setProposal(null)
      setEditing((current) => current ?? draft)
      const fileName = file.name
      showToast({
        message: t`Text taken from ${fileName}. Check it, then Save prompt.`,
        variant: 'success',
      })
    } catch (error) {
      showToast({
        message: messageOf(error, t`Could not read the file.`),
        variant: 'error',
      })
    } finally {
      setReading(false)
    }
  }

  const askAi = async () => {
    if (!workflowId || !ask.trim()) return
    setAsking(true)
    try {
      setProposal(
        await improvePromptAgentPrompt(workflowId, step, draft, ask.trim()),
      )
    } catch (error) {
      showToast({
        message: messageOf(error, t`EZOFIS AI could not change the prompt.`),
        variant: 'error',
      })
    } finally {
      setAsking(false)
    }
  }

  if (!workflowId) {
    return (
      <PanelCard title={t`Prompt`}>
        <p className='text-12 text-wf-muted'>
          {t`Save the workflow first, then add the prompt here.`}
        </p>
      </PanelCard>
    )
  }

  const tokens = estimateTokens(draft)
  const chars = draft.length
  let status = t`Saved`
  if (promptQuery.isLoading) status = t`Loading...`
  else if (changed) status = t`Not saved yet`
  else if (!savedPrompt) status = t`No prompt saved yet`

  return (
    <div className='flex flex-col gap-4' data-testid='prompt-agent-prompt'>
      <PanelCard
        hint={t`The instructions this step sends to the model, followed by the text of the request's file. They apply to this workflow only.`}
        title={t`Prompt`}
        action={
          <div className='flex items-center gap-1.5'>
            {changed ? <StepTag color='brand'>{t`Not saved`}</StepTag> : null}
            <Button
              color='gray'
              disabled={promptQuery.isLoading || reading}
              label={reading ? t`Reading...` : t`Upload file`}
              leftSection={undefined}
              size='sm'
              variant='outline'
              onClick={() => fileRef.current?.click()}
            />
            {editing === null ? (
              <Button
                color='gray'
                disabled={promptQuery.isLoading}
                label={t`Edit`}
                size='sm'
                variant='outline'
                onClick={() => setEditing(draft)}
              />
            ) : null}
            <input
              accept={ACCEPT}
              className='hidden'
              data-testid='prompt-agent-prompt-file'
              ref={fileRef}
              type='file'
              onChange={(e) => void readFile(e.target.files?.[0])}
            />
          </div>
        }
      >
        {promptQuery.isError ? (
          <p
            className='rounded-lg bg-wf-error-bg px-3 py-2 text-12 text-wf-error'
            role='alert'
          >
            {messageOf(promptQuery.error, t`Could not load the prompt.`)}
          </p>
        ) : null}

        {editing === null ? (
          <div className='max-h-[168px] overflow-auto rounded-[10px] border border-wf-line bg-wf-surface px-3 py-2.5 font-mono text-12 leading-relaxed whitespace-pre-wrap text-wf-ink'>
            {draft.trim() ? (
              draft
            ) : (
              <span className='font-sans text-wf-muted'>
                {promptQuery.isLoading
                  ? t`Loading...`
                  : t`No prompt yet. Click Edit to write or paste one, upload a file, or ask EZOFIS AI below.`}
              </span>
            )}
          </div>
        ) : (
          <div className='flex flex-col gap-2'>
            <AgentLongText
              aria-label={t`Prompt`}
              maxRows={24}
              minRows={8}
              resize='vertical'
              title={t`Prompt`}
              value={draft}
              autosize
              onChange={setDraft}
            />
            <div className='flex items-center justify-end gap-2'>
              <Button
                color='gray'
                label={t`Cancel`}
                size='sm'
                variant='ghost'
                onClick={() => {
                  setDraft(editing)
                  setEditing(null)
                }}
              />
              <Button
                label={t`Done`}
                size='sm'
                onClick={() => setEditing(null)}
              />
            </div>
          </div>
        )}

        <div className='flex flex-col gap-2 rounded-[10px] border border-wf-brand/30 bg-wf-brand-tint p-2.5'>
          <div className='flex items-center gap-1.5 text-12 font-semibold text-wf-brand-deep'>
            <AiBrandIcon className='size-3.5' />
            {t`Ask EZOFIS AI to change the prompt`}
          </div>
          <div className='flex items-center gap-2'>
            <div className='min-w-0 flex-1'>
              <InputText
                aria-label={t`What should EZOFIS AI change?`}
                disabled={asking}
                placeholder={t`e.g. "Treat delivery notes as BOL"`}
                value={ask}
                onChange={setAsk}
                onKeyDown={(e: { key: string }) => {
                  if (e.key === 'Enter') void askAi()
                }}
              />
            </div>
            <Button
              disabled={!ask.trim() || asking}
              label={asking ? t`Working...` : t`Ask`}
              size='sm'
              onClick={() => void askAi()}
            />
          </div>
        </div>

        {proposal !== null ? (
          <div className='flex flex-col gap-2' data-testid='prompt-agent-diff'>
            <span className='text-12 font-semibold text-wf-label'>
              {t`Suggested changes`}
            </span>
            <AgentTextDiff after={proposal} before={draft} />
            <div className='flex gap-2'>
              <Button
                label={t`Accept`}
                size='sm'
                onClick={() => {
                  setDraft(proposal)
                  setProposal(null)
                  setAsk('')
                }}
              />
              <Button
                color='gray'
                label={t`Reject`}
                size='sm'
                variant='outline'
                onClick={() => setProposal(null)}
              />
            </div>
          </div>
        ) : null}

        <div className='flex items-center gap-2 border-t border-wf-line pt-3'>
          <span className='flex-1 text-12 text-wf-muted'>
            {status} · {t`About ${tokens} tokens, ${chars} characters`}
          </span>
          {changed ? (
            <Button
              color='gray'
              label={t`Discard`}
              size='sm'
              variant='ghost'
              onClick={() => {
                setDraft(savedPrompt)
                setEditing(null)
                setProposal(null)
              }}
            />
          ) : null}
          <Button
            disabled={!changed || !draft.trim()}
            label={t`Save prompt`}
            loading={saving}
            size='sm'
            onClick={() => void savePrompt()}
          />
        </div>
      </PanelCard>
    </div>
  )
}
