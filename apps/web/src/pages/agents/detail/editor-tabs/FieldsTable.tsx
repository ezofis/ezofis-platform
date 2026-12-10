import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { AgentValidationError, agentDraftApi } from '@/api/v6/agentDraft'
import {
  fetchOutputFields,
  fieldName,
  OUTPUT_TYPES,
  type OutputField,
  type OutputFieldType,
} from '@/api/v6/agentOutputFields'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputText from '@/components/base/inputs/InputText'
import Skeleton from '@/components/base/Skeleton'
import Table from '@/components/base/table/Table'
import showToast from '@/components/base/toast/showToast'
import SettingCard from '@/pages/workflows/components/settings/common/SettingCard'
import {
  agentDraftKey,
  agentHistoryKey,
} from '@/pages/workflows/hooks/useAgentDraftEditor'
import type { AgentTabProps } from '../tabs'

const HEAD =
  'border-b border-gray-3 px-2 py-1.5 text-left text-12 font-medium text-gray-10'
const CELL = 'border-b border-gray-3 px-2 py-1.5 align-middle'

const outputKey = (slug: string) => ['agent-output-fields', slug]

/** The plain fields the agent gives back, as a table: add, describe, retype and remove rows (own Save). */
export default function FieldsTable({
  slug,
  onClose,
}: AgentTabProps & { onClose?: () => void }) {
  const { t } = useLingui()
  const client = useQueryClient()
  const loaded = useQuery({
    queryFn: () => fetchOutputFields(slug),
    queryKey: outputKey(slug),
  })
  // null: nothing changed yet, show what the server has.
  const [draft, setDraft] = useState<null | OutputField[]>(null)
  const [name, setName] = useState('')
  const [group, setGroup] = useState<null | string>(null)
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState('')

  const fields = draft ?? loaded.data?.fields ?? []
  const groups = [
    ...new Set(
      (loaded.data?.fields ?? []).map((f) =>
        f.path.includes('.') ? f.path.split('.')[0] : '',
      ),
    ),
  ]
  const target = group ?? groups.find((g) => g !== '') ?? ''
  const added = fieldName(name)
  const addedPath = target ? `${target}.${added}` : added
  const taken = fields.some((f) => f.path === addedPath)

  const typeOptions = [
    { id: 'string', name: t`Text` },
    { id: 'number', name: t`Number` },
    { id: 'integer', name: t`Whole number` },
    { id: 'boolean', name: t`Yes or no` },
  ]
  const groupOptions = groups.map((g) => ({
    id: g,
    name: g || t`Top level`,
  }))

  const change = (path: string, patch: Partial<OutputField>) =>
    setDraft(fields.map((f) => (f.path === path ? { ...f, ...patch } : f)))

  const add = () => {
    setDraft([
      ...fields,
      { description: '', locked: null, path: addedPath, type: 'string' },
    ])
    setName('')
  }

  const save = async () => {
    if (!loaded.data) return
    setSaving(true)
    setProblem('')
    try {
      const result = await agentDraftApi.saveSection(
        slug,
        'output',
        {
          fields: fields.map(({ description, path, type }) => ({
            description,
            path,
            type,
          })),
        },
        loaded.data.etag,
      )
      await client.invalidateQueries({ queryKey: outputKey(slug) })
      void client.invalidateQueries({ queryKey: agentDraftKey(slug) })
      void client.invalidateQueries({ queryKey: agentHistoryKey(slug) })
      setDraft(null)
      showToast({
        message: result.unchanged ? t`Nothing changed.` : t`Fields saved.`,
        variant: 'success',
      })
    } catch (error) {
      setProblem(
        error instanceof AgentValidationError
          ? error.issues.map((i) => i.message).join(' ')
          : t`The fields could not be saved. Reload the page and try again.`,
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <SettingCard
      description={t`The details this agent gives back. Describe a field to tell the agent what to put in it. Lists and fixed choices are not changed here.`}
      icon='lucide:list'
      title={t`Fields`}
    >
      {onClose && (
        <div className='flex justify-end'>
          <Button
            color='gray'
            label={t`Back`}
            size='xs'
            variant='ghost'
            onClick={onClose}
          />
        </div>
      )}
      {loaded.isLoading && <Skeleton className='h-32' />}
      {loaded.isError && (
        <Alert text={t`The fields could not be loaded.`} variant='red' />
      )}
      {problem && <Alert text={problem} variant='red' />}
      {loaded.data && (
        <Table data-testid='fields-table'>
          <thead>
            <tr>
              {[t`Field`, t`Type`, t`What to put here`, t`Used by`].map((h) => (
                <th className={HEAD} key={h} scope='col'>
                  {h}
                </th>
              ))}
              <th className={HEAD} scope='col'>
                <span className='sr-only'>{t`Remove`}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {fields.map((field) => (
              <tr data-testid='output-field' key={field.path}>
                <td className={`${CELL} font-medium text-gray-12`}>
                  {field.path}
                </td>
                <td className={`${CELL} w-40`}>
                  <InputSelect
                    options={
                      field.locked
                        ? typeOptions.filter((o) => o.id === field.type)
                        : typeOptions
                    }
                    value={
                      typeOptions.find((o) => o.id === field.type) ?? null
                    }
                    onChange={(v) => {
                      if (v && OUTPUT_TYPES.includes(v.id as OutputFieldType))
                        change(field.path, { type: v.id as OutputFieldType })
                    }}
                  />
                </td>
                <td className={`${CELL} w-1/2`}>
                  <InputText
                    value={field.description}
                    onChange={(description) =>
                      change(field.path, { description })
                    }
                  />
                </td>
                <td className={`${CELL} text-12 text-gray-10`}>
                  {field.locked ?? ''}
                </td>
                <td className={CELL}>
                  <Button
                    color='gray'
                    disabled={Boolean(field.locked)}
                    label={t`Remove`}
                    size='sm'
                    variant='outline'
                    onClick={() =>
                      setDraft(fields.filter((f) => f.path !== field.path))
                    }
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {loaded.data && (
        <>
          <div className='flex flex-wrap items-end gap-2'>
            <InputText label={t`New field`} value={name} onChange={setName} />
            {groupOptions.length > 1 && (
              <InputSelect
                label={t`Add it to`}
                options={groupOptions}
                value={groupOptions.find((o) => o.id === target) ?? null}
                onChange={(v) => setGroup(v ? String(v.id) : null)}
              />
            )}
            <Button
              color='gray'
              disabled={!added || taken}
              label={t`Add field`}
              size='sm'
              variant='outline'
              onClick={add}
            />
          </div>
          <div className='flex gap-2'>
            <Button
              disabled={draft === null}
              label={t`Save fields`}
              loading={saving}
              size='sm'
              onClick={() => void save()}
            />
            {draft !== null && (
              <Button
                color='gray'
                label={t`Undo changes`}
                size='sm'
                variant='outline'
                onClick={() => {
                  setDraft(null)
                  setProblem('')
                }}
              />
            )}
          </div>
        </>
      )}
    </SettingCard>
  )
}
