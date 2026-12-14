import { useLingui } from '@lingui/react/macro'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import {
  checkNewVersion,
  lifecycleErrorText,
  type NewVersionCheck,
  saveNewVersion,
} from '@/api/v6/agentLifecycle'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import showToast from '@/components/base/toast/showToast'
import { agentHistoryKey } from '@/pages/workflows/hooks/useAgentDraftEditor'
import { useAgentDetail } from '../AgentDetailContext'

const isDefinitionFile = (f: File) => /\.(ya?ml|json)$/i.test(f.name)

interface Props {
  onClose: () => void
}

/**
 * "Import a new version": a YAML/JSON definition saved as this agent's next
 * version. The agent keeps its id, name, tables, rule sets and history. It is
 * checked first (nothing stored), then saved like any other edit: live at once,
 * or a draft when the tenant asks for an evaluation first.
 */
export default function ImportNewVersion({ onClose }: Props) {
  const { t } = useLingui()
  const client = useQueryClient()
  const { session, slug } = useAgentDetail()
  const fileInput = useRef<HTMLInputElement>(null)
  const [text, setText] = useState('')
  const [fileName, setFileName] = useState('')
  const [result, setResult] = useState<NewVersionCheck | null>(null)
  const [error, setError] = useState('')
  const etag = session.editor.server?.etag
  const dirty = session.editor.dirty

  const onText = (v: string) => {
    setText(v)
    setResult(null)
  }
  const onFile = async (file?: File) => {
    if (!file) return
    if (!isDefinitionFile(file)) {
      setError(t`Choose a .yaml, .yml or .json file.`)
      return
    }
    setError('')
    setFileName(file.name)
    onText(await file.text())
  }

  const check = useMutation({
    mutationFn: () => checkNewVersion(slug, text),
    onError: (e) =>
      setError(
        lifecycleErrorText(
          e,
          t`We could not check the file. Nothing was changed.`,
        ),
      ),
    onMutate: () => setError(''),
    onSuccess: setResult,
  })
  const save = useMutation({
    mutationFn: () => saveNewVersion(slug, text, etag ?? ''),
    onError: (e) =>
      setError(
        lifecycleErrorText(e, t`The new version was not saved. Try again.`),
      ),
    onMutate: () => setError(''),
    onSuccess: async ({ live }) => {
      showToast({
        message: live
          ? t`The new version is live.`
          : t`Saved as a draft. Publish it to make it live.`,
        variant: 'success',
      })
      await session.editor.reload()
      await Promise.all([
        client.invalidateQueries({ queryKey: agentHistoryKey(slug) }),
        client.invalidateQueries({ queryKey: ['agents-overview'] }),
      ])
      onClose()
    },
  })

  const changeLines = (
    label: string,
    c: { added: string[]; removed: string[] },
  ): string[] => {
    const added = c.added.join(', ')
    const removed = c.removed.join(', ')
    return [
      ...(added ? [t`${label} added: ${added}`] : []),
      ...(removed ? [t`${label} removed: ${removed}`] : []),
    ]
  }
  const changes = result?.changes
  const lines = changes
    ? [
        ...changeLines(t`Tools`, changes.tools),
        ...changeLines(t`Tables`, changes.tables),
        ...changeLines(t`Rule sets`, changes.ruleSets),
        ...changeLines(t`Skills`, changes.skills),
        ...(changes.instructionsChanged ? [t`The instructions change.`] : []),
      ]
    : []

  return (
    <div className='space-y-3' data-testid='agent-import-version'>
      <p className='text-12 text-gray-11'>
        {t`Upload or paste a definition (YAML or JSON), for example one exported from another agent. It becomes this agent's next version. The agent keeps its name, tables, rule sets and history.`}
      </p>
      <div className='flex flex-wrap items-center gap-2'>
        <Button
          color='gray'
          icon='lucide:file-up'
          label={t`Choose a file`}
          size='sm'
          variant='outline'
          onClick={() => fileInput.current?.click()}
        />
        {fileName ? (
          <span className='text-12 text-gray-12'>{fileName}</span>
        ) : null}
        <input
          accept='.yaml,.yml,.json'
          className='hidden'
          data-testid='agent-import-version-file'
          ref={fileInput}
          type='file'
          onChange={(e) => void onFile(e.target.files?.[0])}
        />
      </div>
      <InputTextarea
        classNames={{ input: 'font-mono text-12' }}
        label={t`Definition (YAML or JSON)`}
        maxRows={14}
        minRows={6}
        value={text}
        autosize
        onChange={onText}
      />

      {dirty ? (
        <Alert
          text={t`Save or undo your open edits first. Importing replaces the whole definition.`}
          variant='red'
        />
      ) : null}
      {error ? <Alert text={error} variant='red' /> : null}

      {result ? (
        <div className='space-y-2'>
          <Alert
            variant={result.ok ? 'green' : 'red'}
            text={
              !result.ok
                ? t`This file has problems. Nothing was changed.`
                : changes && !changes.changed
                  ? t`This file is the same as the current version.`
                  : t`Ready to save.`
            }
          />
          {result.issues.length + result.warnings.length + lines.length > 0 ? (
            <ul className='space-y-1 rounded-md border border-gray-3 bg-surface p-3'>
              {result.issues.map((m) => (
                <Line
                  icon='lucide:circle-x'
                  key={`e-${m}`}
                  text={m}
                  tone='text-red-9'
                />
              ))}
              {result.warnings.map((m) => (
                <Line
                  icon='lucide:triangle-alert'
                  key={`w-${m}`}
                  text={m}
                  tone='text-orange-9'
                />
              ))}
              {lines.map((m) => (
                <Line
                  icon='lucide:dot'
                  key={`c-${m}`}
                  text={m}
                  tone='text-gray-10'
                />
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <div className='flex flex-wrap justify-end gap-2'>
        <Button
          color='gray'
          label={t`Cancel`}
          size='sm'
          variant='outline'
          onClick={onClose}
        />
        {result?.ok && changes?.changed ? (
          <Button
            disabled={dirty || !etag}
            label={t`Save as the new version`}
            loading={save.isPending}
            size='sm'
            onClick={() => save.mutate()}
          />
        ) : (
          <Button
            disabled={!text.trim()}
            label={t`Check`}
            loading={check.isPending}
            size='sm'
            onClick={() => check.mutate()}
          />
        )}
      </div>
    </div>
  )
}

const Line = ({
  icon,
  text,
  tone,
}: {
  icon: string
  text: string
  tone: string
}) => (
  <li className='flex gap-2 text-12 text-gray-12'>
    <Icon className={`mt-0.5 size-3.5 shrink-0 ${tone}`} name={icon} />
    {text}
  </li>
)
