import { parseUtcDate } from '@/utils/utcDate'
import useNowTicker from '../utils/useNowTicker'

/** 45s ago, 12m 05s ago, 4h 05m 12s ago, 1d 3h 20m ago. */
const formatLiveRunning = (ms: number) => {
  if (!Number.isFinite(ms)) return ''
  const total = Math.max(0, Math.floor(ms / 1000))
  const days = Math.floor(total / 86400)
  const hours = Math.floor((total % 86400) / 3600)
  const mins = Math.floor((total % 3600) / 60)
  const secs = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  if (days > 0) return `${days}d ${hours}h ${pad(mins)}m ago`
  if (hours > 0) return `${hours}h ${pad(mins)}m ${pad(secs)}s ago`
  if (mins > 0) return `${mins}m ${pad(secs)}s ago`
  return `${secs}s ago`
}

/** Time since `date`, ticking every second (no refresh needed). */
const LiveRunningTime = ({ date }: { date: unknown }) => {
  const parsed = date ? parseUtcDate(date as string) : null
  const now = useNowTicker(Boolean(parsed))
  if (!parsed) return null
  return (
    <span className='tabular-nums'>
      {formatLiveRunning(Math.abs(now - parsed.getTime()))}
    </span>
  )
}

export default LiveRunningTime
