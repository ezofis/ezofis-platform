import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import { agentDataApi, type VariantForm } from '@/api/v6/agentData'
import Button from '@/components/base/button/Button'
import Modal from '@/components/base/Modal'
import { splitList } from '../../../utils/agentDataModel'

interface Props {
  initial: VariantForm
  opened: boolean
  slug: string
  /** Names of the agent's tables, for picking product codes. */
  tables: string[]
  onApply: (row: Record<string, string>, summary: string) => void
  onClose: () => void
}

const field = 'w-full rounded-md border border-gray-4 px-2 py-1 text-12'

export const blankVariantForm = (
  variant: number | string = 2,
): VariantForm => ({
  action: 'add',
  add_category: '',
  add_codes: [],
  applies_when: {
    facts_false: [],
    facts_true: [],
    has_categories: [],
    missing_categories: [],
  },
  built_from: { category: '', code_pattern: '' },
  key: '',
  never_use: { pattern: '', reason: '' },
  no_option_text: '',
  note: '',
  order: 1,
  place: 'append',
  quantity_multiplier: '',
  remove_category: '',
  rule_ids: [],
  title: '',
  variant,
})

/** One option rule filled in by form: when it applies, when it never applies, what to add or replace. No patterns or JSON shown as code. */
export default function AgentVariantRuleForm({
  initial,
  opened,
  slug,
  tables,
  onApply,
  onClose,
}: Props) {
  const { t } = useLingui()
  const [f, setF] = useState<VariantForm>(initial)
  const [codes, setCodes] = useState(initial.add_codes.join(' | '))
  const [problems, setProblems] = useState<string[]>([])
  const [pick, setPick] = useState('')
  const [q, setQ] = useState('')
  const [found, setFound] = useState<Array<Record<string, unknown>>>([])
  const set = (patch: Partial<VariantForm>) => setF({ ...f, ...patch })
  const words = (
    key: 'facts_false' | 'facts_true' | 'has_categories' | 'missing_categories',
  ) => ({
    value: f.applies_when[key].join(' '),
    onChange: (v: string) =>
      set({ applies_when: { ...f.applies_when, [key]: splitList(v) } }),
  })

  const search = async (name: string, text: string) => {
    setPick(name)
    setQ(text)
    if (!name) return setFound([])
    try {
      setFound((await agentDataApi.searchRows(slug, name, text)).rows)
    } catch {
      setFound([])
    }
  }

  const apply = async () => {
    const form: VariantForm = {
      ...f,
      add_codes: codes
        .split('|')
        .map((c) => c.trim())
        .filter(Boolean),
    }
    try {
      const out = await agentDataApi.variantPreview(slug, form)
      if (!out.ok) return setProblems(out.problems)
      setProblems([])
      onApply(out.row, out.summary)
      onClose()
    } catch {
      setProblems([t`The rule could not be checked. Try again.`])
    }
  }

  const L = ({
    children,
    hint,
    label,
  }: {
    children: React.ReactNode
    hint?: string
    label: string
  }) => (
    <label className='block space-y-0.5'>
      <span className='text-12 font-medium text-gray-12'>{label}</span>
      {children}
      {hint ? <span className='block text-11 text-gray-9'>{hint}</span> : null}
    </label>
  )

  return (
    <Modal opened={opened} width={640} onClose={onClose}>
      <div
        className='max-h-[80vh] space-y-3 overflow-auto p-5'
        data-testid='agent-variant-form'
      >
        <div className='text-15 font-medium text-gray-12'>{t`Option rule`}</div>
        <div className='grid grid-cols-1 gap-2.5 sm:grid-cols-3'>
          <L label={t`Rule id`}>
            <input
              className={field}
              data-testid='vf-key'
              value={f.key}
              onChange={(e) => set({ key: e.target.value })}
            />
          </L>
          <L hint={t`Quote 2, Quote 3 … (from 2)`} label={t`Option number`}>
            <input
              className={field}
              data-testid='vf-variant'
              value={String(f.variant)}
              onChange={(e) => set({ variant: e.target.value })}
            />
          </L>
          <L hint={t`Rules of one option run in this order`} label={t`Step`}>
            <input
              className={field}
              value={String(f.order)}
              onChange={(e) => set({ order: e.target.value })}
            />
          </L>
        </div>
        <L label={t`Name`}>
          <input
            className={field}
            data-testid='vf-title'
            value={f.title}
            onChange={(e) => set({ title: e.target.value })}
          />
        </L>
        <L label={t`What it does`}>
          <select
            className={field}
            data-testid='vf-action'
            value={f.action}
            onChange={(e) =>
              set({ action: e.target.value as VariantForm['action'] })
            }
          >
            <option value='add'>{t`Add lines`}</option>
            <option value='replace'>{t`Replace lines`}</option>
            <option value='manual'>{t`A person builds it (not derived automatically)`}</option>
          </select>
        </L>

        {f.action !== 'manual' ? (
          <>
            <div className='space-y-2 rounded-lg border border-gray-3 p-2.5'>
              <div className='text-12 font-medium text-gray-12'>{t`When it applies`}</div>
              <L
                hint={t`Separate with spaces`}
                label={t`The quote has lines of these categories`}
              >
                <input
                  className={field}
                  data-testid='vf-has'
                  value={words('has_categories').value}
                  onChange={(e) =>
                    words('has_categories').onChange(e.target.value)
                  }
                />
              </L>
              <L label={t`These facts are true`}>
                <input
                  className={field}
                  data-testid='vf-facts-true'
                  value={words('facts_true').value}
                  onChange={(e) => words('facts_true').onChange(e.target.value)}
                />
              </L>
            </div>
            <div className='space-y-2 rounded-lg border border-gray-3 p-2.5'>
              <div className='text-12 font-medium text-gray-12'>{t`When it never applies`}</div>
              <L label={t`The quote already has lines of these categories`}>
                <input
                  className={field}
                  data-testid='vf-missing'
                  value={words('missing_categories').value}
                  onChange={(e) =>
                    words('missing_categories').onChange(e.target.value)
                  }
                />
              </L>
              <L label={t`These facts are true`}>
                <input
                  className={field}
                  value={words('facts_false').value}
                  onChange={(e) =>
                    words('facts_false').onChange(e.target.value)
                  }
                />
              </L>
            </div>
            <div className='space-y-2 rounded-lg border border-gray-3 p-2.5'>
              <div className='text-12 font-medium text-gray-12'>
                {f.action === 'replace' ? t`What to replace` : t`What to add`}
              </div>
              <div className='grid grid-cols-1 gap-2.5 sm:grid-cols-2'>
                <L label={t`Built from lines of category`}>
                  <input
                    className={field}
                    data-testid='vf-source'
                    value={f.built_from.category}
                    onChange={(e) =>
                      set({
                        built_from: {
                          ...f.built_from,
                          category: e.target.value,
                        },
                      })
                    }
                  />
                </L>
                <L
                  hint={t`Optional. Names a part of the code you can reuse below as {name}.`}
                  label={t`Only lines whose code matches`}
                >
                  <input
                    className={field}
                    data-testid='vf-pattern'
                    value={f.built_from.code_pattern}
                    onChange={(e) =>
                      set({
                        built_from: {
                          ...f.built_from,
                          code_pattern: e.target.value,
                        },
                      })
                    }
                  />
                </L>
              </div>
              <L
                hint={t`Separate alternatives with | ; the first one found in the price table is used.`}
                label={t`Product codes to add`}
              >
                <input
                  className={field}
                  data-testid='vf-codes'
                  value={codes}
                  onChange={(e) => setCodes(e.target.value)}
                />
              </L>
              <div className='rounded-md bg-surface-muted p-2'>
                <div className='mb-1 text-11 text-gray-10'>{t`Pick a code from a table`}</div>
                <div className='flex gap-1.5'>
                  <select
                    aria-label={t`Table`}
                    className={field}
                    value={pick}
                    onChange={(e) => void search(e.target.value, q)}
                  >
                    <option value=''>{t`Choose a table…`}</option>
                    {tables.map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                  <input
                    aria-label={t`Search`}
                    className={field}
                    placeholder={t`Search`}
                    value={q}
                    onChange={(e) => void search(pick, e.target.value)}
                  />
                </div>
                <ul className='mt-1 max-h-24 space-y-0.5 overflow-auto'>
                  {found.map((r, i) => {
                    const code = String(Object.values(r)[0] ?? '')
                    return (
                      <li key={i}>
                        <button
                          className='w-full truncate rounded px-1.5 py-0.5 text-left text-11 hover:bg-surface-hover'
                          type='button'
                          onClick={() =>
                            setCodes(codes.trim() ? `${codes} | ${code}` : code)
                          }
                        >
                          {Object.values(r)
                            .filter((v) => v !== null && v !== '')
                            .slice(0, 3)
                            .join(' · ')}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </div>
              <div className='grid grid-cols-1 gap-2.5 sm:grid-cols-3'>
                <L label={t`Category of the new lines`}>
                  <input
                    className={field}
                    value={f.add_category}
                    onChange={(e) => set({ add_category: e.target.value })}
                  />
                </L>
                <L
                  hint={t`1 = same as the source`}
                  label={t`Quantity multiplier`}
                >
                  <input
                    className={field}
                    value={String(f.quantity_multiplier)}
                    onChange={(e) =>
                      set({ quantity_multiplier: e.target.value })
                    }
                  />
                </L>
                <L label={t`Where to put them`}>
                  <select
                    className={field}
                    value={f.place}
                    onChange={(e) => set({ place: e.target.value })}
                  >
                    <option value='append'>{t`End of the quote`}</option>
                    <option value='after_source'>{t`Below the source line`}</option>
                  </select>
                </L>
              </div>
              {f.action === 'replace' ? (
                <L label={t`Remove lines of category`}>
                  <input
                    className={field}
                    data-testid='vf-remove'
                    value={f.remove_category}
                    onChange={(e) => set({ remove_category: e.target.value })}
                  />
                </L>
              ) : null}
              <div className='grid grid-cols-1 gap-2.5 sm:grid-cols-2'>
                <L label={t`Never use codes matching`}>
                  <input
                    className={field}
                    value={f.never_use.pattern}
                    onChange={(e) =>
                      set({
                        never_use: { ...f.never_use, pattern: e.target.value },
                      })
                    }
                  />
                </L>
                <L label={t`Why not`}>
                  <input
                    className={field}
                    value={f.never_use.reason}
                    onChange={(e) =>
                      set({
                        never_use: { ...f.never_use, reason: e.target.value },
                      })
                    }
                  />
                </L>
              </div>
              <L label={t`Note on the added lines`}>
                <input
                  className={field}
                  value={f.note}
                  onChange={(e) => set({ note: e.target.value })}
                />
              </L>
            </div>
          </>
        ) : null}
        <L
          hint={t`Separate with spaces`}
          label={t`Rule book ids that allow this`}
        >
          <input
            className={field}
            value={f.rule_ids.join(' ')}
            onChange={(e) => set({ rule_ids: splitList(e.target.value) })}
          />
        </L>
        <L label={t`Text shown when no option applies`}>
          <input
            className={field}
            value={f.no_option_text}
            onChange={(e) => set({ no_option_text: e.target.value })}
          />
        </L>
        {problems.length ? (
          <ul
            className='list-disc space-y-0.5 pl-4 text-12 text-red-10'
            data-testid='vf-problems'
            role='alert'
          >
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        ) : null}
        <div className='flex justify-end gap-2'>
          <Button
            color='gray'
            label={t`Cancel`}
            variant='ghost'
            onClick={onClose}
          />
          <Button
            data-testid='vf-apply'
            label={t`Done`}
            onClick={() => void apply()}
          />
        </div>
      </div>
    </Modal>
  )
}
