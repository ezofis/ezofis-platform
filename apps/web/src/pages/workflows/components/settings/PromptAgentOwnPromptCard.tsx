import { useLingui } from '@lingui/react/macro'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  getPromptAgentFormat,
  improvePromptAgentPrompt,
  readPromptAgentPromptFile,
} from '@/api/v6/promptAgentPrompts'
import Button from '@/components/base/button/Button'
import showToast from '@/components/base/toast/showToast'
import {
  keepCorrections,
  type PromptAgentSettings,
} from '../../utils/promptAgentNode'
import useStepAiOverride from '../ask-ai/stepAiOverride'
import PanelCard from '../panel-shell/PanelCard'
import StepTag from '../panel-shell/StepTag'
import AgentLongText from './common/AgentLongText'
import AgentTextDiff from './common/AgentTextDiff'
import {
  PROMPT_AGENT_EXAMPLES,
  type PromptAgentExampleId,
} from './promptAgentExamples'
import PromptAgentExamplesMenu from './PromptAgentExamplesMenu'
import PromptAgentFormatCard from './PromptAgentFormatCard'
import PromptAgentModelCard from './PromptAgentModelCard'
import { ACCEPT, messageOf, PLAIN_TEXT } from './promptAgentPromptFile'
import PromptAgentReadsCard from './PromptAgentReadsCard'
import PromptAgentTryCard from './PromptAgentTryCard'

/** Reading and changing a prompt that is kept on the step needs no saved workflow. */
const NEW_WORKFLOW = '00000000-0000-0000-0000-000000000000'
const MAX_PROMPT_CHARS = 60_000

/**
 * The prompt of a Prompt agent step that keeps it on the step. Save prompt puts it on the step and works out the answer
 * format, which the user checks below it. Both are saved with the workflow and copied with it.
 */
