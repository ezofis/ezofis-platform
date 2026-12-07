import { useLingui } from '@lingui/react/macro'
import { useRef, useState } from 'react'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import { PreviewCard } from './SamplePreviews'

/**
 * AI agent parts of the design with no backend yet: skill sources with the
 * add-a-skill form, and tool permissions. Sample data, shown only while the
 * preview switch is on; nothing here is saved or sent.
 */

interface SampleSkill {
  kind: 'built' | 'custom'
  name: string
}

type SkillSource = 'ai' | 'upload' | 'write'

/** Skills with their source, and the inline "Add a skill" form. */
export function SkillSourcesPreview() {
  const { t } = useLingui()
  const [skills, setSkills] = useState<SampleSkill[]>([
    { kind: 'built', name: t`Read GST invoices` },
    { kind: 'built', name: t`Match invoice lines to a PO` },
    { kind: 'custom', name: t`Our vendor rules` },
  ])
  const [adding, setAdding] = useState(false)
  const sources = [
    { id: 'upload', name: t`Upload a file` },
    { id: 'write', name: t`Write it` },
    { id: 'ai', name: t`Draft with AI` },
  ]
  const [source, setSource] = useState(sources[0])
  const [file, setFile] = useState<{ name: string; size: number } | null>(null)
  const [name, setName] = useState('')
  const [text, setText] = useState('')
  const [ask, setAsk] = useState('')
  const [drafted, setDrafted] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const reset = () => {
    setAdding(false)
    setFile(null)
    setName('')
    setText('')
    setAsk('')
    setDrafted(false)
  }

  const draft = () => {
    setName(t`Credit notes`)
    setText(
      t`A credit note lowers what we owe. Look for “Credit note” or a minus total. Find the invoice it refers to and put its number in Remarks. Never match it to a PO.`,
    )
    setDrafted(true)
  }

  const kind = source.id as SkillSource
  const newName =
    kind === 'upload' ? (file?.name.replace(/\.(md|txt)$/i, '') ?? '') : name
  const canAdd =
    kind === 'upload' ? Boolean(file) : Boolean(name.trim() && text.trim())
  const fileSize = file ? Math.max(1, Math.round(file.size / 1024)) : 0

  return (
    <PreviewCard
      description={t`Know-how the agent can use. Turn off what this workflow doesn't need.`}
      icon='lucide:graduation-cap'
      title={t`Skills`}
    >
      <div className='flex flex-col divide-y divide-gray-3'>
        {skills.map((s) => (
          <div className='flex items-center gap-2 py-2' key={s.name}>
            <span className='flex-1 text-13 text-gray-13'>{s.name}</span>
            <Badge
              color={s.kind === 'built' ? 'blue' : 'purple'}
              label={s.kind === 'built' ? t`Built-in` : t`Added`}
            />
          </div>
        ))}
      </div>

      {!adding ? (
        <Button
          className='self-start'
          icon='lucide:plus'
          size='xs'
          variant='outline'
          onClick={() => setAdding(true)}
        >
          {t`Add a skill`}
        </Button>
      ) : (
        <div className='animate-in fade-in slide-in-from-top-1 flex flex-col gap-3 rounded-lg border border-gray-3 bg-surface-muted p-3 duration-150'>
          <div className='flex flex-col gap-0.5'>
            <span className='text-13 font-semibold text-gray-13'>
              {t`Add a skill`}
            </span>
            <span className='text-12 text-gray-10'>
              {t`Skills stay with this agent and aren't shared with other agents.`}
            </span>
          </div>
          <InputSegmentedControl
            className='[&_button]:whitespace-nowrap'
            options={sources}
            value={source}
            onChange={(o) => setSource(o as typeof source)}
          />

          {kind === 'upload' &&
            (file ? (
              <div className='flex items-center gap-2 rounded-lg border border-gray-3 bg-surface px-3 py-2'>
                <Badge color='blue' label='MD' />
                <span className='flex min-w-0 flex-1 flex-col'>
                  <span className='truncate text-13 text-gray-13'>
                    {file.name}
                  </span>
                  <span className='text-12 text-gray-10'>
                    {t`${fileSize} KB · reads fine`}
                  </span>
                </span>
                <button
                  aria-label={t`Remove file`}
                  className='rounded-md p-1 text-gray-9 hover:bg-red-2 hover:text-red-10 active:scale-95'
                  type='button'
                  onClick={() => setFile(null)}
                >
                  <Icon className='size-3.5' name='lucide:x' />
                </button>
              </div>
            ) : (
              <div className='flex flex-col items-center gap-2 rounded-lg border border-dashed border-gray-5 px-3 py-4 text-center'>
                <span className='text-12 text-gray-10'>
                  {t`Drop a .md or .txt file here`}
                </span>
                <Button
                  size='xs'
                  variant='outline'
                  onClick={() => fileRef.current?.click()}
                >
                  {t`Choose file`}
                </Button>
                <input
                  accept='.md,.txt'
                  className='hidden'
                  ref={fileRef}
                  type='file'
                  onChange={(e) => {
                    const f = e.currentTarget.files?.[0]
                    if (f) setFile({ name: f.name, size: f.size })
                  }}
                />
              </div>
            ))}

          {kind === 'ai' && !drafted && (
            <div className='flex flex-col gap-2'>
              <InputText
                label={t`What should the agent know?`}
                placeholder={t`e.g. how to handle credit notes`}
                value={ask}
                onChange={setAsk}
              />
              <Button
                className='self-start'
                leftSection={<AiBrandIcon className='size-3.5' />}
                size='xs'
                variant='outline'
                onClick={draft}
              >
                {t`Generate`}
              </Button>
            </div>
          )}

          {(kind === 'write' || (kind === 'ai' && drafted)) && (
            <div className='flex flex-col gap-2'>
              <InputText label={t`Name`} value={name} onChange={setName} />
              <InputTextarea
                label={t`What the agent should do`}
                minRows={3}
                value={text}
                autosize
                onChange={setText}
              />
              {kind === 'ai' && (
                <span className='text-12 text-gray-10'>
                  {t`Sample draft. Check it before adding.`}
                </span>
              )}
            </div>
          )}

          <div className='flex justify-end gap-2'>
            <Button color='gray' size='xs' variant='outline' onClick={reset}>
              {t`Cancel`}
            </Button>
            <Button
              disabled={!canAdd}
              size='xs'
              onClick={() => {
                setSkills((l) => [...l, { kind: 'custom', name: newName }])
                reset()
              }}
            >
              {t`Add skill`}
            </Button>
          </div>
        </div>
      )}
    </PreviewCard>
  )
}

