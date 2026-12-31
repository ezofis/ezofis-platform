import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import type { Option } from '@/types/option'
import { requestApi } from '@/api/requests/requests'
import InputNumber from '@/components/base/inputs/InputNumber'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import Combobox from '@/components/base/inputs/select/Combobox'
import useWorkflowStore from '@/pages/workflows/stores/useWorkflowStore'
import { formFieldLabels } from '../../utils/classificationNode'
import {
  DEFAULT_PAGES,
  MAX_PAGES,
  type PromptAgentReads,
} from '../../utils/promptAgentNode'
import PanelCard from '../panel-shell/PanelCard'

/** What the prompt gets to read: files and their pages, form fields and the email. */
export default function PromptAgentReadsCard({
  reads = {},
  onChange,
}: {
  reads: PromptAgentReads | undefined
  onChange: (reads: PromptAgentReads) => void
}) {
  const { t } = useLingui()
  const formId = useWorkflowStore((s) => s.form)
  const [search, setSearch] = useState('')
  const change = (next: PromptAgentReads) => onChange({ ...reads, ...next })

  const { data: labels = [], isError } = useQuery({
    enabled: Boolean(formId) && Boolean(reads.form),
    queryKey: ['classification-form-fields', formId],
    queryFn: async () =>
      formFieldLabels((await requestApi.getForm(String(formId)))?.formJson),
  })
  const fields: Option[] = [
    ...new Set([...labels, ...(reads.fields ?? [])]),
  ].map((label) => ({ id: label, name: label }))
  const files = [
    { id: 'newest', name: t`Newest file` },
    { id: 'all', name: t`All attachments` },
  ]

  return (
    <PanelCard
      description={t`All attachments means the newest 5. The original email file is read only when there is no other file.`}
      title={t`What the prompt reads`}
    >
      <InputSegmentedControl
        options={files}
        shape='rounded'
        value={files[reads.allFiles ? 1 : 0]}
        onChange={(o) => change({ allFiles: o.id === 'all' })}
      />
      <InputNumber
        allowDecimal={false}
        description={t`From the first page, ${MAX_PAGES} at most. More pages take longer and cost more.`}
        label={t`Pages of each file`}
        max={MAX_PAGES}
        min={1}
        value={reads.pages ?? DEFAULT_PAGES}
        withControls
        onChange={(value) => {
          const pages = Number(value)
          if (pages >= 1 && pages <= MAX_PAGES) change({ pages })
        }}
      />
      <InputSwitch
        checked={Boolean(reads.form)}
        label={t`Form fields`}
        onChange={(form) => change({ form })}
      />
      {reads.form && formId ? (
        <Combobox
          aria-label={t`Form fields to read`}
          placeholder={t`All filled fields`}
          search={search}
          value={fields.filter((o) => reads.fields?.includes(String(o.id)))}
          variant='multiple'
          clearable
          searchable
          options={fields.filter((o) =>
            o.name.toLowerCase().includes(search.trim().toLowerCase()),
          )}
          onChange={(chosen: Option[]) =>
            change({ fields: chosen.map((o) => String(o.id)) })
          }
          onSearch={setSearch}
        />
      ) : null}
      {isError ? (
        <p className='text-12 text-wf-error'>
          {t`The form fields could not be loaded.`}
        </p>
      ) : null}
      <InputSwitch
        checked={Boolean(reads.email)}
        label={t`Email subject, sender and body`}
        onChange={(email) => change({ email })}
      />
    </PanelCard>
  )
}
