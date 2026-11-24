import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import { useMemo, useState } from 'react'
import Button from '@/components/base/button/Button'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import Modal from '@/components/base/Modal'
import { docKey, newSinceLastRun, type RerunDoc } from './rerunDocuments'

type Props = {
  /** The documents this run will use (the ticket's current attachments). */
  attachments?: RerunDoc[]
  /** The node has no prior result: label the action "Run" instead of "Re-run". */
  firstRun?: boolean
  /** When this node last ran, so documents added since can be flagged. */
  lastRunAt?: string
  /** The ticket is on this node now, so the new result may move it on. */
  nodeIsCurrent: boolean
  nodeName: string
  opened: boolean
  onCancel: () => void
  onConfirm: (confirmMove: boolean) => void
  /** Opens the Attachments tab so the user can add a document before re-running. */
  onOpenAttachments?: () => void
}

/** Confirmation before a re-run: it uses tokens and replaces mapped form values. */
const AgentRerunDialog = ({
  attachments,
  firstRun,
  lastRunAt,
  nodeIsCurrent,
  nodeName,
  opened,
  onCancel,
  onConfirm,
  onOpenAttachments,
}: Props) => {
  const { t } = useLingui()
  const [move, setMove] = useState(false)
  const docs = attachments ?? []
  const newDocs = useMemo(
    () => newSinceLastRun(docs, lastRunAt),
    [docs, lastRunAt],
  )
  const newIds = new Set(newDocs.map((d, i) => docKey(d, i)))
  const docCount = docs.length
  const newCount = newDocs.length

  return (
    <Modal opened={opened} width={460} onClose={onCancel}>
      <div
        aria-describedby='agent-rerun-desc'
        className='p-5'
        role='alertdialog'
      >
        <h3 className='text-15 font-semibold text-gray-13'>
          {firstRun ? t`Run ${nodeName}?` : t`Re-run ${nodeName}?`}
        </h3>
        <p
          className='mt-1.5 text-13 leading-relaxed text-gray-11'
          id='agent-rerun-desc'
        >
          {firstRun
            ? t`The agent reads this request and creates a result. Values it fills in the form are set, but fields you have already filled in are kept.`
            : t`The agent reads this request again and creates a new result. The earlier result stays in the history. Values it filled in the form are updated, but fields you have already filled in are kept.`}
        </p>

        {docs.length > 0 ? (
          <div className='bg-surface-2 mt-3 rounded-lg border border-gray-3 p-3'>
            <div className='flex items-center gap-1.5 text-12 font-medium text-gray-12'>
              <Icon
                className='size-4 text-gray-10'
                icon='lucide:paperclip'
                aria-hidden
              />
              {t`Documents this run will use (${docCount})`}
            </div>
            <ul className='mt-2 max-h-40 space-y-1 overflow-y-auto'>
              {docs.map((d, i) => {
                const isNew = newIds.has(docKey(d, i))
                return (
                  <li
                    className='flex items-center justify-between gap-2 text-12 text-gray-11'
                    key={docKey(d, i)}
                  >
                    <span className='truncate'>{d.name || t`Document`}</span>
                    {isNew ? (
                      <span className='bg-accent-3 text-accent-11 shrink-0 rounded-md px-1.5 py-0.5 text-11 font-medium'>
                        {t`New`}
                      </span>
                    ) : null}
                  </li>
                )
              })}
            </ul>
            {newCount > 0 ? (
              <p className='text-accent-11 mt-2 text-11'>
                {t`${newCount} document(s) added since the last run will be included.`}
              </p>
            ) : null}
          </div>
        ) : (
          <div className='mt-3 rounded-lg border border-orange-4 bg-orange-2 p-3'>
            <div className='flex items-center gap-1.5 text-12 font-medium text-orange-11'>
              <Icon
                className='size-4'
                icon='lucide:triangle-alert'
                aria-hidden
              />
              {t`No documents are attached to this request.`}
            </div>
            <p className='mt-1 text-11 text-orange-11'>
              {t`The agent will run on the request text only. Add a document first if the result should be based on one.`}
            </p>
            {onOpenAttachments ? (
              <div className='mt-2'>
                <Button
                  color='gray'
                  label={t`Add a document`}
                  size='sm'
                  variant='outline'
                  onClick={() => {
                    onOpenAttachments()
                    onCancel()
                  }}
                />
              </div>
            ) : null}
          </div>
        )}

        {nodeIsCurrent ? (
          <div className='mt-3'>
            <InputCheckbox
              checked={move}
              label={t`Also move the request on with the new result`}
              onChange={setMove}
            />
          </div>
        ) : null}
        <div className='mt-5 flex justify-end gap-2'>
          <Button
            color='gray'
            label={t`Cancel`}
            variant='outline'
            onClick={onCancel}
          />
          <Button
            label={firstRun ? t`Run` : t`Re-run`}
            onClick={() => onConfirm(nodeIsCurrent && move)}
          />
        </div>
      </div>
    </Modal>
  )
}

export default AgentRerunDialog
