/**
 * "Review by how the request arrived": a step can show only some of its action
 * buttons, depending on the route that brought the request to it. Saved on the
 * step as `settings.routeButtonRules`; with nothing saved every button shows.
 */
export interface RouteButtonRule {
  /** Outgoing rules (buttons) of this step that are not shown. */
  hiddenButtonIds: string[]
  /** The incoming rule (route into this step) the choice applies to. */
  routeId: string
}

/** One flow row of GET …/instances/{id}/history. */
export interface RouteHistoryRow {
  activityId?: null | string
  review?: null | string
  sequence?: number
}

/** A rule (connection) of the saved workflow JSON. */
export interface WorkflowRule {
  action?: string
  buttonColor?: string
  from?: string
  fromBlockId?: string
  id?: number | string
  proceedAction?: string
  to?: string
  toBlockId?: string
}

export const readRouteButtonRules = (value: unknown): RouteButtonRule[] =>
  Array.isArray(value)
    ? value.filter(
        (r): r is RouteButtonRule =>
          typeof r?.routeId === 'string' && Array.isArray(r?.hiddenButtonIds),
      )
    : []

/** The saved choices with one route's hidden buttons replaced. */
export const setHiddenButtons = (
  saved: RouteButtonRule[],
  routeId: string,
  hiddenButtonIds: string[],
): RouteButtonRule[] => {
  const others = saved.filter((r) => r.routeId !== routeId)
  return hiddenButtonIds.length
    ? [...others, { hiddenButtonIds, routeId }]
    : others
}

const labelOf = (rule: WorkflowRule) =>
  String(rule.proceedAction || rule.action || 'Submit')
const fromOf = (rule: WorkflowRule) =>
  String(rule.fromBlockId || rule.from || '')
const toOf = (rule: WorkflowRule) => String(rule.toBlockId || rule.to || '')

/** Same matching the API uses: case and spacing aside, Approve = Approved. */
const normalize = (value: string) => {
  const text = value.trim().replace(/\s+/g, ' ').toLowerCase()
  if (text === 'approved') return 'approve'
  if (text === 'rejected') return 'reject'
  return text
}

/**
 * The history row that sent the request to the step it is on now: the last
 * acted row before the step's open (not yet acted) row. Undefined when the
 * history does not show the open row, so a stale list never hides anything.
 */
export const findArrivalRow = (
  rows: RouteHistoryRow[],
  activityId: string,
): RouteHistoryRow | undefined => {
  const ordered = [...rows].sort(
    (a, b) => (a.sequence ?? 0) - (b.sequence ?? 0),
  )
  let open = false
  // Newest first: the open row of this step, then the last acted row before it.
  for (const row of ordered.reverse()) {
    const review = normalize(row.review || '')
    if (!open) open = String(row.activityId) === activityId && review === ''
    else if (review !== '' && review !== 'forward') return row
  }
  return undefined
}

/**
 * Labels (normalized) of the buttons the step must not show for the way the
 * request arrived. Empty when nothing is set or the route is not known.
 */
export const getHiddenButtonLabels = ({
  activityId,
  rows,
  rules,
  saved,
}: {
  activityId: string
  rows: RouteHistoryRow[]
  rules: WorkflowRule[]
  saved: RouteButtonRule[]
}): Set<string> => {
  const none = new Set<string>()
  const arrival = findArrivalRow(rows, activityId)
  if (!arrival) return none

  const routes = rules.filter(
    (r) =>
      toOf(r) === activityId &&
      fromOf(r) === String(arrival.activityId) &&
      normalize(labelOf(r)) === normalize(arrival.review || ''),
  )
  if (!routes.length) return none

  // Two routes can share a label: hide only what every one of them hides.
  const hiddenPerRoute = routes.map(
    (route) =>
      saved.find((s) => s.routeId === String(route.id))?.hiddenButtonIds ?? [],
  )
  const outgoing = rules.filter((r) => fromOf(r) === activityId)
  const shown: string[] = []
  const hidden: string[] = []
  for (const rule of outgoing) {
    const id = String(rule.id)
    const isHidden = hiddenPerRoute.every((ids) => ids.includes(id))
    const bucket = isHidden ? hidden : shown
    bucket.push(normalize(labelOf(rule)))
  }
  // Never leave the step without a button.
  if (!shown.length) return none
  return new Set(hidden.filter((label) => !shown.includes(label)))
}

/**
 * The first step's own buttons for the New request page, in builder order.
 * Empty with fewer than two, where the page keeps its single Submit.
 */
export const getStartButtons = (
  blocks: { id?: number | string; type?: string }[],
  rules: WorkflowRule[],
): { color?: string; label: string }[] => {
  const start = blocks.find((b) => b.type === 'START')
  if (!start) return []
  const buttons = new Map<string, { color?: string; label: string }>()
  for (const rule of rules) {
    if (fromOf(rule) !== String(start.id)) continue
    const label = labelOf(rule)
    const key = normalize(label)
    if (!buttons.has(key)) buttons.set(key, { color: rule.buttonColor, label })
  }
  return buttons.size > 1 ? [...buttons.values()] : []
}

export const withoutHiddenButtons = <T extends { value?: unknown }>(
  actions: T[],
  hidden: Set<string>,
): T[] =>
  hidden.size
    ? actions.filter((a) => !hidden.has(normalize(String(a.value || ''))))
    : actions
