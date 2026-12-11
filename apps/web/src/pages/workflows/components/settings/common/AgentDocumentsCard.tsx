import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  agentDataApi,
  DOCUMENT_TYPES,
  type DocumentItem,
  type DocumentNotice,
  DocumentUploadError,
} from '@/api/v6/agentData'
import Button from '@/components/base/button/Button'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import { agentBuilderKeys } from '@/pages/workflows/hooks/useAgentBuilder'
import { agentDraftKey } from '@/pages/workflows/hooks/useAgentDraftEditor'
import { AgentEmpty } from './AgentStates'
import SettingCard from './SettingCard'

const POLL_MS = 3000

interface Props {
  disabled: boolean
  documents: DocumentItem[] | undefined
  slug: string
  /** Reload the list. */
  onChanged: () => Promise<void> | void
}

/** The files the agent reads: upload, see what is being read, what is in use and what could not be read. */
export default function AgentDocumentsCard({
  disabled,
  documents,
  slug,
  onChanged,
}: Props) {
  const { t } = useLingui()
  const client = useQueryClient()
  const fileRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [problems, setProblems] = useState<string[]>([])
  const [removing, setRemoving] = useState<null | string>(null)
  const processing = Boolean(
    documents?.some((d) => d.newest.state === 'processing'),
  )
  const wasProcessing = useRef(false)

  // A document that was read changes the agent itself (its documents and tools).
  const refreshAgent = useCallback(() => {
    for (const queryKey of [
      ['agents-overview'],
      agentDraftKey(slug),
      agentBuilderKeys.versions(slug),
    ])
      void client.invalidateQueries({ queryKey })
  }, [client, slug])

  useEffect(() => {
    if (wasProcessing.current && !processing) refreshAgent()
    wasProcessing.current = processing
    if (!processing) return
    const timer = setInterval(() => void onChanged(), POLL_MS)
    return () => clearInterval(timer)
  }, [processing, onChanged, refreshAgent])

  const upload = async (files: FileList | null) => {
    const list = Array.from(files ?? [])
    if (fileRef.current) fileRef.current.value = ''
    if (!list.length) return
    setProblems([])
    setUploading(true)
    const failed: string[] = []
    for (const file of list) {
      try {
        await agentDataApi.uploadDocument(slug, file)
      } catch (e) {
        const problem = e instanceof DocumentUploadError ? e.problem : 'failed'
        const name = file.name
        failed.push(
          problem === 'too_large'
            ? t`${name} is larger than 50 MB.`
            : problem === 'unsupported'
              ? t`${name} is not a file type the agent can read.`
              : problem === 'busy'
                ? t`${name} is still being read. Upload it again when it is done.`
                : problem === 'name_exists'
                  ? t`${name} has the same name as a table or rule set. Rename the file and upload it again.`
                  : t`${name} could not be uploaded.`,
        )
      }
    }
    setProblems(failed)
    setUploading(false)
    await onChanged()
  }

  const act = async (run: () => Promise<unknown>, failure: string) => {
    setProblems([])
    try {
      await run()
      refreshAgent()
    } catch {
      setProblems([failure])
    }
    await onChanged()
  }

  const stateLabel = (d: DocumentItem) =>
    d.newest.state === 'failed'
      ? t`last upload failed`
      : d.newest.state === 'processing'
        ? t`processing`
        : d.newest.state === 'draft'
          ? t`draft waiting`
          : d.declared === false
            ? t`not used by the agent`
            : t`in use`

  const noticeText = ({ code, message, pages }: DocumentNotice) => {
    const list = pages.join(', ')
    if (code === 'ocr_used')
      return t`Read from a scan (pages ${list}). Check numbers and names.`
    if (code === 'needs_ocr')
      return t`No readable text on pages ${list}; they were left out.`
    return message
  }

  const count = documents?.length ?? 0
  const removingName = removing ?? ''

  return (
    <SettingCard
      description={t`Manuals, policies, price books and other files. The agent finds text in them by keywords (English).`}
      icon='lucide:file-text'
      iconClassName='text-blue-10'
      title={t`Uploaded documents`}
      status={
        !documents
          ? undefined
          : count === 0
            ? t`None yet`
            : t`${count} documents`
      }
    >
      {documents && count === 0 ? (
        <AgentEmpty icon='lucide:file-text'>{t`This agent has no uploaded documents yet.`}</AgentEmpty>
      ) : null}
      {documents?.map((d) => (
        <div
          className='rounded-lg border border-gray-3 px-3 py-2'
          data-testid={`agent-doc-${d.name}`}
          key={d.name}
        >
          <div className='flex items-center justify-between gap-3'>
            <span className='min-w-0 truncate text-13 font-medium text-gray-13'>
              {d.name}
            </span>
            <span className='shrink-0 text-12 text-gray-10' role='status'>
              {d.revisions} {t`revisions`} · {stateLabel(d)}
            </span>
          </div>
          <div className='mt-0.5 text-12 leading-4 text-gray-10'>
            {d.newest.file ?? ''}
            {d.live_revision
              ? ` · ${t`revision ${d.live_revision} is in use`}`
              : ''}
          </div>
          {d.newest.error ? (
            <p className='mt-0.5 text-12 leading-4 text-red-10'>
              {d.newest.error}
            </p>
          ) : null}
          {d.newest.notices?.map((n) => (
            <p className='text-amber-11 mt-0.5 text-12 leading-4' key={n.code}>
              {noticeText(n)}
            </p>
          ))}
          {d.kind === 'document' && d.newest.state !== 'processing' ? (
            <div className='mt-1 flex justify-end gap-2'>
              {d.newest.state === 'draft' ? (
                <Button
                  data-testid={`agent-doc-publish-${d.name}`}
                  disabled={disabled}
                  label={t`Publish`}
                  size='xs'
                  onClick={() =>
                    void act(
                      () =>
                        agentDataApi.publishDocument(
                          slug,
                          d.name,
                          d.newest.revision,
                        ),
                      t`The document could not be published.`,
                    )
                  }
                />
              ) : null}
              {d.declared !== false || d.newest.state === 'failed' ? (
                <Button
                  color='gray'
                  data-testid={`agent-doc-remove-${d.name}`}
                  disabled={disabled}
                  label={t`Remove`}
                  size='xs'
                  variant='ghost'
                  onClick={() => setRemoving(d.name)}
                />
              ) : null}
            </div>
          ) : null}
        </div>
      ))}
      {problems.length ? (
        <ul className='list-disc pl-4 text-12 text-red-10' role='alert'>
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}
      <div className='flex flex-wrap items-center gap-2'>
        <Button
          className='font-semibold'
          color='gray'
          data-testid='agent-doc-upload'
          disabled={disabled || !documents}
          label={t`Upload document`}
          loading={uploading}
          size='xs'
          variant='outline'
          onClick={() => fileRef.current?.click()}
        />
        <span className='text-11 text-gray-9'>
          {t`PDF, Word, Excel, CSV, text or images, up to 50 MB. Scanned pages are read automatically.`}
        </span>
        <input
          accept={DOCUMENT_TYPES}
          className='hidden'
          data-testid='agent-doc-input'
          ref={fileRef}
          type='file'
          multiple
          onChange={(e) => void upload(e.target.files)}
        />
      </div>
      <ConfirmDialog
        cancelLabel={t`Keep it`}
        confirmLabel={t`Remove`}
        description={t`The agent stops reading "${removingName}". Uploading the file again brings it back.`}
        opened={Boolean(removing)}
        title={t`Remove this document?`}
        variant='danger'
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          const name = removing
          setRemoving(null)
          if (name)
            void act(
              () => agentDataApi.removeDocument(slug, name),
              t`The document could not be removed.`,
            )
        }}
      />
    </SettingCard>
  )
}
