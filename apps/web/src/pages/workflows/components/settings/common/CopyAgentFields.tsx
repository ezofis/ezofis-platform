import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import type { Option } from '@/types/option'
import { getAgentsOverview } from '@/api/v6/agentLifecycle'
import { fetchOutputFields } from '@/api/v6/agentOutputFields'
import Button from '@/components/base/button/Button'
import InputSelect from '@/components/base/inputs/InputSelect'
import type { NewField } from './NewFieldGrid'

/** Fills a new field table with the fields of one of another agent's tables. It is a copy: nothing stays linked. */
export default function CopyAgentFields({
  slug,
  onCopy,
}: {
  slug: string
  onCopy: (table: string, fields: NewField[]) => void
}) {
  const { t } = useLingui()
  const [open, setOpen] = useState(false)
  const [agent, setAgent] = useState<null | Option>(null)
  const agents = useQuery({
    enabled: open,
    queryFn: getAgentsOverview,
    queryKey: ['agents-overview'],
  })
  const output = useQuery({
    enabled: Boolean(agent),
    queryKey: ['agent-output-fields', agent?.id],
    retry: false,
    queryFn: () => fetchOutputFields(String(agent?.id)),
  })
  const all = output.data?.fields ?? []
  const groupOf = (path: string) =>
    path.slice(0, Math.max(path.lastIndexOf('.'), 0))
  const groups = [...new Set(all.map((f) => groupOf(f.path)))]

  if (!open)
    return (
      <Button
        color='gray'
        data-testid='copy-agent-fields'
        icon='lucide:copy'
        label={t`Copy from another agent`}
        size='xs'
        variant='outline'
        onClick={() => setOpen(true)}
      />
    )

  const copy = (group: string) => {
    onCopy(
      group,
      all
        .filter((f) => groupOf(f.path) === group)
        .map((f) => ({
          description: f.description,
          name: f.path.slice(f.path.lastIndexOf('.') + 1),
          type: f.type,
        })),
    )
    setOpen(false)
    setAgent(null)
  }

  return (
    <div className='w-full space-y-2' data-testid='copy-agent-fields-panel'>
      <InputSelect
        className='max-w-sm'
        label={t`Agent to copy from`}
        value={agent}
        options={(agents.data ?? [])
          .filter((a) => a.slug !== slug)
          .map((a): Option => ({ id: a.slug, name: a.name }))}
        onChange={setAgent}
      />
      {agent && output.isError ? (
        <p className='text-12 text-red-10' role='alert'>
          {t`The fields could not be loaded.`}
        </p>
      ) : null}
      {agent && output.isSuccess && !all.length ? (
        <p className='text-11 text-gray-9'>{t`This agent has no fields.`}</p>
      ) : null}
      <div className='flex flex-wrap gap-2'>
        {groups.map((group) => (
          <Button
            key={group}
            label={group || t`Fields`}
            size='xs'
            variant='outline'
            onClick={() => copy(group)}
          />
        ))}
        <Button
          color='gray'
          label={t`Cancel`}
          size='xs'
          variant='ghost'
          onClick={() => setOpen(false)}
        />
      </div>
    </div>
  )
}
