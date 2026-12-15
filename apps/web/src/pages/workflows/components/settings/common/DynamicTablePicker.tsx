import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import type { Option } from '@/types/option'
import { listDataTables } from '@/api/v6/dataTables'
import Button from '@/components/base/button/Button'
import InputSelect from '@/components/base/inputs/InputSelect'
import useDataTableSummary from './useDataTableSummary'

/** Picks a table of Settings > Tables for the agent to read. */
export default function DynamicTablePicker({
  linked,
  onAdd,
  onCancel,
}: {
  /** Ids already linked. */
  linked: string[]
  onAdd: (table: { id: string; name: string }) => Promise<void>
  onCancel: () => void
}) {
  const { t } = useLingui()
  const [picked, setPicked] = useState<null | Option>(null)
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const tables = useQuery({
    queryFn: listDataTables,
    queryKey: ['data-tables'],
  })
  const summary = useDataTableSummary()
  // Each choice says what is inside, so tables with similar names can be told apart.
  const options = (tables.data ?? [])
    .filter((x) => !linked.includes(x.id))
    .map((x): Option => ({
      description: summary(x, { columns: true }),
      id: x.id,
      name: x.name,
    }))

  const add = async () => {
    if (!picked) return
    setBusy(true)
    setProblem('')
    try {
      await onAdd({ id: String(picked.id), name: picked.name })
    } catch (error) {
      const issues = (error as { issues?: { message: string }[] }).issues
      setProblem(
        issues?.map((i) => i.message).join(' ') ||
          t`The table could not be added.`,
      )
      setBusy(false)
    }
  }

  return (
    <div className='space-y-3' data-testid='dynamic-table-picker'>
      <InputSelect
        className='max-w-sm'
        label={t`Table from Settings`}
        options={options}
        value={picked}
        onChange={setPicked}
      />
      <p className='text-11 text-gray-9'>
        {t`Changes to the rows reach every agent that uses the table at once, without publishing.`}{' '}
        <Link
          className='text-primary-11 underline'
          search={{ page: 'tables' }}
          to='/settings'
        >
          {t`Create or edit tables in Settings`}
        </Link>
      </p>
      {tables.isError ? (
        <p className='text-12 text-red-10' role='alert'>
          {t`The tables could not be loaded.`}
        </p>
      ) : null}
      {problem ? (
        <p className='text-12 text-red-10' role='alert'>
          {problem}
        </p>
      ) : null}
      <div className='flex gap-2'>
        <Button
          data-testid='dynamic-table-add'
          disabled={!picked}
          label={t`Add table`}
          loading={busy}
          size='xs'
          onClick={() => void add()}
        />
        <Button
          color='gray'
          label={t`Cancel`}
          size='xs'
          variant='ghost'
          onClick={onCancel}
        />
      </div>
    </div>
  )
}
