import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { DataColumn } from '@/api/v6/agentData'
import Button from '@/components/base/button/Button'
import Modal from '@/components/base/Modal'
import { pasteToRows, type TextRow } from '../../../utils/agentDataModel'

interface Props {
  columns: DataColumn[]
  opened: boolean
  onAdd: (rows: TextRow[], mode: 'append' | 'replace') => void
  onClose: () => void
}

/** Paste cells copied from a sheet (or a CSV) and add them below the rows, or replace all rows. */
export default function AgentDataPasteDialog({
  columns,
  opened,
  onAdd,
  onClose,
}: Props) {
  const { t } = useLingui()
  const [text, setText] = useState('')
  const parsed = text.trim() ? pasteToRows(text, columns) : null
  const done = (mode: 'append' | 'replace') => {
    if (!parsed?.rows.length) return
    onAdd(parsed.rows, mode)
    setText('')
    onClose()
  }
  return (
    <Modal opened={opened} width={560} onClose={onClose}>
      <div className='space-y-3 p-5' data-testid='agent-paste-dialog'>
        <div className='text-15 font-medium text-gray-12'>
          {t`Paste from a sheet`}
        </div>
        <p className='text-12 text-gray-10'>
          {t`Copy the cells in your spreadsheet and paste them here. If the first line has the column names, the columns are matched by name; otherwise cells go in column order.`}
        </p>
        <textarea
          aria-label={t`Pasted cells`}
          className='h-40 w-full rounded-lg border border-gray-4 p-2 font-mono text-12'
          data-testid='agent-paste-text'
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        {parsed ? (
          <p className='text-12 text-gray-11' data-testid='agent-paste-summary'>
            {t`${parsed.rows.length} rows found.`}
            {parsed.header
              ? ` ${t`The first line was used as the header.`}`
              : ''}
            {parsed.ignored.length
              ? ` ${t`Not matched and left out: ${parsed.ignored.join(', ')}.`}`
              : ''}
          </p>
        ) : null}
        <div className='flex justify-end gap-2'>
          <Button
            color='gray'
            label={t`Cancel`}
            variant='ghost'
            onClick={onClose}
          />
          <Button
            color='gray'
            data-testid='agent-paste-replace'
            disabled={!parsed?.rows.length}
            label={t`Replace all rows`}
            variant='outline'
            onClick={() => done('replace')}
          />
          <Button
            data-testid='agent-paste-add'
            disabled={!parsed?.rows.length}
            label={t`Add rows`}
            onClick={() => done('append')}
          />
        </div>
      </div>
    </Modal>
  )
}
