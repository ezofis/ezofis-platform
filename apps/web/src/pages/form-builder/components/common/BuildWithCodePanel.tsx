import { useLingui } from '@lingui/react/macro'
import { useEffect, useMemo, useState } from 'react'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Drawer from '@/components/base/Drawer'
import showToast from '@/components/base/toast/showToast'
import {
  applyFormCode,
  checkFormCode,
  formCodeText,
} from '@/pages/form-builder/helpers/formCode'
import { useFormStore } from '@/pages/form-builder/store/formStore'
import cn from '@/utils/cn'

type Props = {
  opened: boolean
  onClose: () => void
}

/**
 * Build with code: the form as JSON next to the canvas. Edit and apply to
 * change sections, fields, choices, columns and section logic; every other
 * setting stays as it is. Nothing is saved until the form is saved.
 */
const BuildWithCodePanel = ({ opened, onClose }: Props) => {
  const { t } = useLingui()
  const layout = useFormStore((s) => s.layout)
  const name = useFormStore((s) => s.name)
  const panels = useFormStore((s) => s.panels)
  const live = useMemo(
    () => formCodeText({ layout, name, panels }),
    [layout, name, panels],
  )
  const [draft, setDraft] = useState<null | string>(null)
  const [base, setBase] = useState('')
  const [error, setError] = useState('')
  const edited = draft !== null && draft !== live
  const stale = edited && base !== '' && base !== live

  useEffect(() => {
    if (!opened) {
      setDraft(null)
      setBase('')
      setError('')
    }
  }, [opened])

  const apply = () => {
    if (!edited || draft === null) return
    const checked = checkFormCode(draft)
    if (!checked.code) {
      setError(checked.error)
      return
    }
    const state = useFormStore.getState()
    const result = applyFormCode(checked.code, {
      layout: state.layout,
      name: state.name,
      panels: state.panels,
    })
    state.setPanels(result.panels)
    if (result.name !== state.name) state.setName(result.name)
    if (result.layout !== state.layout) state.setLayout(result.layout)
    setDraft(null)
    setBase('')
    setError('')
    const sections = result.panels.length
    const { added, fields, removed } = result
    showToast({
      message: t`Form updated from code: ${sections} sections, ${fields} fields, ${added} added, ${removed} removed. Save to keep it.`,
      variant: 'success',
    })
  }

  const discard = () => {
    setDraft(null)
    setBase('')
    setError('')
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(draft ?? live)
      showToast({ message: t`Code copied`, variant: 'success' })
    } catch {
      showToast({
        message: t`Copy did not work. Select the text and copy it.`,
        variant: 'error',
      })
    }
  }

  return (
    <Drawer
      closeOnInteractOutside={false}
      opened={opened}
      width={520}
      onClose={onClose}
    >
      <div className='flex h-[calc(100dvh-1rem)] flex-col'>
        <header className='flex items-center gap-3 border-b border-gray-3 px-4 py-3'>
          <div className='flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary-3 font-bold text-primary-11'>
            {'</>'}
          </div>
          <div className='min-w-0 flex-1'>
            <h2 className='text-15 font-semibold text-gray-13'>
              {t`Build with code`}
            </h2>
            <p className='text-12 text-gray-10'>
              {edited
                ? t`Edited. Apply to update the form, or discard.`
                : t`The form as JSON. Edit it here, or build on the canvas.`}
            </p>
          </div>
          <IconButton
            ariaLabel={t`Close Build with code`}
            color='gray'
            icon='lucide:x'
            size='sm'
            variant='ghost'
            onClick={onClose}
          />
        </header>

        <div className='flex min-h-0 flex-1 flex-col gap-2.5 bg-surface-muted p-4'>
          <textarea
            aria-invalid={error ? 'true' : 'false'}
            aria-label={t`Form code (JSON)`}
            spellCheck={false}
            value={draft ?? live}
            className={cn(
              'min-h-72 flex-1 resize-none rounded-lg border bg-gray-12 p-3 font-mono text-12 leading-relaxed text-gray-1 outline-none',
              error
                ? 'border-red-9'
                : edited
                  ? 'border-primary-9'
                  : 'border-gray-4',
            )}
            onChange={(e) => {
              if (draft === null) setBase(live)
              setDraft(e.target.value)
              setError('')
            }}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault()
                apply()
              }
            }}
          />
          {error ? <Alert text={error} variant='red' /> : null}
          {stale ? (
            <Alert
              text={t`The form changed on the canvas after you started editing. Apply replaces those changes with this code.`}
              variant='orange'
            />
          ) : null}
          <div className='flex flex-wrap items-center gap-2'>
            <Button
              disabled={!edited}
              label={t`Apply changes`}
              size='md'
              onClick={apply}
            />
            <Button
              color='gray'
              disabled={!edited}
              label={t`Discard edits`}
              size='md'
              variant='outline'
              onClick={discard}
            />
            <Button
              color='gray'
              icon='lucide:copy'
              label={t`Copy`}
              size='md'
              variant='ghost'
              onClick={() => void copy()}
            />
            <span className='ml-auto text-11 text-gray-9'>
              {t`Ctrl + Enter applies`}
            </span>
          </div>
          <p className='text-11 text-gray-10'>
            {t`Code holds sections, fields, choices, table columns and section logic. Other settings (fill data, rules, lookups) stay as they are. A field whose type you change starts with that type's defaults.`}
          </p>
        </div>
      </div>
    </Drawer>
  )
}

export default BuildWithCodePanel