export default function PromptAgentOwnPromptCard({
  nodeId,
  workflowId,
  settings,
  onChange,
}: {
  nodeId: string
  settings: PromptAgentSettings
  workflowId: string | null
  onChange: (next: Partial<PromptAgentSettings>) => void
}) {
  const { t } = useLingui()
  const fileRef = useRef<HTMLInputElement>(null)
  const saved = settings.prompt ?? ''
  const [draft, setDraft] = useState(saved)
  const [busy, setBusy] = useState<'format' | 'read' | null>(null)
  const [proposal, setProposal] = useState<null | string>(null)
  const id = workflowId ?? NEW_WORKFLOW
  const changed = draft.trim() !== saved
  const tooLong = draft.length > MAX_PROMPT_CHARS

  const fail = (error: unknown, fallback: string) =>
    showToast({ message: messageOf(error, fallback), variant: 'error' })

  const savePrompt = async () => {
    const prompt = draft.trim()
    const before = settings.format
    setBusy('format')
    // The old format does not belong to the new prompt, so it is cleared until the new one is known.
    onChange({ format: undefined, prompt })
    setDraft(prompt)
    try {
      const format = await getPromptAgentFormat(id, prompt)
      onChange({ format: keepCorrections(format, before) })
      showToast({
        message: t`Check the answer format below, then save the workflow.`,
        variant: 'success',
      })
    } catch (error) {
      fail(error, t`The answer format could not be worked out.`)
    } finally {
      setBusy(null)
    }
  }

  const readFile = async (file: File | undefined) => {
    if (fileRef.current) fileRef.current.value = ''
    if (!file) return
    setBusy('read')
    try {
      const text = PLAIN_TEXT.test(file.name)
        ? await file.text()
        : await readPromptAgentPromptFile(id, 'own', file)
      if (!text.trim()) throw new Error(t`No text was found in the file.`)
      setDraft(text.trim())
      setProposal(null)
    } catch (error) {
      fail(error, t`Could not read the file.`)
    } finally {
      setBusy(null)
    }
  }

  const pickExample = (example: PromptAgentExampleId) => {
    const { needsEmail, prompt } = PROMPT_AGENT_EXAMPLES[example]
    setDraft(prompt)
    setProposal(null)
    if (!needsEmail || settings.reads?.email) return
    onChange({ reads: { ...settings.reads, email: true } })
    showToast({
      message: t`This prompt needs the email, so reading it is turned on below.`,
      variant: 'success',
    })
  }

  // The panel's "Ask AI to change this step" box rewrites the prompt; the change shows below as a diff.
  const draftRef = useRef(draft)
  draftRef.current = draft
  const askAi = useCallback(
    async (request: string) => {
      try {
        setProposal(
          await improvePromptAgentPrompt(id, 'own', draftRef.current, request),
        )
      } catch (error) {
        showToast({
          message: messageOf(error, t`EZOFIS AI could not change the prompt.`),
          variant: 'error',
        })
      }
    },
    [id, t],
  )
  const setOverride = useStepAiOverride((s) => s.set)
  useEffect(() => {
    setOverride(nodeId, askAi)
    return () => setOverride(nodeId)
  }, [askAi, nodeId, setOverride])

  return (
    <div className='flex flex-col gap-4' data-testid='prompt-agent-own-prompt'>
      <PanelCard
        hint={t`The step runs only this prompt, on what is chosen under What the prompt reads.`}
        title={t`Prompt`}
        action={
          <div className='flex items-center gap-1.5'>
            {changed ? <StepTag color='brand'>{t`Not saved`}</StepTag> : null}
            <PromptAgentExamplesMenu
              disabled={busy !== null}
              replaces={Boolean(draft.trim())}
              onPick={pickExample}
            />
            <Button
              color='gray'
              disabled={busy !== null}
              label={busy === 'read' ? t`Reading...` : t`Upload file`}
              size='sm'
              variant='outline'
              onClick={() => fileRef.current?.click()}
            />
            <input
              accept={ACCEPT}
              aria-label={t`Prompt file`}
              className='hidden'
              ref={fileRef}
              type='file'
              onChange={(e) => void readFile(e.target.files?.[0])}
            />
          </div>
        }
      >
        <AgentLongText
          aria-label={t`Prompt`}
          disabled={busy !== null}
          maxRows={24}
          minRows={8}
          placeholder={t`e.g. Read the supplier name, the invoice number and the total. The invoice number must be there.`}
          resize='vertical'
          title={t`Prompt`}
          value={draft}
          autosize
          onChange={setDraft}
        />
        {tooLong ? (
          <p className='text-12 text-wf-error'>{t`The prompt is too long.`}</p>
        ) : null}

        {proposal !== null ? (
          <div className='flex flex-col gap-2'>
            <span className='text-12 font-semibold text-wf-label'>
              {t`EZOFIS AI suggests these changes`}
            </span>
            <AgentTextDiff after={proposal} before={draft} />
            <div className='flex gap-2'>
              <Button
                label={t`Accept`}
                size='sm'
                onClick={() => {
                  setDraft(proposal)
                  setProposal(null)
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

        <div className='flex items-center justify-end gap-2 border-t border-wf-line pt-3'>
          {changed && busy === null ? (
            <Button
              color='gray'
              label={t`Discard`}
              size='sm'
              variant='ghost'
              onClick={() => setDraft(saved)}
            />
          ) : null}
          <Button
            loading={busy === 'format'}
            size='sm'
            disabled={
              !draft.trim() || tooLong || (!changed && Boolean(settings.format))
            }
            label={
              !changed && saved && !settings.format
                ? t`Work out the format`
                : t`Save prompt`
            }
            onClick={() => void savePrompt()}
          />
        </div>
      </PanelCard>

      {settings.format ? (
        <PromptAgentFormatCard
          format={settings.format}
          onChange={(format) => onChange({ format })}
        />
      ) : null}
      <PromptAgentReadsCard
        reads={settings.reads}
        onChange={(reads) => onChange({ reads })}
      />
      <PromptAgentModelCard
        model={settings.model}
        onChange={(model) => onChange({ model })}
      />
      <PromptAgentTryCard
        ready={Boolean(saved && settings.format) && !changed && busy === null}
        workflowId={id}
        settings={settings}
      />
    </div>
  )
}
