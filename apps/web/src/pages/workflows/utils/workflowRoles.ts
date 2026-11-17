/**
 * Workflow-wide people (`settings.general.coordinator` / `settings.general.superuser`),
 * saved as a list of tenant user ids. Older workflows hold `[]`, or objects with an `id`.
 */
export const normalizeWorkflowUserIds = (value: unknown): string[] => {
  if (!Array.isArray(value)) return []
  const ids = value
    .map((entry) =>
      entry && typeof entry === 'object'
        ? String((entry as { id?: unknown }).id ?? '')
        : String(entry ?? ''),
    )
    .map((id) => id.trim())
    .filter(Boolean)
  return Array.from(new Set(ids))
}
