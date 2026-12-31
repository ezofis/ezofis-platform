import { useLingui } from '@lingui/react/macro'
import type { Option } from '@/types/option'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import type {
  PromptAgentField,
  PromptAgentFieldType,
  PromptAgentFormat,
} from '../../utils/promptAgentNode'
import PanelCard from '../panel-shell/PanelCard'

/** The answer format of the step's prompt, worked out by EZOFIS AI, for the user to check and correct. */
export default function PromptAgentFormatCard({
  format,
  onChange,
}: {
  format: PromptAgentFormat
  onChange: (next: PromptAgentFormat) => void
}) {
  const { t } = useLingui()
  const fixed = format.source === 'sample'
  const types: Option[] = [
    { id: 'text', name: t`Text` },
    { id: 'number', name: t`Number` },
    { id: 'date', name: t`Date` },
    { id: 'yes_no', name: t`Yes / No` },
    { id: 'list', name: t`List` },
    { id: 'group', name: t`Group` },
  ]
  const kinds: Option[] = [
    { id: 'json', name: t`Fields` },
    { id: 'text', name: t`Plain text` },
  ]
  const setFields = (fields: PromptAgentField[]) =>
    onChange({ ...format, fields })

  const rows = (
    fields: PromptAgentField[],
    set: (next: PromptAgentField[]) => void,
    nested = false,
  ) => {
    const update = (index: number, next: Partial<PromptAgentField>) =>
      set(fields.map((f, i) => (i === index ? { ...f, ...next } : f)))
    return (
      <div
        className={
          nested
            ? 'ml-4 flex flex-col gap-2 border-l border-wf-line pl-3'
            : 'flex flex-col gap-2'
        }
      >
        {fields.map((field, index) => {
          const name = field.name || t`new field`
          const hasInner = field.type === 'list' || field.type === 'group'
          return (
            <div className='flex flex-col gap-2' key={index}>
              <div className='grid grid-cols-[minmax(0,1fr)_120px_auto_auto] items-center gap-2'>
                <InputText
                  aria-label={t`Name of ${name}`}
                  disabled={fixed}
                  value={field.name}
                  onChange={(value) => update(index, { name: value })}
                />
                <InputSelect
                  aria-label={t`Type of ${name}`}
                  disabled={fixed}
                  options={types.filter((o) => !nested || o.id !== 'group')}
                  value={types.find((o) => o.id === field.type) ?? null}
                  required
                  onChange={(o) => {
                    const type = (o?.id ?? 'text') as PromptAgentFieldType
                    const inner = type === 'list' || type === 'group'
                    update(index, {
                      fields: inner ? field.fields : undefined,
                      type,
                    })
                  }}
                />
                <InputSwitch
                  aria-label={t`${name} is required`}
                  checked={field.required}
                  onChange={(required) => update(index, { required })}
                />
                <IconButton
                  ariaLabel={t`Remove ${name}`}
                  color='gray'
                  disabled={fixed}
                  icon='lucide:x'
                  variant='ghost'
                  onClick={() => set(fields.filter((_, i) => i !== index))}
                />
              </div>
              {hasInner && !nested
                ? rows(
                    field.fields ?? [],
                    (next) => update(index, { fields: next }),
                    true,
                  )
                : null}
            </div>
          )
        })}
        {fixed ? null : (
          <div>
            <Button
              color='gray'
              icon='lucide:plus'
              label={nested ? t`Add inner field` : t`Add field`}
              size='sm'
              variant='ghost'
              onClick={() =>
                set([...fields, { name: '', required: false, type: 'text' }])
              }
            />
          </div>
        )}
      </div>
    )
  }

  return (
    <PanelCard
      title={t`Answer format`}
      action={
        <div className='w-32'>
          <InputSelect
            aria-label={t`Answer format`}
            disabled={fixed}
            options={kinds}
            value={kinds.find((o) => o.id === format.kind) ?? null}
            required
            onChange={(o) =>
              onChange({ ...format, kind: o?.id === 'text' ? 'text' : 'json' })
            }
          />
        </div>
      }
      description={
        fixed
          ? t`Taken from the JSON sample in your prompt. To change the names, change the sample.`
          : t`Worked out from your prompt by EZOFIS AI. Check it and correct it if needed.`
      }
    >
      {format.kind === 'text' ? (
        <p className='text-12 text-wf-muted'>
          {t`The answer is saved as plain text, such as a summary.`}
        </p>
      ) : (
        <>
          <p className='text-12 text-wf-muted'>
            {t`Turn the switch on for a required field. If it comes back empty, the result is Failure.`}
          </p>
          {rows(format.fields, setFields)}
        </>
      )}
    </PanelCard>
  )
}
