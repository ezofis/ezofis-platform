import type { Edge, Node } from '@xyflow/react'
import { generateId } from '../../utils/generateId'
import { NODE_TOOL_TYPE } from '../../utils/nodeToolTypes'
import newMailStepData from '../../utils/skipJunkEmails'

/**
 * EZOFIS AI changes the canvas the way a click in the builder does: it adds,
 * deletes, connects and renames steps and sets panel options (node.data).
 * Nothing is stored until the user clicks the builder's own Save.
 */
export type BuilderAction =
  | {
      after: string
      name?: string
      op: 'add_step'
      ref?: string
      route?: string
      tool: string
      values?: Record<string, unknown>
    }
  | { from: string; op: 'connect'; route?: string; to: string }
  | { op: 'delete_step'; step: string }
  | { from: string; op: 'disconnect'; to: string }
  | { name: string; op: 'rename'; step: string }
  | { op: 'set'; step: string; values: Record<string, unknown> }
  | { from: string; op: 'set_route'; route: string; to: string }

/** What a new step looks like, as in the add-step menu. */
const STEP_LOOKS: Record<
  string,
  {
    description: string
    icon: string
    iconColor: string
    label: string
    nodeType?: string
  }
> = {
  [NODE_TOOL_TYPE.CLASSIFICATION_AGENT]: {
    description: 'Classify & route documents or requests',
    icon: 'lucide:tags',
    iconColor: '#8b5cf6',
    label: 'Classification Agent',
  },
  [NODE_TOOL_TYPE.CONDITION]: {
    description: 'Check logic conditions',
    icon: 'lucide:split',
    iconColor: '#f97316',
    label: 'Condition',
    nodeType: 'trigger',
  },
  [NODE_TOOL_TYPE.DOCUMENT_GENERATE_AGENT]: {
    description: 'Generate PDF documents from a template',
    icon: 'lucide:file-text',
    iconColor: '#4f46e5',
    label: 'Document Generator',
  },
  [NODE_TOOL_TYPE.END]: {
    description: 'Mark this branch as complete',
    icon: 'lucide:party-popper',
    iconColor: 'var(--color-secondary-9)',
    label: 'End',
    nodeType: 'end',
  },
  [NODE_TOOL_TYPE.FTP_AGENT]: {
    description: 'File Transfer Protocol',
    icon: 'lucide:server',
    iconColor: '#7c3aed',
    label: 'FTP Agent',
  },
  [NODE_TOOL_TYPE.GMAIL]: {
    description: 'Gmail, Outlook (Microsoft 365) or IMAP',
    icon: 'lucide:mail',
    iconColor: '#8300e6',
    label: 'Email intake',
  },
  [NODE_TOOL_TYPE.KYC_AGENT]: {
    description: 'Verify identity & compliance documents',
    icon: 'lucide:shield-check',
    iconColor: '#d97706',
    label: 'KYC Agent',
  },
  [NODE_TOOL_TYPE.MANUAL_USER]: {
    description: 'Trigger manually by user',
    icon: 'lucide:user',
    iconColor: '#ec4899',
    label: 'Human task',
    nodeType: 'trigger',
  },
  [NODE_TOOL_TYPE.OCR_AGENT]: {
    description: 'Extract text from images/PDFs',
    icon: 'lucide:scan-text',
    iconColor: '#2563eb',
    label: 'OCR Agent',
  },
  [NODE_TOOL_TYPE.OUTLOOK]: {
    description: 'Gmail, Outlook (Microsoft 365) or IMAP',
    icon: 'lucide:mail',
    iconColor: '#8300e6',
    label: 'Email intake',
  },
  [NODE_TOOL_TYPE.PROCUREMENT_AGENT]: {
    description: 'Automate requisitions & vendor POs',
    icon: 'lucide:shopping-bag',
    iconColor: '#0d9488',
    label: 'Procurement Agent',
  },
  [NODE_TOOL_TYPE.QUALIFY_AGENT]: {
    description: 'Qualify leads & prospect data',
    icon: 'lucide:user-check',
    iconColor: '#0284c7',
    label: 'Qualifier',
  },
  [NODE_TOOL_TYPE.QUOTE_AGENT]: {
    description: 'Generate pricing & sales quotes',
    icon: 'lucide:calculator',
    iconColor: '#16a34a',
    label: 'Quote Estimator',
  },
  [NODE_TOOL_TYPE.SLACK]: {
    description: 'Send channel messages',
    icon: 'logos:slack-icon',
    iconColor: '',
    label: 'Slack',
  },
  [NODE_TOOL_TYPE.TEAMS]: {
    description: 'Microsoft Teams integration',
    icon: 'logos:microsoft-teams',
    iconColor: '',
    label: 'Teams',
  },
}
// Slack and Teams steps keep their look for saved workflows, but nothing runs
// them yet, so they cannot be added.
const NOT_YET_RUNNABLE: string[] = [NODE_TOOL_TYPE.SLACK, NODE_TOOL_TYPE.TEAMS]
export const ADDABLE_TOOLS = Object.keys(STEP_LOOKS).filter(
  (tool) => !NOT_YET_RUNNABLE.includes(tool),
)

