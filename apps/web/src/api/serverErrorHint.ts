/**
 * A crashed API call answers "Something went wrong" plus a correlation id.
 * Put the id in the message people see and log which call it was, so the
 * next report of a failure can be matched to the server log.
 */
export function addServerErrorHint(error: {
  config?: { method?: string; url?: string }
  response?: { data?: unknown; status?: number }
}): void {
  const status = error.response?.status ?? 0
  if (status < 500) return

  const data = error.response?.data as
    { code?: string; correlationId?: string; error?: string } | undefined
  const reference = data?.correlationId

  console.error(
    '[server error]',
    error.config?.method?.toUpperCase(),
    // No query string: it can carry what the person typed.
    error.config?.url?.split('?')[0],
    status,
    data?.code ?? '',
    reference ?? '',
  )

  if (data?.error && reference && !data.error.includes(reference)) {
    data.error = `${data.error} (ref ${reference})`
  }
}
