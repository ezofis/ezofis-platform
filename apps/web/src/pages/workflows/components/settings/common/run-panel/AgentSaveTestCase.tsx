import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { agentRunPanelApi } from '@/api/v6/agentRunPanel'
import Button from '@/components/base/button/Button'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import { type RunInput, runPanelKeys } from '../../../../hooks/useAgentRunPanel'
import {
  caseInputs,
  defaultCaseName,
  parseExpected,
} from '../../../../utils/agentRunPanelModel'

type Props = {
  input: RunInput
  /** The agent's answer; the builder edits it into the expected output. */
  output: null | Record<string, unknown>
  slug: string
}

/** Save what was just run, with an expected answer the builder can correct, as a test case in one of the agent's test sets. */
export default function AgentSaveTestCase({ input, output, slug }: Props) {
  const { t } = useLingui()
  const client = useQueryClient()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(() =>
    defaultCaseName({
      files: input.files.map((f) => f.name),
      message: input.message,
      ticket: Boolean(input.ticket),
    }),
  )
  const [setTitle, setSetTitle] = useState('')
  const [expected, setExpected] = useState(() =>
    JSON.stringify(output ?? {}, null, 2),
  )
  const [saved, setSaved] = useState<null | string>(null)
  const [error, setError] = useState('')
  const sets = useQuery({
    enabled: open,
    queryKey: runPanelKeys.testSets(slug),
    queryFn: () => agentRunPanelApi.getTestSets(slug),
  })
  const parsed = parseExpected(expected)

  const save = useMutation({
    mutationFn: () =>
      agentRunPanelApi.saveTestCase(slug, {
        expected: parsed.ok ? parsed.value : undefined,
        inputs: caseInputs(input),
        name: name.trim(),
        testSet: setTitle.trim() || undefined,
      }),
    onError: (e) => {
      const body = (
        e as {
          response?: { data?: { detail?: { error?: string } | string } }
        }
      )?.response?.data
      const exists =
        typeof body?.detail === 'object' && body.detail?.error === 'case_exists'
      setError(
        exists
          ? t`A test case with this name is already in the set. Choose another name.`
          : t`The test case could not be saved.`,
      )
    },
    onSuccess: (r) => {
      setError('')
      const { caseName, testSet } = r
      setSaved(t`Saved as "${caseName}" in the test set "${testSet}".`)
      void client.invalidateQueries({ queryKey: runPanelKeys.testSets(slug) })
    },
  })

  if (!open)
    return (
      <Button
        color='gray'
        data-testid='save-case-open'
        icon='lucide:bookmark-plus'
        label={t`Save as test case`}
        size='sm'
        variant='outline'
        onClick={() => setOpen(true)}
      />
    )

  const existing = (sets.data ?? [])
    .map((s) => `${s.name} (${s.caseCount})`)
    .join(', ')
  return (
    <div
      className='space-y-2 rounded-lg border border-gray-4 p-2.5'
      data-testid='save-case'
    >
      <div className='text-12 font-medium text-gray-12'>{t`Save as test case`}</div>
      <p className='text-11 text-gray-9'>
        {t`Keeps what you just ran and the answer you expect. Correct the answer below if the agent got it wrong; it becomes the right answer for this case.`}
      </p>
      <InputText label={t`Name`} value={name} onChange={setName} />
      <InputText
        label={t`Test set`}
        value={setTitle}
        description={
          existing
            ? t`Existing sets: ${existing}. Leave empty for the default set.`
            : t`Leave empty for the default set.`
        }
        onChange={setSetTitle}
      />
      <InputTextarea
        label={t`Expected answer (JSON)`}
        minRows={6}
        value={expected}
        autosize
        onChange={setExpected}
      />
      {!parsed.ok ? (
        <p className='text-11 text-red-11' data-testid='expected-invalid'>
          {t`The expected answer must be a JSON object.`}
        </p>
      ) : null}
      {error ? <p className='text-11 text-red-11'>{error}</p> : null}
      {saved ? (
        <p className='text-11 text-green-11' data-testid='case-saved'>
          {saved}
        </p>
      ) : null}
      <div className='flex gap-2'>
        <Button
          color='primary'
          data-testid='save-case-submit'
          disabled={!name.trim() || !parsed.ok || Boolean(saved)}
          label={t`Save`}
          loading={save.isPending}
          size='sm'
          onClick={() => save.mutate()}
        />
        <Button
          color='gray'
          label={saved ? t`Close` : t`Cancel`}
          size='sm'
          variant='outline'
          onClick={() => setOpen(false)}
        />
      </div>
    </div>
  )
}