/** "Tool permissions": what the agent may do without asking. */
export function ToolPermissionsPreview() {
  const { t } = useLingui()
  const rows = [
    {
      hint: t`Look things up in tables, forms and documents.`,
      id: 'read',
      label: t`Read data`,
    },
    {
      hint: t`Add or change rows in EZOFIS tables.`,
      id: 'write',
      label: t`Change table data`,
    },
    {
      hint: t`Call web services and connected apps.`,
      id: 'web',
      label: t`Call outside services`,
    },
    {
      hint: t`Send emails or messages on its own.`,
      id: 'send',
      label: t`Send messages`,
    },
  ]
  const [on, setOn] = useState<Record<string, boolean>>({
    read: true,
    send: false,
    web: true,
    write: false,
  })
  return (
    <PreviewCard
      description={t`What every agent in your company may do on its own.`}
      icon='lucide:shield'
      title={t`Tool permissions · All agents`}
    >
      <div className='flex flex-col divide-y divide-gray-3'>
        {rows.map((r) => (
          <div className='flex items-center gap-3 py-2' key={r.id}>
            <span className='flex min-w-0 flex-1 flex-col'>
              <span className='text-13 font-medium text-gray-13'>
                {r.label}
              </span>
              <span className='text-12 text-gray-10'>{r.hint}</span>
            </span>
            <InputSwitch
              aria-label={r.label}
              checked={on[r.id]}
              onChange={(v) => setOn((o) => ({ ...o, [r.id]: v }))}
            />
          </div>
        ))}
      </div>
    </PreviewCard>
  )
}
