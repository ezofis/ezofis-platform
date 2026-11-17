import { useMemo } from 'react'
import cn from '@/utils/cn'
import { diffLines } from '../../../utils/agentDraftModel'

/** Before/after text, changed lines marked with colour and a +/- sign. */
export default function AgentTextDiff({
  after,
  before,
}: {
  after: string
  before: string
}) {
  const lines = useMemo(() => diffLines(before, after), [before, after])
  return (
    <div
      className='max-h-64 overflow-auto rounded-lg border border-gray-3 bg-surface-muted py-1 font-mono text-11'
      data-testid='agent-text-diff'
    >
      {lines.map((line, i) => (
        <div
          data-kind={line.kind}
          key={i}
          className={cn(
            'flex gap-2 px-2 break-words whitespace-pre-wrap',
            line.kind === 'add' && 'bg-green-3 text-green-11',
            line.kind === 'remove' && 'bg-red-3 text-red-11 line-through',
            line.kind === 'same' && 'text-gray-10',
          )}
        >
          <span className='w-3 shrink-0 select-none' aria-hidden>
            {line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ''}
          </span>
          <span className='min-w-0'>{line.text || ' '}</span>
        </div>
      ))}
    </div>
  )
}

/** A unified text diff from the server (`---`/`+++`/`@@` header lines are hidden). */
export function AgentUnifiedDiff({ diff }: { diff: string }) {
  const lines = diff.split('\n').filter((l) => l && !/^(---|\+\+\+|@@)/.test(l))
  return (
    <div
      className='max-h-64 overflow-auto rounded-lg border border-gray-3 bg-surface-muted py-1 font-mono text-11'
      data-testid='agent-unified-diff'
    >
      {lines.map((line, i) => {
        const kind = line.startsWith('+')
          ? 'add'
          : line.startsWith('-')
            ? 'remove'
            : 'same'
        return (
          <div
            data-kind={kind}
            key={i}
            className={cn(
              'flex gap-2 px-2 break-words whitespace-pre-wrap',
              kind === 'add' && 'bg-green-3 text-green-11',
              kind === 'remove' && 'bg-red-3 text-red-11 line-through',
              kind === 'same' && 'text-gray-10',
            )}
          >
            <span className='w-3 shrink-0 select-none' aria-hidden>
              {kind === 'same' ? '' : line[0]}
            </span>
            <span className='min-w-0'>
              {kind === 'same' ? line.replace(/^ /, '') : line.slice(1) || ' '}
            </span>
          </div>
        )
      })}
    </div>
  )
}
