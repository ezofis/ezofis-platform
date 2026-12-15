import type { ButtonColor } from '@/components/base/button/types'

// How a request action button looks, shared by the request page and New request.

export const isRejectLikeAction = (label: string) =>
  label.includes('reject') || label.includes('disqualif')

export const ACTION_BORDER_CLASS: Record<ButtonColor, string> = {
  gray: 'border-gray-4 hover:border-gray-6 shadow-sm hover:shadow-md transition-shadow',
  green:
    'border-green-4 hover:border-green-6 shadow-sm hover:shadow-md transition-shadow',
  orange:
    'border-orange-4 hover:border-orange-6 shadow-sm hover:shadow-md transition-shadow',
  primary:
    'border-primary-4 hover:border-primary-6 shadow-sm hover:shadow-md transition-shadow',
  red: 'border-red-4 hover:border-red-6 shadow-sm hover:shadow-md transition-shadow',
  secondary:
    'border-secondary-4 hover:border-secondary-6 shadow-sm hover:shadow-md transition-shadow',
}

/**
 * Review button color: the color set on the workflow connection wins;
 * otherwise Approve is green, Reject / Disqualify red, the rest primary.
 */
export const resolveActionColor = (action?: {
  color?: string
  label?: unknown
}): ButtonColor => {
  const explicit = String(action?.color || '').toLowerCase()
  if (explicit in ACTION_BORDER_CLASS) return explicit as ButtonColor
  const label = String(action?.label || '').toLowerCase()
  if (label.includes('approve')) return 'green'
  if (isRejectLikeAction(label)) return 'red'
  return 'primary'
}

/** The icon a button gets when the action doesn't bring its own. */
export const getActionIcon = (label: string) => {
  const text = label.toLowerCase()
  if (text.includes('approve')) return 'lucide:check'
  if (isRejectLikeAction(text)) return 'lucide:x'
  return 'lucide:arrow-right'
}
