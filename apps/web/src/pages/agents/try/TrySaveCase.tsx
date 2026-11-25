import { useLingui } from '@lingui/react/macro'
import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { agentTryApi, toTryError, type TryError } from '@/api/v6/agentTry'
import Button from '@/components/base/button/Button'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import {
  defaultCaseName,
  parseExpected,
} from '@/pages/workflows/utils/agentRunPanelModel'
import { expectedDraft, type TryTurn } from './tryItModel'

type Props = {
  session: string
  slug: string
  turn: TryTurn
}

/**
 * Save one turn as a test case. The input is the turn's message and fields
 * (the server copies them); the person corrects the expected answer.
 */
export default function TrySaveCase({ session, slug, turn }: Props) {
  const { t } = useLingui()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(() =>
    defaultCaseName({
      files: turn.fileNames,
      message: turn.input.message,
    }),
  )
  const [testSet, setTestSet] = useState('')
  const [important, setImportant] = useState(false)
  const [expected, setExpected] = useState(() => expectedDraft(turn.answer))
  const [saved, setSaved] = useState('')
  const [error, setError] = useState('')
  const parsed = parseExpected(expected)

  const save = useMutation({
    mutationFn: () =>
      agentTryApi.saveCase(slug, session, {
        expected: parsed.ok ? parsed.value : undefined,
        important,
        name: name.trim(),
        testSet: testSet.trim() || undefined,
        turn: turn.answer.turn,
      }),
    onError: (e) => {
      const err: TryError = toTryError(e)
      setError(
        err.code === 'case_exists'
          ? t`A test case with this name is already in the set. Choose another name.`
          : err.code === 'session_expired'
            ? t`This test session ended, so this answer can no longer be saved. Run it again and save the new answer.`
            : err.code === 'forbidden'
              ? t`You need permission to edit this agent to save test cases.`
              : t`The test case could not be saved.`,
      )
    },
    onSuccess: (r) => {
      setError('')
      const caseName = r.caseName
      const setName = r.testSet.name
      setSaved(t`Saved as "${caseName}" in the test set "${setName}".`)
    },
  })

  if (!open)
    return (
      <Button
        color='gray'
        data-testid='try-save-open'
        icon='lucide:bookmark-plus'
        label={t`Save as test case`}
        size='sm'
        variant='outline'
        onClick={() => setOpen(true)}
      />
    )

  return (
    <div
      className='space-y-2 rounded-lg border border-gray-4 p-3'
      data-testid='try-save-case'
    >
      <div className='text-13 font-medium text-gray-12'>{t`Save as test case`}</div>
      <p className='text-12 text-gray-10'>
        {t`Keeps this input and the answer you expect. If the agent got it wrong, correct the answer below: it becomes the right answer for this case.`}
      </p>
      {turn.fileNames.length ? (
        <p className='text-12 text-orange-11'>
          {t`Files are kept as references only. Evaluation skips this case until they are removed.`}
        </p>
      ) : null}
      <InputText label={t`Name`} value={name} onChange={setName} />
      <InputText
        description={t`Leave empty for "Saved from Try it".`}
        label={t`Test set`}
        value={testSet}
        onChange={setTestSet}
      />
      <InputTextarea
        label={t`Expected answer`}
        minRows={5}
        value={expected}
        autosize
        onChange={setExpected}
      />
      {!parsed.ok ? (
        <p className='text-12 text-red-11' data-testid='try-expected-invalid'>
          {t`The expected answer must be written as an object, like the agent's answer above.`}
        </p>
      ) : null}
      <InputCheckbox
        checked={important}
        label={t`Important case (it must always be right)`}
        onChange={setImportant}
      />
      {error ? (
        <p className='text-12 text-red-11' role='alert'>
          {error}
        </p>
      ) : null}
      {saved ? (
        <p className='text-12 text-green-11' data-testid='try-case-saved'>
          {saved}
        </p>
      ) : null}
      <div className='flex gap-2'>
        <Button
          color='primary'
          data-testid='try-save-submit'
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
