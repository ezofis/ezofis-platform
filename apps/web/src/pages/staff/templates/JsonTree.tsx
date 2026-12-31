import { useState } from 'react'
import Icon from '@/components/base/icon/Icon'

type Props = { depth?: number; label?: string; value: unknown }

const isBranch = (v: unknown): v is Record<string, unknown> | unknown[] =>
  typeof v === 'object' && v !== null

const scalar = (v: unknown) => {
  if (typeof v === 'string') {
    return <span className='text-green-11'>"{v}"</span>
  }
  if (typeof v === 'number') return <span className='text-primary-11'>{v}</span>
  if (typeof v === 'boolean') {
    return <span className='text-secondary-11'>{String(v)}</span>
  }
  return <span className='text-gray-10'>null</span>
}

/** A collapsible view of a JSON value: click a { } or [ ] row to open or close it. */
export default function JsonTree({ depth = 0, label, value }: Props) {
  const [open, setOpen] = useState(depth < 2)
  const name = label !== undefined && (
    <span className='text-gray-12'>{label}: </span>
  )

  if (!isBranch(value)) {
    return (
      <div className='py-0.5 pl-5'>
        {name}
        {scalar(value)}
      </div>
    )
  }

  const isArray = Array.isArray(value)
  const entries: [string, unknown][] = isArray
    ? value.map((v, i) => [String(i), v])
    : Object.entries(value)

  return (
    <div>
      <button
        className='flex items-center gap-1 rounded py-0.5 text-left hover:bg-gray-3'
        type='button'
        onClick={() => setOpen((v) => !v)}
      >
        <Icon
          className='size-4 shrink-0 text-gray-10'
          name={open ? 'lucide:chevron-down' : 'lucide:chevron-right'}
        />
        {name}
        <span className='font-semibold text-primary-11'>
          {isArray ? '[ ]' : '{ }'}
        </span>
        <span className='text-12 text-gray-10'>
          {entries.length} {isArray ? 'items' : 'keys'}
        </span>
      </button>
      {open && (
        <div className='ml-2 border-l border-gray-4 pl-2'>
          {entries.map(([k, v]) => (
            <JsonTree
              depth={depth + 1}
              key={k}
              label={isArray ? `[${k}]` : k}
              value={v}
            />
          ))}
        </div>
      )}
    </div>
  )
}
