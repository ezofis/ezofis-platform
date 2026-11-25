import { useLingui } from '@lingui/react/macro'
import { useEffect, useState } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputRadioCard from '@/components/base/inputs/InputRadioCard'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import Modal from '@/components/base/Modal'

export interface TemplateDetails {
  description: string
  name: string
}

const DetailsFields = ({
  autoFocus,
  error,
  value,
  onChange,
}: {
  autoFocus?: boolean
  error?: string
  value: TemplateDetails
  onChange: (next: TemplateDetails) => void
}) => {
  const { t } = useLingui()
  return (
    <div className='space-y-3'>
      <InputText
        autoFocus={autoFocus}
        error={error}
        label={t`Template name`}
        placeholder={t`e.g. Customer Quote`}
        value={value.name}
        required
        onChange={(name) => onChange({ ...value, name })}
      />
      <InputTextarea
        description={t`Helps people pick the right template.`}
        label={t`Description`}
        maxLength={1000}
        placeholder={t`What this document is for`}
        rows={3}
        value={value.description}
        optional
        onChange={(description) => onChange({ ...value, description })}
      />
    </div>
  )
}

const DialogHeader = ({
  icon,
  subtitle,
  title,
}: {
  icon: string
  subtitle: string
  title: string
}) => (
  <div className='flex items-start gap-3'>
    <span className='flex size-10 shrink-0 items-center justify-center rounded-full bg-primary-2 text-primary-11'>
      <Icon className='size-5' name={icon} />
    </span>
    <div className='min-w-0'>
      <h3 className='text-15 font-semibold text-gray-13'>{title}</h3>
      <p className='mt-1 text-13 leading-relaxed text-gray-11'>{subtitle}</p>
    </div>
  </div>
)

export type SaveChoice =
  { details: TemplateDetails; kind: 'new' } | { kind: 'workflow' }

/** Name and description of a PDF template (new template, or Edit details). */
export function PdfTemplateDetailsDialog({
  confirmLabel,
  error,
  initial,
  opened,
  saving,
  subtitle,
  title,
  onCancel,
  onSubmit,
}: {
  confirmLabel: string
  error?: string
  initial: TemplateDetails
  opened: boolean
  saving?: boolean
  subtitle: string
  title: string
  onCancel: () => void
  onSubmit: (details: TemplateDetails) => void
}) {
  const { t } = useLingui()
  const [value, setValue] = useState(initial)
  const [touched, setTouched] = useState(false)

  useEffect(() => {
    if (opened) {
      setValue(initial)
      setTouched(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened])

  const nameError =
    touched && !value.name.trim() ? t`Enter a template name.` : error
  const submit = () => {
    setTouched(true)
    if (value.name.trim())
      onSubmit({
        description: value.description.trim(),
        name: value.name.trim(),
      })
  }

  return (
    <Modal opened={opened} width={460} onClose={onCancel}>
      <form
        className='space-y-5 p-5'
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <DialogHeader
          icon='lucide:file-text'
          subtitle={subtitle}
          title={title}
        />
        <DetailsFields
          error={nameError}
          value={value}
          autoFocus
          onChange={setValue}
        />
        <div className='flex justify-end gap-2'>
          <Button
            color='gray'
            disabled={saving}
            label={t`Cancel`}
            type='button'
            variant='outline'
            onClick={onCancel}
          />
          <Button label={confirmLabel} loading={saving} type='submit' />
        </div>
      </form>
    </Modal>
  )
}

/**
 * Asked when a design is saved inside a workflow: keep it in this workflow
 * only, or also put it in Settings › PDF Templates for other workflows.
 */
export function SaveAsTemplateDialog({
  error,
  linkedName,
  opened,
  saving,
  suggestedName,
  onCancel,
  onChoose,
}: {
  error?: string
  /** The saved template this block was started from, if any. */
  linkedName?: string
  opened: boolean
  saving?: boolean
  suggestedName: string
  onCancel: () => void
  onChoose: (choice: SaveChoice) => void
}) {
  const { t } = useLingui()
  const [mode, setMode] = useState<'new' | 'workflow'>('workflow')
  const [details, setDetails] = useState<TemplateDetails>({
    description: '',
    name: suggestedName,
  })
  const [touched, setTouched] = useState(false)

  useEffect(() => {
    if (opened) {
      setMode('workflow')
      setDetails({ description: '', name: suggestedName })
      setTouched(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened])

  const nameError =
    touched && mode === 'new' && !details.name.trim()
      ? t`Enter a template name.`
      : mode === 'new'
        ? error
        : undefined

  const submit = () => {
    setTouched(true)
    if (mode === 'workflow') return onChoose({ kind: 'workflow' })
    if (!details.name.trim()) return
    onChoose({
      details: {
        description: details.description.trim(),
        name: details.name.trim(),
      },
      kind: 'new',
    })
  }

  const linked = linkedName || ''
  return (
    <Modal opened={opened} width={500} onClose={onCancel}>
      <form
        className='space-y-5 p-5'
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <DialogHeader
          icon='lucide:library'
          subtitle={t`Saved templates appear in Settings › Document Designer and can be picked in any workflow.`}
          title={t`Save this design as a PDF template too?`}
        />
        <div className='space-y-2'>
          <InputRadioCard
            checked={mode === 'workflow'}
            icon='lucide:workflow'
            label={t`No, save in this workflow only`}
            size='sm'
            value='workflow'
            description={
              linked
                ? t`Your changes stay in this workflow. The saved template “${linked}” is not changed.`
                : t`The design is used by this Document Generator block only.`
            }
            onClick={() => setMode('workflow')}
          />
          <InputRadioCard
            checked={mode === 'new'}
            description={t`Adds a new template to the list. This workflow keeps its own copy.`}
            icon='lucide:file-plus-2'
            size='sm'
            value='new'
            label={
              linked
                ? t`Yes, save as a new template`
                : t`Yes, also save as a template`
            }
            onClick={() => setMode('new')}
          />
        </div>
        {mode === 'new' && (
          <div className='animate-in fade-in slide-in-from-top-1 duration-150'>
            <DetailsFields
              error={nameError}
              value={details}
              onChange={setDetails}
            />
          </div>
        )}
        <div className='flex justify-end gap-2'>
          <Button
            color='gray'
            disabled={saving}
            label={t`Back to design`}
            type='button'
            variant='outline'
            onClick={onCancel}
          />
          <Button
            label={mode === 'workflow' ? t`Save` : t`Save both`}
            loading={saving}
            type='submit'
          />
        </div>
      </form>
    </Modal>
  )
}