/** Keys a "set" may never change: they decide what the step is or where it sits. */
const LOCKED_KEYS = new Set([
  'icon',
  'iconColor',
  'id',
  'label',
  'position',
  'subLabel',
  'toolType',
  'type',
])
const GAP = 250

const toolOf = (n: Node) => String(n.data?.toolType || '')
const isStart = (n: Node, nodes: Node[], edges: Edge[]) =>
  !edges.some((e) => e.target === n.id) &&
  nodes.indexOf(n) ===
    nodes.findIndex((x) => !edges.some((e) => e.target === x.id))

const routeEdge = (edge: Edge, route?: string): Edge =>
  route
    ? {
        ...edge,
        data: { ...(edge.data || {}), action: route, proceedAction: route },
      }
    : edge

/** Sets "a.b.c" inside data, keeping what is around it. */
const setPath = (
  data: Record<string, unknown>,
  path: string,
  value: unknown,
): Record<string, unknown> => {
  const [head, ...rest] = path.split('.')
  if (!rest.length) return { ...data, [head]: value }
  const inner =
    data[head] && typeof data[head] === 'object'
      ? (data[head] as Record<string, unknown>)
      : {}
  return { ...data, [head]: setPath(inner, rest.join('.'), value) }
}

/** The canvas as EZOFIS AI reads it: steps with their options, and the routes between them. */
export function canvasForAi(nodes: Node[], edges: Edge[]) {
  const short = (v: unknown) => {
    const text = JSON.stringify(v)
    return text && text.length > 400 ? `${text.slice(0, 400)}…` : v
  }
  const skip = new Set([
    'icon',
    'iconColor',
    'subLabel',
    'pdfTemplateJson',
    'templateJson',
  ])
  return {
    routes: edges.map((e) => ({
      from: e.source,
      route: e.data?.action || 'Submit',
      to: e.target,
    })),
    steps: nodes.map((n) => ({
      id: n.id,
      name: n.data?.label,
      options: Object.fromEntries(
        Object.entries(n.data || {})
          .filter(
            ([k, v]) =>
              !skip.has(k) &&
              k !== 'label' &&
              k !== 'toolType' &&
              v !== undefined,
          )
          .map(([k, v]) => [k, short(v)]),
      ),
      tool: toolOf(n),
    })),
  }
}

/** The problem with one action, or null when it can run on this canvas. */
export function checkAction(
  a: BuilderAction,
  nodes: Node[],
  edges: Edge[],
  refs: Set<string>,
): null | string {
  const has = (id: string) => refs.has(id) || nodes.some((n) => n.id === id)
  const nameOf = (id: string) =>
    String(nodes.find((n) => n.id === id)?.data?.label || 'this step')
  switch (a.op) {
    case 'add_step':
      if (!has(a.after)) return 'The step to add after is not on the canvas.'
      if (!STEP_LOOKS[a.tool]) return `A "${a.tool}" step can't be added here.`
      return null
    case 'delete_step': {
      const node = nodes.find((n) => n.id === a.step)
      if (!node) return 'That step is not on the canvas.'
      if (isStart(node, nodes, edges))
        return `"${nameOf(a.step)}" starts the workflow, so it can't be deleted.`
      return null
    }
    case 'rename':
      return has(a.step) && a.name?.trim()
        ? null
        : 'That step is not on the canvas.'
    case 'set': {
      if (!has(a.step)) return 'That step is not on the canvas.'
      const locked = Object.keys(a.values || {}).find((k) =>
        LOCKED_KEYS.has(k.split('.')[0]),
      )
      return locked ? `"${locked}" can't be changed this way.` : null
    }
    case 'connect':
    case 'disconnect':
    case 'set_route':
      if (!has(a.from) || !has(a.to))
        return 'A step in this route is not on the canvas.'
      if (
        a.op !== 'connect' &&
        !edges.some((e) => e.source === a.from && e.target === a.to)
      )
        return 'Those steps are not connected.'
      return null
    default:
      return 'Unknown change.'
  }
}

