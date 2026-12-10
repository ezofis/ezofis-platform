import { useLingui } from '@lingui/react/macro'
import { useContext, useRef, useState } from 'react'
import type { AgentTextItem, AgentTextMode } from '@/api/v6/agentDraft'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import cn from '@/utils/cn'
import {
  duplicateItem,
  ITEM_WARN_TOKENS,
  itemTokens,
  itemWarning,
  moveItem,
  newItem,
  parseMarkdownItem,
} from '../../../utils/agentDraftModel'
import AgentLongText from './AgentLongText'
import { SectionsBare } from './SettingsSection'

interface Props {
  items: AgentTextItem[]
  /** `skill` or `rule`, used in test ids and the empty hint. */
  kind: 'rule' | 'skill'
  disabled?: boolean
  onChange: (items: AgentTextItem[]) => void
}

/** Add, edit, reorder, switch off, duplicate, import and delete skills or rules. */
export default function AgentTextList({
  disabled,
  items,
  kind,
  onChange,
}: Props) {
  const { t } = useLingui()
  const [openId, setOpenId] = useState<string | null>(null)
  const [deleteId, setDeleteId] = useState<string | null>(null)
  const [importNote, setImportNote] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  // In the Agents tabs the card is the whole section: a plain form adds an item, and the list stays quiet.
  const flat = useContext(SectionsBare)
  const [formOpen, setFormOpen] = useState(items.length === 0)
  const [draft, setDraft] = useState({ body: '', name: '', when: '' })
  const noun = kind === 'skill' ? t`skill` : t`rule`

  const modeOptions: Array<{ id: AgentTextMode; name: string }> = [
    { id: 'always', name: t`Always` },
    { id: 'on_demand', name: t`On demand` },
    { id: 'example', name: t`Example` },
  ]
  const modeHint: Record<AgentTextMode, string> = {
    always: t`The agent reads it on every run.`,
    example: t`Shown as a worked example.`,
    on_demand: t`The agent opens it only when it needs it.`,
  }

  const patch = (id: string, change: Partial<AgentTextItem>) =>
    onChange(items.map((i) => (i.id === id ? { ...i, ...change } : i)))

  const add = () => {
    const item = newItem(items, kind === 'skill' ? 'new-skill' : 'new-rule')
    onChange([...items, item])
    setOpenId(item.id)
  }

  const submitForm = () => {
    const base = newItem(items, kind === 'skill' ? 'new-skill' : 'new-rule')
    const when = draft.when.trim()
    onChange([
      ...items,
      {
        ...base,
        body: draft.body.trim(),
        description: when,
        mode: kind === 'skill' && when ? 'on_demand' : 'always',
        name: draft.name.trim(),
      },
    ])
    setDraft({ body: '', name: '', when: '' })
    setFormOpen(false)
  }

  const importFiles = async (files: FileList | null) => {
    if (!files?.length) return
    let next = items
    let count = 0
    for (const file of Array.from(files)) {
      const text = await file.text()
      next = [
        ...next,
        parseMarkdownItem(
          file.name,
          text,
          next.map((i) => i.id),
        ),
      ]
      count += 1
    }
    onChange(next)
    setImportNote(t`Imported ${count} from files. Review them, then Save.`)
    if (fileRef.current) fileRef.current.value = ''
  }

  const pendingDelete = items.find((i) => i.id === deleteId)
  const pendingName = pendingDelete?.name ?? ''

  return (
    <div className='space-y-2' data-testid={`agent-${kind}-list`}>
      {items.length === 0 && !flat ? (
        <p className='text-11 text-gray-9'>
          {kind === 'skill'
            ? t`No skills yet. A skill is a how-to the agent can follow.`
            : t`No rules yet. A rule is a short must-do or must-not-do.`}
        </p>
      ) : null}

      {items.map((item, index) => {
        const open = openId === item.id
        const warning = itemWarning(item)
        const tokenCount = itemTokens(item)
        return (
          <div
            data-testid={`agent-${kind}-${item.id}`}
            key={item.id}
            className={cn(
              'rounded-lg border border-gray-3 bg-surface',
              !item.enabled && 'opacity-70',
            )}
          >
            <div className='flex items-center gap-2 px-3 py-2'>
              <button
                aria-expanded={open}
                className='flex min-w-0 flex-1 flex-col items-start gap-0.5 text-left'
                type='button'
                onClick={() => setOpenId(open ? null : item.id)}
              >
                <span className='max-w-full truncate text-13 leading-5 font-medium text-gray-13'>
                  {item.name || t`(no name)`}
                </span>
                <span className='max-w-full truncate text-12 leading-4 text-gray-10'>
                  {modeOptions.find((m) => m.id === item.mode)?.name}
                  {flat ? null : ` · ${itemTokens(item)} ${t`tokens`}`}
                  {item.description ? ` · ${item.description}` : ''}
                </span>
              </button>
              <InputSwitch
                checked={item.enabled}
                disabled={disabled}
                onChange={(checked) => patch(item.id, { enabled: checked })}
              />
            </div>

            {open ? (
              <div className='space-y-2.5 border-t border-gray-3 p-2.5'>
                <div className='grid grid-cols-1 gap-2.5 sm:grid-cols-2'>
                  <InputText
                    description={t`What the agent calls it.`}
                    disabled={disabled}
                    label={t`Name`}
                    value={item.name}
                    onChange={(value) => patch(item.id, { name: value })}
                  />
                  <div className='space-y-1'>
                    <div className='text-12 font-medium text-gray-12'>
                      {t`When it is used`}
                    </div>
                    <InputSelect
                      disabled={disabled}
                      options={modeOptions}
                      rightSectionIcon='lucide:chevrons-up-down'
                      value={
                        modeOptions.find((m) => m.id === item.mode) ?? null
                      }
                      onChange={(val) =>
                        val && patch(item.id, { mode: val.id as AgentTextMode })
                      }
                    />
                    <p className='text-11 text-gray-9'>{modeHint[item.mode]}</p>
                  </div>
                </div>
                <InputText
                  disabled={disabled}
                  label={t`Description`}
                  value={item.description}
                  description={
                    item.mode === 'on_demand'
                      ? t`Helps the agent decide when to open it.`
                      : t`Optional short summary.`
                  }
                  onChange={(value) => patch(item.id, { description: value })}
                />
                <AgentLongText
                  disabled={disabled}
                  label={t`Text`}
                  maxRows={28}
                  minRows={8}
                  title={item.name}
                  value={item.body}
                  autosize
                  onChange={(value) => patch(item.id, { body: value })}
                />
                {warning === 'large' ? (
                  <p className='text-11 text-orange-11' role='status'>
                    {t`This ${noun} is long (about ${tokenCount} tokens, over ${ITEM_WARN_TOKENS}). Consider splitting it.`}
                  </p>
                ) : null}
                {warning === 'empty' ? (
                  <p className='text-11 text-orange-11' role='status'>
                    {t`This ${noun} has no text yet.`}
                  </p>
                ) : null}
                <div className='flex items-center justify-between'>
                  <div className='flex gap-1'>
                    <IconButton
                      ariaLabel={t`Move up`}
                      color='gray'
                      disabled={disabled || index === 0}
                      icon='lucide:arrow-up'
                      size='sm'
                      tooltip={t`Move up`}
                      variant='ghost'
                      onClick={() =>
                        onChange(moveItem(items, index, index - 1))
                      }
                    />
                    <IconButton
                      ariaLabel={t`Move down`}
                      color='gray'
                      disabled={disabled || index === items.length - 1}
                      icon='lucide:arrow-down'
                      size='sm'
                      tooltip={t`Move down`}
                      variant='ghost'
                      onClick={() =>
                        onChange(moveItem(items, index, index + 1))
                      }
                    />
                    <IconButton
                      ariaLabel={t`Duplicate`}
                      color='gray'
                      disabled={disabled}
                      icon='lucide:copy'
                      size='sm'
                      tooltip={t`Duplicate`}
                      variant='ghost'
                      onClick={() => onChange(duplicateItem(items, index))}
                    />
                  </div>
                  <Button
                    color='red'
                    disabled={disabled}
                    label={t`Delete`}
                    size='sm'
                    variant='ghost'
                    onClick={() => setDeleteId(item.id)}
                  />
                </div>
              </div>
            ) : null}
          </div>
        )
      })}

      {flat && formOpen ? (
        <div className='space-y-3' data-testid={`agent-${kind}-form`}>
          <InputText
            disabled={disabled}
            label={kind === 'skill' ? t`Skill name` : t`Rule name`}
            value={draft.name}
            placeholder={
              kind === 'skill'
                ? t`e.g. Contracts in another language`
                : t`e.g. Never guess a date`
            }
            onChange={(value) => setDraft((d) => ({ ...d, name: value }))}
          />
          {kind === 'skill' ? (
            <InputText
              disabled={disabled}
              label={t`When to use it`}
              placeholder={t`e.g. The contract is not in English`}
              value={draft.when}
              onChange={(value) => setDraft((d) => ({ ...d, when: value }))}
            />
          ) : null}
          <InputTextarea
            disabled={disabled}
            label={kind === 'skill' ? t`Steps` : t`The rule`}
            minRows={4}
            resize='vertical'
            value={draft.body}
            autosize
            placeholder={
              kind === 'skill'
                ? t`1. Translate the key clauses
2. Then follow the normal rules`
                : t`e.g. If the effective date is missing, send the contract to a person.`
            }
            onChange={(value) => setDraft((d) => ({ ...d, body: value }))}
          />
        </div>
      ) : null}

      <div className='flex flex-wrap gap-2'>
        {flat && formOpen ? (
          <>
            <Button
              data-testid={`agent-${kind}-submit`}
              disabled={disabled || !draft.name.trim() || !draft.body.trim()}
              label={kind === 'skill' ? t`Add skill` : t`Add rule`}
              size='sm'
              onClick={submitForm}
            />
            {items.length > 0 ? (
              <Button
                color='gray'
                label={t`Cancel`}
                size='sm'
                variant='ghost'
                onClick={() => setFormOpen(false)}
              />
            ) : null}
          </>
        ) : (
          <Button
            color='gray'
            disabled={disabled}
            label={kind === 'skill' ? t`+ Add skill` : t`+ Add rule`}
            size='sm'
            variant='outline'
            onClick={flat ? () => setFormOpen(true) : add}
          />
        )}
        <Button
          color='gray'
          disabled={disabled}
          label={flat ? t`Import` : t`Import from files`}
          size='sm'
          variant={flat ? 'outline' : 'ghost'}
          onClick={() => fileRef.current?.click()}
        />
        <input
          accept='.md,.mdc,.markdown,.txt'
          className='hidden'
          data-testid={`agent-${kind}-import`}
          ref={fileRef}
          type='file'
          multiple
          onChange={(e) => void importFiles(e.target.files)}
        />
      </div>
      {importNote ? (
        <p className='text-11 text-gray-9' role='status'>
          {importNote}
        </p>
      ) : null}

      <ConfirmDialog
        cancelLabel={t`Keep it`}
        confirmLabel={t`Delete`}
        description={t`This removes the ${noun} "${pendingName}" from the agent when you Save. It applies to every workflow that uses the agent.`}
        opened={Boolean(pendingDelete)}
        title={t`Delete this ${noun}?`}
        variant='danger'
        onCancel={() => setDeleteId(null)}
        onConfirm={() => {
          onChange(items.filter((i) => i.id !== deleteId))
          setDeleteId(null)
        }}
      />
    </div>
  )
}
