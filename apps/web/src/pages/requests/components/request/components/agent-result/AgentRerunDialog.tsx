import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Button from '@/components/base/button/Button'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import Modal from '@/components/base/Modal'

type Props = {
  isRunning: boolean
  /** The ticket is on this node now, so the new result may move it on. */
  nodeIsCurrent: boolean
  nodeName: string
  opened: boolean
  onCancel: () => void
  onConfirm: (confirmMove: boolean) => void
}

/** Confirmation before a re-run: it uses tokens and replaces mapped form values. */
const AgentRerunDialog = ({
  isRunning,
  nodeIsCurrent,
  nodeName,
  opened,
  onCancel,
  onConfirm,
}: Props) => {
  const { t } = useLingui()
  const [move, setMove] = useState(false)
  return (
    <Modal opened={opened} width={440} onClose={onCancel}>
      <div
        aria-describedby='agent-rerun-desc'
        className='p-5'
        role='alertdialog'
      >
        <h3 className='text-15 font-semibold text-gray-13'>
          {t`Re-run ${nodeName}?`}
        </h3>
        <p
          className='mt-1.5 text-13 leading-relaxed text-gray-11'
          id='agent-rerun-desc'
        >
          {t`The agent reads this request again and creates a new result. The earlier result stays in the history. Values it filled in the form are updated, but fields you have already filled in are kept.`}
        </p>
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
            label={t`Re-run`}
            loading={isRunning}
            onClick={() => onConfirm(nodeIsCurrent && move)}
          />
        </div>
      </div>
    </Modal>
  )
}

export default AgentRerunDialog