/** Runs the actions on copies of the canvas; returns the new canvas and a step to open. */
export function runActions(
  actions: BuilderAction[],
  nodes: Node[],
  edges: Edge[],
) {
  let ns = [...nodes]
  let es = [...edges]
  const refs = new Map<string, string>()
  const id = (x: string) => refs.get(x) ?? x
  let focus: string | undefined

  for (const raw of actions) {
    const a = { ...raw } as BuilderAction & Record<string, string>
    for (const k of ['after', 'step', 'from', 'to'])
      if (typeof a[k] === 'string') a[k] = id(a[k])
    const problem = checkAction(a, ns, es, new Set(refs.values()))
    if (problem) throw new Error(problem)

    if (a.op === 'add_step') {
      const after = ns.find((n) => n.id === a.after)!
      const looks = STEP_LOOKS[a.tool]
      const newId = generateId()
      if (a.ref) refs.set(a.ref, newId)
      const out = es.filter((e) => e.source === after.id)
      const next =
        (a.route &&
          out.find((e) => String(e.data?.action || '') === a.route)) ||
        (out.length === 1 ? out[0] : undefined)
      // Make room: what follows moves down one gap, as when a step is added from the menu.
      const below = new Set<string>()
      const queue = next ? [next.target] : []
      while (queue.length) {
        const cur = queue.shift()!
        if (below.has(cur)) continue
        below.add(cur)
        es.filter((e) => e.source === cur).forEach((e) => queue.push(e.target))
      }
      ns = ns.map((n) =>
        below.has(n.id)
          ? { ...n, position: { ...n.position, y: n.position.y + GAP } }
          : n,
      )
      ns.push({
        data: {
          ...newMailStepData(a.tool),
          ...(a.values || {}),
          icon: looks.icon,
          iconColor: looks.iconColor,
          label: a.name?.trim() || looks.label,
          subLabel: looks.description,
          toolType: a.tool,
          type: looks.nodeType ?? 'action',
        },
        id: newId,
        position: { x: after.position.x, y: after.position.y + GAP },
        type: 'custom',
      })
      const edge = (source: string, target: string): Edge => ({
        id: generateId(),
        source,
        sourceHandle: 's-bottom',
        target,
        targetHandle: 't-top',
        type: 'custom',
      })
      if (next) {
        es = es.filter((e) => e.id !== next.id)
        es.push(
          { ...edge(after.id, newId), data: next.data },
          edge(newId, next.target),
        )
      } else es.push(routeEdge(edge(after.id, newId), a.route))
      focus = newId
    } else if (a.op === 'delete_step') {
      // Whatever led here goes on to where this step's main route went.
      const into = es.filter((e) => e.target === a.step)
      const outOf = es.filter((e) => e.source === a.step)
      es = es.filter((e) => e.source !== a.step && e.target !== a.step)
      if (outOf.length === 1)
        into.forEach((e) =>
          es.push({ ...e, id: generateId(), target: outOf[0].target }),
        )
      ns = ns.filter((n) => n.id !== a.step)
    } else if (a.op === 'rename') {
      ns = ns.map((n) =>
        n.id === a.step
          ? { ...n, data: { ...n.data, label: a.name.trim() } }
          : n,
      )
      focus = a.step
    } else if (a.op === 'set') {
      ns = ns.map((n) => {
        if (n.id !== a.step) return n
        // A condition keeps its rules in data.settings when it has one, as its panel does.
        const intoSettings =
          toolOf(n) === NODE_TOOL_TYPE.CONDITION &&
          n.data?.settings &&
          typeof n.data.settings === 'object'
        let data = { ...n.data } as Record<string, unknown>
        for (const [k, v] of Object.entries(a.values || {}))
          data =
            intoSettings && !k.includes('.')
              ? setPath(data, `settings.${k}`, v)
              : setPath(data, k, v)
        return { ...n, data }
      })
      focus = a.step
    } else if (a.op === 'connect') {
      es = es.filter((e) => !(e.source === a.from && e.target === a.to))
      es.push(
        routeEdge(
          {
            id: `e-${a.from}-${a.to}-${Date.now()}`,
            source: a.from,
            sourceHandle: 's-bottom',
            target: a.to,
            targetHandle: 't-top',
            type: 'custom',
          },
          a.route,
        ),
      )
    } else if (a.op === 'disconnect') {
      es = es.filter((e) => !(e.source === a.from && e.target === a.to))
    } else if (a.op === 'set_route') {
      es = es.map((e) =>
        e.source === a.from && e.target === a.to ? routeEdge(e, a.route) : e,
      )
    }
  }
  return { edges: es, focus, nodes: ns }
}
