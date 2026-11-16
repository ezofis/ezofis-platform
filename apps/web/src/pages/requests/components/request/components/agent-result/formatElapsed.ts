/** 4s, 1m 05s */
export const formatElapsed = (ms: number) => {
  const total = Math.max(1, Math.round(ms / 1000))
  if (total < 60) return `${total}s`
  const minutes = Math.floor(total / 60)
  const seconds = String(total % 60).padStart(2, '0')
  return `${minutes}m ${seconds}s`
}
